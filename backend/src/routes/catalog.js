import pool from '../lib/db.js';
import { requireRole } from '../lib/auth.js';

function recipeNumber(value, fieldName, { allowZero = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || (allowZero ? number < 0 : number <= 0)) {
    const error = new Error(`Invalid ${fieldName}`);
    error.statusCode = 400;
    throw error;
  }
  return number;
}

async function validateRecipeBody(client, body = {}) {
  const productId = Number(body.productId);
  const variantId = body.variantId === null || body.variantId === undefined || body.variantId === ''
    ? null
    : Number(body.variantId);
  const yieldQuantity = recipeNumber(body.yieldQuantity ?? 1, 'yield quantity');
  if (!Number.isInteger(productId) || productId <= 0) {
    const error = new Error('Invalid product ID'); error.statusCode = 400; throw error;
  }
  if (variantId !== null && (!Number.isInteger(variantId) || variantId <= 0)) {
    const error = new Error('Invalid variant ID'); error.statusCode = 400; throw error;
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    const error = new Error('Recipe must contain ingredients'); error.statusCode = 400; throw error;
  }
  const productCheck = await client.query('SELECT id FROM products WHERE id = $1', [productId]);
  if (productCheck.rowCount === 0) {
    const error = new Error('Product does not exist'); error.statusCode = 400; throw error;
  }
  if (variantId !== null) {
    const variantCheck = await client.query(
      'SELECT id FROM product_variants WHERE id = $1 AND product_id = $2',
      [variantId, productId]
    );
    if (variantCheck.rowCount === 0) {
      const error = new Error('Variant does not belong to product'); error.statusCode = 400; throw error;
    }
  }
  const seen = new Set();
  const items = body.items.map(item => {
    const ingredientId = Number(item.ingredientId);
    const quantityRequired = recipeNumber(item.quantityRequired, 'recipe item quantity');
    const wastePercent = recipeNumber(item.wastePercent ?? 0, 'waste percent', { allowZero: true });
    if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
      const error = new Error('Invalid ingredient ID'); error.statusCode = 400; throw error;
    }
    if (wastePercent > 100) {
      const error = new Error('Waste percent cannot exceed 100'); error.statusCode = 400; throw error;
    }
    if (seen.has(ingredientId)) {
      const error = new Error('Duplicate recipe ingredient'); error.statusCode = 400; throw error;
    }
    seen.add(ingredientId);
    return { ingredientId, quantityRequired, wastePercent };
  });
  const ingredientCheck = await client.query(
    'SELECT id FROM ingredients WHERE id = ANY($1::bigint[]) AND is_active = TRUE',
    [items.map(item => item.ingredientId)]
  );
  if (ingredientCheck.rowCount !== items.length) {
    const error = new Error('Ingredient does not exist or is inactive'); error.statusCode = 400; throw error;
  }
  return {
    productId,
    variantId,
    name: typeof body.name === 'string' ? body.name.trim() || null : null,
    yieldQuantity,
    items
  };
}

export default async function catalogRoutes(app, options = {}) {
  const database = options.database ?? pool;

  // =========================
  // VARIANTS
  // =========================

  app.get(
    '/variants',
    {
      preHandler: [app.authenticate]
    },
    async (request, reply) => {
      const productId = Number(request.query?.productId);

      if (!Number.isInteger(productId) || productId <= 0) {
        return reply.code(400).send({
          error: 'Valid productId is required'
        });
      }

      const result = await pool.query(
        `
          SELECT *
          FROM product_variants
          WHERE product_id = $1
          ORDER BY id ASC
        `,
        [productId]
      );

      return {
        variants: result.rows
      };
    }
  );


  app.post(
    '/variants',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const {
        productId,
        name,
        sku,
        barcode,
        sellingPrice,
        costPrice,
        isDefault = false
      } = request.body ?? {};

      const pid = Number(productId);

      if (!Number.isInteger(pid) || pid <= 0) {
        return reply.code(400).send({
          error: 'Invalid product ID'
        });
      }

      if (!name?.trim()) {
        return reply.code(400).send({
          error: 'Variant name is required'
        });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        if (isDefault) {
          await client.query(
            `
              UPDATE product_variants
              SET is_default = FALSE
              WHERE product_id = $1
            `,
            [pid]
          );
        }

        const result = await client.query(
          `
            INSERT INTO product_variants (
              product_id,
              name,
              sku,
              barcode,
              selling_price,
              cost_price,
              is_default
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
          `,
          [
            pid,
            name.trim(),
            sku?.trim() || null,
            barcode?.trim() || null,
            sellingPrice ?? null,
            costPrice ?? null,
            Boolean(isDefault)
          ]
        );

        await client.query('COMMIT');

        app.publishRealtimeEvent({
          type: 'product_config.updated',
          resourceId: pid
        });

        return reply.code(201).send({
          variant: result.rows[0]
        });

      } catch (error) {
        await client.query('ROLLBACK');

        if (error.code === '23505') {
          return reply.code(409).send({
            error: 'Variant, SKU or barcode already exists'
          });
        }

        if (error.code === '23503') {
          return reply.code(400).send({
            error: 'Product does not exist'
          });
        }

        throw error;

      } finally {
        client.release();
      }
    }
  );


  // =========================
  // INGREDIENTS
  // =========================

  app.get(
    '/ingredients',
    {
      preHandler: [app.authenticate]
    },
    async () => {
      const result = await pool.query(`
        SELECT *
        FROM ingredients
        ORDER BY name ASC
      `);

      return {
        ingredients: result.rows
      };
    }
  );


  app.post(
    '/ingredients',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const {
        name,
        sku,
        unit,
        costPerUnit = 0
      } = request.body ?? {};

      const allowedUnits = [
        'g',
        'kg',
        'ml',
        'l',
        'pcs'
      ];

      if (!name?.trim()) {
        return reply.code(400).send({
          error: 'Ingredient name is required'
        });
      }

      if (!allowedUnits.includes(unit)) {
        return reply.code(400).send({
          error: 'Invalid ingredient unit'
        });
      }

      const cost = Number(costPerUnit);

      if (!Number.isFinite(cost) || cost < 0) {
        return reply.code(400).send({
          error: 'Invalid cost'
        });
      }

      try {
        const result = await database.query(
          `
            INSERT INTO ingredients (
              name,
              sku,
              unit,
              cost_per_unit
            )
            VALUES ($1, $2, $3, $4)
            RETURNING *
          `,
          [
            name.trim(),
            sku?.trim() || null,
            unit,
            cost
          ]
        );

        app.publishRealtimeEvent({
          type: 'ingredient.updated',
          resourceId: result.rows[0].id
        });

        return reply.code(201).send({
          ingredient: result.rows[0]
        });

      } catch (error) {
        if (error.code === '23505') {
          return reply.code(409).send({
            error: 'Ingredient or SKU already exists'
          });
        }

        throw error;
      }
    }
  );


  // =========================
  // RECIPES
  // =========================

  app.get(
    '/recipes',
    {
      preHandler: [app.authenticate]
    },
    async (request, reply) => {
      const productId = Number(request.query?.productId);

      if (!Number.isInteger(productId) || productId <= 0) {
        return reply.code(400).send({
          error: 'Valid productId is required'
        });
      }

      const result = await pool.query(
        `
          SELECT
            r.id,
            r.product_id,
            r.variant_id,
            r.name,
            r.yield_quantity,
            r.is_active,

            COALESCE(
              json_agg(
                json_build_object(
                  'ingredientId', i.id,
                  'ingredientName', i.name,
                  'unit', i.unit,
                  'quantityRequired', ri.quantity_required,
                  'wastePercent', ri.waste_percent
                )
              )
              FILTER (WHERE i.id IS NOT NULL),
              '[]'
            ) AS items

          FROM recipes r

          LEFT JOIN recipe_items ri
            ON ri.recipe_id = r.id

          LEFT JOIN ingredients i
            ON i.id = ri.ingredient_id

          WHERE r.product_id = $1

          GROUP BY r.id
          ORDER BY r.id
        `,
        [productId]
      );

      return {
        recipes: result.rows
      };
    }
  );


  app.post(
    '/recipes',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const {
        productId,
        variantId = null,
        name,
        yieldQuantity = 1,
        items
      } = request.body ?? {};

      const pid = Number(productId);
      const vid = variantId ? Number(variantId) : null;

      if (!Number.isInteger(pid) || pid <= 0) {
        return reply.code(400).send({
          error: 'Invalid product ID'
        });
      }

      if (
        vid !== null &&
        (!Number.isInteger(vid) || vid <= 0)
      ) {
        return reply.code(400).send({
          error: 'Invalid variant ID'
        });
      }

      if (!Array.isArray(items) || items.length === 0) {
        return reply.code(400).send({
          error: 'Recipe must contain ingredients'
        });
      }

      const normalizedYield = Number(yieldQuantity);
      if (!Number.isFinite(normalizedYield) || normalizedYield <= 0) {
        return reply.code(400).send({ error: 'Invalid yield quantity' });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        if (vid !== null) {
          const variantCheck = await client.query(
            `
              SELECT id
              FROM product_variants
              WHERE id = $1
                AND product_id = $2
            `,
            [vid, pid]
          );

          if (variantCheck.rowCount === 0) {
            await client.query('ROLLBACK');

            return reply.code(400).send({
              error: 'Variant does not belong to product'
            });
          }
        }

        const recipeResult = await client.query(
          `
            INSERT INTO recipes (
              product_id,
              variant_id,
              name,
              yield_quantity
            )
            VALUES ($1, $2, $3, $4)
            RETURNING *
          `,
          [
            pid,
            vid,
            name?.trim() || null,
            normalizedYield
          ]
        );

        const recipe = recipeResult.rows[0];

        const seenIngredientIds = new Set();
        for (const item of items) {
          const ingredientId = Number(item.ingredientId);
          const quantity = Number(item.quantityRequired);
          const waste = Number(item.wastePercent || 0);

          if (
            !Number.isInteger(ingredientId) ||
            ingredientId <= 0 ||
            !Number.isFinite(quantity) ||
            quantity <= 0 ||
            !Number.isFinite(waste) ||
            waste < 0 ||
            waste > 100 ||
            seenIngredientIds.has(ingredientId)
          ) {
            const invalid = new Error('Invalid recipe item');
            invalid.statusCode = 400;
            throw invalid;
          }

          seenIngredientIds.add(ingredientId);

          await client.query(
            `
              INSERT INTO recipe_items (
                recipe_id,
                ingredient_id,
                quantity_required,
                waste_percent
              )
              VALUES ($1, $2, $3, $4)
            `,
            [
              recipe.id,
              ingredientId,
              quantity,
              waste
            ]
          );
        }

        await client.query('COMMIT');

        app.publishRealtimeEvent({
          type: 'recipe.updated',
          resourceId: recipe.id
        });

        return reply.code(201).send({
          recipe
        });

      } catch (error) {
        await client.query('ROLLBACK');

        if (Number(error.statusCode) >= 400 && Number(error.statusCode) <= 499) {
          return reply.code(Number(error.statusCode)).send({ error: error.message });
        }

        if (error.code === '23505') {
          return reply.code(409).send({
            error: 'Active recipe already exists'
          });
        }

        if (error.code === '23503') {
          return reply.code(400).send({
            error: 'Product, variant or ingredient does not exist'
          });
        }

        throw error;

      } finally {
        client.release();
      }
    }
  );

  app.get(
    '/recipes/:recipeId',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const recipeId = Number(request.params.recipeId);
      if (!Number.isInteger(recipeId) || recipeId <= 0) {
        return reply.code(400).send({ error: 'Invalid recipe ID' });
      }
      const result = await pool.query(
        `
          SELECT r.id, r.product_id, r.variant_id, r.name,
                 r.yield_quantity, r.is_active,
                 COALESCE(json_agg(json_build_object(
                   'ingredientId', i.id,
                   'ingredientName', i.name,
                   'unit', i.unit,
                   'quantityRequired', ri.quantity_required,
                   'wastePercent', ri.waste_percent
                 ) ORDER BY ri.id) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
          FROM recipes r
          LEFT JOIN recipe_items ri ON ri.recipe_id = r.id
          LEFT JOIN ingredients i ON i.id = ri.ingredient_id
          WHERE r.id = $1
          GROUP BY r.id
        `,
        [recipeId]
      );
      if (result.rowCount === 0) {
        return reply.code(404).send({ error: 'Recipe not found' });
      }
      return { recipe: result.rows[0] };
    }
  );

  app.patch(
    '/recipes/:recipeId',
    { preHandler: [app.authenticate, requireRole(['owner', 'admin'])] },
    async (request, reply) => {
      const recipeId = Number(request.params.recipeId);
      if (!Number.isInteger(recipeId) || recipeId <= 0) {
        return reply.code(400).send({ error: 'Invalid recipe ID' });
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const current = await client.query('SELECT * FROM recipes WHERE id = $1 FOR UPDATE', [recipeId]);
        if (current.rowCount === 0) {
          await client.query('ROLLBACK');
          return reply.code(404).send({ error: 'Recipe not found' });
        }
        const row = current.rows[0];
        const existingItems = await client.query(
          'SELECT ingredient_id, quantity_required, waste_percent FROM recipe_items WHERE recipe_id = $1 ORDER BY id',
          [recipeId]
        );
        const input = await validateRecipeBody(client, {
          productId: request.body?.productId ?? row.product_id,
          variantId: request.body?.variantId === undefined ? row.variant_id : request.body.variantId,
          name: request.body?.name === undefined ? row.name : request.body.name,
          yieldQuantity: request.body?.yieldQuantity ?? row.yield_quantity,
          items: request.body?.items ?? existingItems.rows.map(item => ({
            ingredientId: item.ingredient_id,
            quantityRequired: item.quantity_required,
            wastePercent: item.waste_percent
          }))
        });
        await client.query(
          `UPDATE recipes SET product_id = $1, variant_id = $2, name = $3,
             yield_quantity = $4, updated_at = NOW() WHERE id = $5`,
          [input.productId, input.variantId, input.name, input.yieldQuantity, recipeId]
        );
        await client.query('DELETE FROM recipe_items WHERE recipe_id = $1', [recipeId]);
        for (const item of input.items) {
          await client.query(
            `INSERT INTO recipe_items (recipe_id, ingredient_id, quantity_required, waste_percent)
             VALUES ($1, $2, $3, $4)`,
            [recipeId, item.ingredientId, item.quantityRequired, item.wastePercent]
          );
        }
        await client.query('COMMIT');
        app.publishRealtimeEvent({
          type: 'recipe.updated',
          resourceId: recipeId
        });
        return { status: 'ok', recipeId };
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        if (Number(error.statusCode) >= 400 && Number(error.statusCode) <= 499) {
          return reply.code(Number(error.statusCode)).send({ error: error.message });
        }
        if (error.code === '23505') return reply.code(409).send({ error: 'Active recipe already exists' });
        if (error.code === '23503' || error.code === '23514') return reply.code(400).send({ error: 'Invalid recipe data' });
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.post(
    '/recipes/:recipeId/deactivate',
    { preHandler: [app.authenticate, requireRole(['owner', 'admin'])] },
    async (request, reply) => {
      const recipeId = Number(request.params.recipeId);
      if (!Number.isInteger(recipeId) || recipeId <= 0) {
        return reply.code(400).send({ error: 'Invalid recipe ID' });
      }
      const result = await pool.query(
        'UPDATE recipes SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id, is_active',
        [recipeId]
      );
      if (result.rowCount === 0) return reply.code(404).send({ error: 'Recipe not found' });
      app.publishRealtimeEvent({
        type: 'recipe.updated',
        resourceId: recipeId
      });
      return { recipe: result.rows[0] };
    }
  );


  // =========================
  // MODIFIERS
  // =========================

  app.get(
    '/modifiers',
    {
      preHandler: [app.authenticate]
    },
    async () => {
      const result = await pool.query(`
        SELECT
          m.id,
          m.name,
          m.selection_type,
          m.minimum_select,
          m.maximum_select,
          m.is_required,
          m.is_active,

          COALESCE(
            json_agg(
              json_build_object(
                'id', mo.id,
                'name', mo.name,
                'priceAdjustment', mo.price_adjustment,
                'isDefault', mo.is_default
              )
              ORDER BY mo.sort_order
            )
            FILTER (WHERE mo.id IS NOT NULL),
            '[]'
          ) AS options

        FROM modifiers m

        LEFT JOIN modifier_options mo
          ON mo.modifier_id = m.id

        GROUP BY m.id
        ORDER BY m.name
      `);

      return {
        modifiers: result.rows
      };
    }
  );


  app.post(
    '/modifiers',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const {
        name,
        selectionType = 'single',
        minimumSelect = 0,
        maximumSelect = 1,
        isRequired = false,
        options = []
      } = request.body ?? {};

      if (!name?.trim()) {
        return reply.code(400).send({
          error: 'Modifier name is required'
        });
      }

      if (!['single', 'multiple'].includes(selectionType)) {
        return reply.code(400).send({
          error: 'Invalid selection type'
        });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const modifierResult = await client.query(
          `
            INSERT INTO modifiers (
              name,
              selection_type,
              minimum_select,
              maximum_select,
              is_required
            )
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *
          `,
          [
            name.trim(),
            selectionType,
            Number(minimumSelect),
            Number(maximumSelect),
            Boolean(isRequired)
          ]
        );

        const modifier = modifierResult.rows[0];

        let sortOrder = 0;

        for (const option of options) {
          if (!option.name?.trim()) {
            continue;
          }

          await client.query(
            `
              INSERT INTO modifier_options (
                modifier_id,
                name,
                price_adjustment,
                is_default,
                sort_order
              )
              VALUES ($1, $2, $3, $4, $5)
            `,
            [
              modifier.id,
              option.name.trim(),
              Number(option.priceAdjustment || 0),
              Boolean(option.isDefault),
              sortOrder++
            ]
          );
        }

        await client.query('COMMIT');

        app.publishRealtimeEvent({
          type: 'product_config.updated',
          resourceId: null
        });

        return reply.code(201).send({
          modifier
        });

      } catch (error) {
        await client.query('ROLLBACK');
        throw error;

      } finally {
        client.release();
      }
    }
  );


  // =========================
  // ATTACH MODIFIER TO PRODUCT
  // =========================

  app.get(
    '/products/:productId/modifiers',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const productId = Number(request.params.productId);
      if (!Number.isInteger(productId) || productId <= 0) {
        return reply.code(400).send({ error: 'Invalid product ID' });
      }
      const productResult = await pool.query(
        'SELECT id FROM products WHERE id = $1 LIMIT 1',
        [productId]
      );
      if (productResult.rowCount === 0) {
        return reply.code(404).send({ error: 'Product not found' });
      }
      const result = await pool.query(
        `
          SELECT
            m.id, m.name, m.selection_type,
            m.minimum_select, m.maximum_select,
            m.is_required, m.is_active, pm.sort_order,
            COALESCE(
              json_agg(
                json_build_object(
                  'id', mo.id,
                  'name', mo.name,
                  'priceAdjustment', mo.price_adjustment,
                  'isDefault', mo.is_default,
                  'isActive', mo.is_active
                ) ORDER BY mo.sort_order, mo.id
              ) FILTER (WHERE mo.id IS NOT NULL),
              '[]'
            ) AS options
          FROM product_modifiers pm
          JOIN modifiers m ON m.id = pm.modifier_id
          LEFT JOIN modifier_options mo ON mo.modifier_id = m.id
          WHERE pm.product_id = $1
          GROUP BY m.id, pm.sort_order
          ORDER BY pm.sort_order, m.id
        `,
        [productId]
      );
      return {
        productId,
        modifiers: result.rows.map(row => ({
          id: Number(row.id),
          name: row.name,
          selectionType: row.selection_type,
          minimumSelect: Number(row.minimum_select),
          maximumSelect: Number(row.maximum_select),
          isRequired: Boolean(row.is_required),
          isActive: Boolean(row.is_active),
          options: row.options
        }))
      };
    }
  );

  app.post(
    '/products/:productId/modifiers/:modifierId',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const productId = Number(request.params.productId);
      const modifierId = Number(request.params.modifierId);

      if (
        !Number.isInteger(productId) ||
        !Number.isInteger(modifierId)
      ) {
        return reply.code(400).send({
          error: 'Invalid ID'
        });
      }

      await pool.query(
        `
          INSERT INTO product_modifiers (
            product_id,
            modifier_id
          )
          VALUES ($1, $2)

          ON CONFLICT DO NOTHING
        `,
        [
          productId,
          modifierId
        ]
      );

      app.publishRealtimeEvent({
        type: 'product_config.updated',
        resourceId: productId
      });

      return {
        status: 'ok'
      };
    }
  );
  app.post(
    '/modifier-options/:optionId/ingredients',
    {
      preHandler: [
        app.authenticate,
        requireRole(['owner', 'admin'])
      ]
    },
    async (request, reply) => {
      const optionId = Number(request.params.optionId);

      const {
        ingredientId,
        quantityRequired
      } = request.body ?? {};

      const iid = Number(ingredientId);
      const quantity = Number(quantityRequired);

      if (!Number.isInteger(optionId) || optionId <= 0) {
        return reply.code(400).send({
          error: 'Invalid modifier option ID'
        });
      }

      if (!Number.isInteger(iid) || iid <= 0) {
        return reply.code(400).send({
          error: 'Invalid ingredient ID'
        });
      }

      if (!Number.isFinite(quantity) || quantity <= 0) {
        return reply.code(400).send({
          error: 'Invalid quantity'
        });
      }

      try {
        const result = await pool.query(
          `
            INSERT INTO modifier_option_ingredients (
              modifier_option_id,
              ingredient_id,
              quantity_required
            )
            VALUES ($1, $2, $3)

            ON CONFLICT (
              modifier_option_id,
              ingredient_id
            )
            DO UPDATE SET
              quantity_required = EXCLUDED.quantity_required

            RETURNING *
          `,
          [
            optionId,
            iid,
            quantity
          ]
        );

        app.publishRealtimeEvent({
          type: 'product_config.updated',
          resourceId: null
        });

        return {
          ingredientUsage: result.rows[0]
        };

      } catch (error) {
        if (error.code === '23503') {
          return reply.code(400).send({
            error: 'Modifier option or ingredient does not exist'
          });
        }

        throw error;
      }
    }
  );

}
