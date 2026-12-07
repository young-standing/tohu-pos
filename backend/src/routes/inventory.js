import {
  writeAuditLog
} from '../services/audit/service.js';

import pool from '../lib/db.js';
import { requireRole } from '../lib/auth.js';

export default async function inventoryRoutes(app) {

  // =========================================
  // VIEW INGREDIENT INVENTORY
  // =========================================

  app.get(
    '/ingredient-inventory',
    {
      preHandler: [app.authenticate]
    },
    async (request, reply) => {
      const requestedBranchId = Number(
        request.query?.branchId || request.user.branchId
      );

      if (
        !Number.isInteger(requestedBranchId) ||
        requestedBranchId <= 0
      ) {
        return reply.code(400).send({
          error: 'Invalid branch ID'
        });
      }

      if (
        !['owner', 'admin'].includes(request.user.role) &&
        requestedBranchId !== request.user.branchId
      ) {
        return reply.code(403).send({
          error: 'Forbidden'
        });
      }

      const result = await pool.query(
        `
          SELECT
            i.id AS ingredient_id,
            i.name,
            i.sku,
            i.unit,
            i.cost_per_unit,

            COALESCE(bii.quantity, 0) AS quantity,
            COALESCE(bii.reorder_level, 0) AS reorder_level,

            CASE
              WHEN COALESCE(bii.quantity, 0)
                   <= COALESCE(bii.reorder_level, 0)
              THEN TRUE
              ELSE FALSE
            END AS low_stock

          FROM ingredients i

          LEFT JOIN branch_ingredient_inventory bii
            ON bii.ingredient_id = i.id
           AND bii.branch_id = $1

          WHERE i.is_active = TRUE

          ORDER BY i.name ASC
        `,
        [requestedBranchId]
      );

      return {
        branchId: requestedBranchId,
        inventory: result.rows
      };
    }
  );


  // =========================================
  // MANUAL STOCK ADJUSTMENT
  // =========================================

  app.post(
    '/ingredient-inventory/adjust',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin', 'manager'])
      ]
    },
    async (request, reply) => {
      const {
        branchId,
        ingredientId,
        quantityChange,
        movementType = 'adjustment',
        note
      } = request.body ?? {};

      const targetBranchId = Number(
        branchId || request.user.branchId
      );

      const targetIngredientId = Number(ingredientId);
      const change = Number(quantityChange);

      if (
        !Number.isInteger(targetBranchId) ||
        targetBranchId <= 0
      ) {
        return reply.code(400).send({
          error: 'Invalid branch ID'
        });
      }

      if (
        !Number.isInteger(targetIngredientId) ||
        targetIngredientId <= 0
      ) {
        return reply.code(400).send({
          error: 'Invalid ingredient ID'
        });
      }

      if (!Number.isFinite(change) || change === 0) {
        return reply.code(400).send({
          error: 'quantityChange must not be zero'
        });
      }

      if (
        request.user.role === 'manager' &&
        targetBranchId !== request.user.branchId
      ) {
        return reply.code(403).send({
          error: 'Manager cannot modify another branch'
        });
      }

      const allowedTypes = [
        'purchase',
        'adjustment',
        'transfer_in',
        'transfer_out',
        'return',
        'waste'
      ];

      if (!allowedTypes.includes(movementType)) {
        return reply.code(400).send({
          error: 'Invalid movement type'
        });
      }

      if (
        ['purchase', 'transfer_in', 'return'].includes(movementType) &&
        change < 0
      ) {
        return reply.code(400).send({
          error: `${movementType} must use a positive quantity`
        });
      }

      if (
        ['transfer_out', 'waste'].includes(movementType) &&
        change > 0
      ) {
        return reply.code(400).send({
          error: `${movementType} must use a negative quantity`
        });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        // Make sure ingredient exists
        const ingredientResult = await client.query(
          `
            SELECT id, name, unit
            FROM ingredients
            WHERE id = $1
              AND is_active = TRUE
          `,
          [targetIngredientId]
        );

        if (ingredientResult.rowCount === 0) {
          await client.query('ROLLBACK');

          return reply.code(404).send({
            error: 'Ingredient not found'
          });
        }

        // Create stock row if it does not exist yet
        await client.query(
          `
            INSERT INTO branch_ingredient_inventory (
              branch_id,
              ingredient_id,
              quantity
            )
            VALUES ($1, $2, 0)

            ON CONFLICT (branch_id, ingredient_id)
            DO NOTHING
          `,
          [
            targetBranchId,
            targetIngredientId
          ]
        );

        // Lock stock row against simultaneous updates
        const stockResult = await client.query(
          `
            SELECT quantity
            FROM branch_ingredient_inventory
            WHERE branch_id = $1
              AND ingredient_id = $2
            FOR UPDATE
          `,
          [
            targetBranchId,
            targetIngredientId
          ]
        );

        const currentQuantity = Number(
          stockResult.rows[0].quantity
        );

        const newQuantity = currentQuantity + change;

        if (newQuantity < 0) {
          await client.query('ROLLBACK');

          return reply.code(400).send({
            error: 'Insufficient ingredient stock',
            currentQuantity,
            requestedChange: change
          });
        }

        const updateResult = await client.query(
          `
            UPDATE branch_ingredient_inventory
            SET
              quantity = $1,
              updated_at = NOW()
            WHERE branch_id = $2
              AND ingredient_id = $3
            RETURNING *
          `,
          [
            newQuantity,
            targetBranchId,
            targetIngredientId
          ]
        );

        await client.query(
          `
            INSERT INTO ingredient_stock_movements (
              branch_id,
              ingredient_id,
              movement_type,
              quantity_change,
              note,
              created_by
            )
            VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [
            targetBranchId,
            targetIngredientId,
            movementType,
            change,
            note?.trim() || null,
            request.user.userId
          ]
        );

        await writeAuditLog(
          client,
          {
            actor:
              request.user,

            action:
              'STOCK_ADJUSTED',

            entityType:
              'ingredient_inventory',

            entityId:
              targetIngredientId,

            branchId:
              targetBranchId,

            before: {
              quantity:
                currentQuantity
            },

            after: {
              quantity:
                newQuantity
            },

            metadata: {
              ingredientId:
                targetIngredientId,

              ingredientName:
                ingredientResult.rows[0].name,

              unit:
                ingredientResult.rows[0].unit,

              movementType,

              quantityChange:
                change,

              note:
                note?.trim() || null
            }
          }
        );


        await client.query('COMMIT');

        app.publishRealtimeEvent({
          type: 'ingredient.updated',
          branchId: targetBranchId,
          resourceId: targetIngredientId
        });

        return {
          status: 'ok',
          ingredient: ingredientResult.rows[0],
          inventory: updateResult.rows[0]
        };

      } catch (error) {
        await client.query('ROLLBACK');

        if (error.code === '23503') {
          return reply.code(400).send({
            error: 'Branch or ingredient does not exist'
          });
        }

        throw error;

      } finally {
        client.release();
      }
    }
  );


  // =========================================
  // STOCK MOVEMENT HISTORY
  // =========================================

  app.get(
    '/ingredient-stock-movements',
    {
      preHandler: [app.authenticate]
    },
    async (request, reply) => {
      const requestedBranchId = Number(
        request.query?.branchId || request.user.branchId
      );

      const rawIngredientId =
        request.query?.ingredientId;

      const ingredientId =
        rawIngredientId === undefined ||
        rawIngredientId === null
          ? null
          : Number(rawIngredientId);

      if (
        !Number.isInteger(requestedBranchId) ||
        requestedBranchId <= 0
      ) {
        return reply.code(400).send({
          error: 'Invalid branch ID'
        });
      }

      if (
        ingredientId !== null &&
        (
          !Number.isInteger(ingredientId) ||
          ingredientId <= 0
        )
      ) {
        return reply.code(400).send({
          error: 'Invalid ingredient ID'
        });
      }

      if (
        !['owner', 'admin'].includes(request.user.role) &&
        requestedBranchId !== request.user.branchId
      ) {
        return reply.code(403).send({
          error: 'Forbidden'
        });
      }

      const values = [requestedBranchId];

      let sql = `
        SELECT
          ism.id,
          ism.branch_id,
          ism.ingredient_id,
          i.name AS ingredient_name,
          i.unit,
          ism.movement_type,
          ism.quantity_change,
          ism.reference_type,
          ism.reference_id,
          ism.note,
          ism.created_at,
          u.username AS created_by_username

        FROM ingredient_stock_movements ism

        JOIN ingredients i
          ON i.id = ism.ingredient_id

        LEFT JOIN users u
          ON u.id = ism.created_by

        WHERE ism.branch_id = $1
      `;

      if (ingredientId !== null) {
        values.push(ingredientId);

        sql += `
          AND ism.ingredient_id = $${values.length}
        `;
      }

      sql += `
        ORDER BY ism.created_at DESC
        LIMIT 200
      `;

      const result = await pool.query(sql, values);

      return {
        movements: result.rows
      };
    }
  );

  app.get(
    '/stock-movements',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const requestedBranchId = Number(
        request.query?.branchId || request.user.branchId
      );
      const rawProductId = request.query?.productId;
      const productId = rawProductId === undefined || rawProductId === null
        ? null
        : Number(rawProductId);

      if (!Number.isInteger(requestedBranchId) || requestedBranchId <= 0) {
        return reply.code(400).send({ error: 'Invalid branch ID' });
      }
      if (productId !== null && (!Number.isInteger(productId) || productId <= 0)) {
        return reply.code(400).send({ error: 'Invalid product ID' });
      }
      if (
        !['owner', 'admin'].includes(request.user.role) &&
        requestedBranchId !== request.user.branchId
      ) {
        return reply.code(403).send({ error: 'Forbidden' });
      }

      const values = [requestedBranchId];
      let sql = `
        SELECT
          sm.id, sm.branch_id, sm.product_id,
          p.name AS product_name,
          sm.movement_type, sm.quantity_change,
          sm.reference_type, sm.reference_id,
          sm.note, sm.created_at,
          u.username AS created_by_username
        FROM stock_movements sm
        JOIN products p ON p.id = sm.product_id
        LEFT JOIN users u ON u.id = sm.created_by
        WHERE sm.branch_id = $1
      `;
      if (productId !== null) {
        values.push(productId);
        sql += ` AND sm.product_id = $${values.length}`;
      }
      sql += ' ORDER BY sm.created_at DESC LIMIT 200';
      const result = await pool.query(sql, values);
      return { movements: result.rows };
    }
  );
}
