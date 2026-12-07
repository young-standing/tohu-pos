import Fastify from 'fastify';
import { isIP } from 'node:net';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import bcrypt from 'bcryptjs';

import pool from './lib/db.js';
import {
  registerAuth,
  requireRole
} from './lib/auth.js';

import catalogRoutes from './routes/catalog.js';
import inventoryRoutes from './routes/inventory.js';
import salesRoutes from './routes/sales.js';
import refundRoutes from './routes/refunds.js';
import promotionRoutes from './routes/promotions.js';
import userRoutes from './routes/users.js';
import shiftRoutes from './routes/shifts.js';
import reportRoutes from './routes/reports.js';
import auditRoutes from './routes/audit.js';
import realtimeRoutes from './realtime/sse.js';

const app = Fastify({
  logger: true,
  trustProxy: false
});

await app.register(helmet);

// =====================================================
// GLOBAL RATE LIMIT
//
// Protects API from accidental request floods
// and basic abuse.
//
// Per IP:
// 300 requests / minute
// =====================================================

await app.register(rateLimit, {
  global: true,
  max: 300,
  timeWindow: '1 minute',

  keyGenerator(request) {
    const cfIp =
      request.headers['cf-connecting-ip'];

    if (
      typeof cfIp === 'string' &&
      isIP(cfIp)
    ) {
      return cfIp;
    }

    return request.ip;
  }
});


await app.register(cors, {
  origin: false
});

// =====================================================
// GLOBAL ERROR HANDLER
//
// 4xx = expected client/framework errors.
// 5xx = log internally, return generic response.
// Prevents SQL errors, stack traces and internal
// implementation details from leaking to clients.
// =====================================================

app.setErrorHandler(
  (error, request, reply) => {
    const statusCode =
      Number(error.statusCode);

    if (
      Number.isInteger(statusCode) &&
      statusCode >= 400 &&
      statusCode <= 499
    ) {
      return reply
        .code(statusCode)
        .send({
          error:
            error.message ||
            'Request failed'
        });
    }

    request.log.error(
      { err: error },
      'Unhandled request error'
    );

    return reply
      .code(500)
      .send({
        error: 'Internal Server Error'
      });
  }
);

await registerAuth(app);
await realtimeRoutes(app);
await app.register(catalogRoutes);
await app.register(inventoryRoutes);
await app.register(salesRoutes);
await app.register(refundRoutes);
await app.register(promotionRoutes);
await app.register(userRoutes);
await app.register(shiftRoutes);
await app.register(reportRoutes);
await app.register(auditRoutes);

app.get('/health', async () => {
  return {
    status: 'ok',
    service: 'tohu-pos-backend'
  };
});

app.get(
  '/health/db',
  {
    preHandler: [
      app.authenticate,
      requireRole(['owner', 'admin'])
    ]
  },
  async () => {
    const result =
      await pool.query(
        'SELECT NOW() AS db_time'
      );

    return {
      status: 'ok',
      database: 'connected',
      db_time:
        result.rows[0].db_time
    };
  }
);

app.post(
  '/auth/login',
  {
    config: {
      rateLimit: {
        max: 5,
        timeWindow: '1 minute'
      }
    }
  },
  async (request, reply) => {
  const { username, password } = request.body ?? {};

  if (!username || !password) {
    return reply.code(400).send({
      error: 'Username and password are required'
    });
  }

  const result = await pool.query(
    `
      SELECT
        id,
        branch_id,
        username,
        password_hash,
        role,
        is_active
      FROM users
      WHERE LOWER(username) = LOWER($1)
      LIMIT 1
    `,
    [username]
  );

  const user = result.rows[0];

  if (!user || !user.is_active) {
    return reply.code(401).send({
      error: 'Invalid username or password'
    });
  }

  const validPassword = await bcrypt.compare(
    password,
    user.password_hash
  );

  if (!validPassword) {
    return reply.code(401).send({
      error: 'Invalid username or password'
    });
  }

  const token = app.jwt.sign({
    userId: user.id,
    branchId: user.branch_id,
    role: user.role
  });

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      branchId: user.branch_id
    }
  };
});

app.get(
  '/me',
  {
    preHandler: [app.authenticate]
  },
  async (request) => {
    const result = await pool.query(
      `
        SELECT
          u.id,
          u.username,
          u.role,
          u.branch_id,
          b.name AS branch_name
        FROM users u
        LEFT JOIN branches b
          ON b.id = u.branch_id
        WHERE u.id = $1
        LIMIT 1
      `,
      [request.user.userId]
    );

    return {
      user: result.rows[0]
    };
  }
);

app.get(
  '/categories',
  {
    preHandler: [app.authenticate]
  },
  async () => {
    const result = await pool.query(`
      SELECT
        id,
        name,
        is_active,
        created_at
      FROM categories
      ORDER BY name ASC
    `);

    return {
      categories: result.rows
    };
  }
);

app.post(
  '/categories',
  {
    preHandler: [
      app.authenticate,
      requireRole(['owner', 'admin'])
    ]
  },
  async (request, reply) => {
    const { name } = request.body ?? {};

    if (!name?.trim()) {
      return reply.code(400).send({
        error: 'Category name is required'
      });
    }

    try {
      const result = await pool.query(
        `
          INSERT INTO categories (name)
          VALUES ($1)
          RETURNING *
        `,
        [name.trim()]
      );

      app.publishRealtimeEvent({ type: 'category.updated', resourceId: result.rows[0].id });

      return reply.code(201).send({
        category: result.rows[0]
      });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({
          error: 'Category already exists'
        });
      }

      throw error;
    }
  }
);

app.get(
  '/products',
  {
    preHandler: [app.authenticate]
  },
  async (request) => {
    const { categoryId, active } = request.query ?? {};

    const values = [];
    const conditions = [];

    if (categoryId) {
      values.push(categoryId);
      conditions.push(`p.category_id = $${values.length}`);
    }

    if (active === 'true' || active === 'false') {
      values.push(active === 'true');
      conditions.push(`p.is_active = $${values.length}`);
    }

    const where =
      conditions.length > 0
        ? `WHERE ${conditions.join(' AND ')}`
        : '';

    const result = await pool.query(
      `
        SELECT
          p.id,
          p.category_id,
          c.name AS category_name,
          p.name,
          p.sku,
          p.barcode,
          p.selling_price,
          p.cost_price,
          p.is_active,
          p.created_at,
          p.updated_at
        FROM products p
        LEFT JOIN categories c
          ON c.id = p.category_id
        ${where}
        ORDER BY p.name ASC
      `,
      values
    );

    return {
      products: result.rows
    };
  }
);

app.post(
  '/products',
  {
    preHandler: [
      app.authenticate,
      requireRole(['owner', 'admin'])
    ]
  },
  async (request, reply) => {
    const {
      categoryId,
      name,
      sku,
      barcode,
      sellingPrice,
      costPrice
    } = request.body ?? {};

    if (!name?.trim()) {
      return reply.code(400).send({
        error: 'Product name is required'
      });
    }

    const sell = Number(sellingPrice);
    const cost = Number(costPrice ?? 0);

    if (!Number.isFinite(sell) || sell < 0) {
      return reply.code(400).send({
        error: 'Invalid selling price'
      });
    }

    if (!Number.isFinite(cost) || cost < 0) {
      return reply.code(400).send({
        error: 'Invalid cost price'
      });
    }

    try {
      const result = await pool.query(
        `
          INSERT INTO products (
            category_id,
            name,
            sku,
            barcode,
            selling_price,
            cost_price
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING *
        `,
        [
          categoryId || null,
          name.trim(),
          sku?.trim() || null,
          barcode?.trim() || null,
          sell,
          cost
        ]
      );

      app.publishRealtimeEvent({ type: 'product.updated', resourceId: result.rows[0].id });

      return reply.code(201).send({
        product: result.rows[0]
      });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({
          error: 'SKU or barcode already exists'
        });
      }

      if (error.code === '23503') {
        return reply.code(400).send({
          error: 'Invalid category'
        });
      }

      throw error;
    }
  }
);

app.patch(
  '/products/:id',
  {
    preHandler: [
      app.authenticate,
      requireRole(['owner', 'admin'])
    ]
  },
  async (request, reply) => {
    const productId = Number(request.params.id);

    if (!Number.isInteger(productId) || productId <= 0) {
      return reply.code(400).send({
        error: 'Invalid product ID'
      });
    }

    const {
      categoryId,
      name,
      sku,
      barcode,
      sellingPrice,
      costPrice,
      isActive
    } = request.body ?? {};

    const updates = [];
    const values = [];

    function addUpdate(column, value) {
      values.push(value);
      updates.push(`${column} = $${values.length}`);
    }

    if (categoryId !== undefined) {
      addUpdate('category_id', categoryId || null);
    }

    if (name !== undefined) {
      if (!name?.trim()) {
        return reply.code(400).send({
          error: 'Product name cannot be empty'
        });
      }

      addUpdate('name', name.trim());
    }

    if (sku !== undefined) {
      addUpdate('sku', sku?.trim() || null);
    }

    if (barcode !== undefined) {
      addUpdate('barcode', barcode?.trim() || null);
    }

    if (sellingPrice !== undefined) {
      const price = Number(sellingPrice);

      if (!Number.isFinite(price) || price < 0) {
        return reply.code(400).send({
          error: 'Invalid selling price'
        });
      }

      addUpdate('selling_price', price);
    }

    if (costPrice !== undefined) {
      const cost = Number(costPrice);

      if (!Number.isFinite(cost) || cost < 0) {
        return reply.code(400).send({
          error: 'Invalid cost price'
        });
      }

      addUpdate('cost_price', cost);
    }

    if (isActive !== undefined) {
      if (typeof isActive !== 'boolean') {
        return reply.code(400).send({
          error: 'isActive must be true or false'
        });
      }

      addUpdate('is_active', isActive);
    }

    if (updates.length === 0) {
      return reply.code(400).send({
        error: 'No fields to update'
      });
    }

    addUpdate('updated_at', new Date());

    values.push(productId);

    try {
      const result = await pool.query(
        `
          UPDATE products
          SET ${updates.join(', ')}
          WHERE id = $${values.length}
          RETURNING *
        `,
        values
      );

      if (result.rowCount === 0) {
        return reply.code(404).send({
          error: 'Product not found'
        });
      }

      app.publishRealtimeEvent({ type: 'product.updated', resourceId: productId });

      return {
        product: result.rows[0]
      };
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({
          error: 'SKU or barcode already exists'
        });
      }

      if (error.code === '23503') {
        return reply.code(400).send({
          error: 'Invalid category'
        });
      }

      throw error;
    }
  }
);

app.get(
  '/inventory',
  {
    preHandler: [app.authenticate]
  },
  async (request, reply) => {
    const requestedBranchId = Number(
      request.query?.branchId || request.user.branchId
    );

    if (!Number.isInteger(requestedBranchId) || requestedBranchId <= 0) {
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
          p.id AS product_id,
          p.name AS product_name,
          p.sku,
          p.selling_price,
          COALESCE(i.quantity, 0) AS quantity,
          COALESCE(i.reorder_level, 0) AS reorder_level
        FROM products p
        LEFT JOIN inventory i
          ON i.product_id = p.id
         AND i.branch_id = $1
        WHERE p.is_active = TRUE
        ORDER BY p.name ASC
      `,
      [requestedBranchId]
    );

    return {
      branchId: requestedBranchId,
      inventory: result.rows
    };
  }
);

app.post(
  '/inventory/adjust',
  {
    preHandler: [
      app.authenticate,
      requireRole(['owner', 'admin', 'manager'])
    ]
  },
  async (request, reply) => {
    const {
      branchId,
      productId,
      quantityChange,
      movementType = 'adjustment',
      note
    } = request.body ?? {};

    const targetBranchId = Number(
      branchId || request.user.branchId
    );

    const targetProductId = Number(productId);
    const change = Number(quantityChange);

    if (!Number.isInteger(targetBranchId) || targetBranchId <= 0) {
      return reply.code(400).send({
        error: 'Invalid branch ID'
      });
    }

    if (!Number.isInteger(targetProductId) || targetProductId <= 0) {
      return reply.code(400).send({
        error: 'Invalid product ID'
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
      'return'
    ];

    if (!allowedTypes.includes(movementType)) {
      return reply.code(400).send({
        error: 'Invalid movement type'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const productResult = await client.query(
        `
          SELECT id
          FROM products
          WHERE id = $1
          FOR UPDATE
        `,
        [targetProductId]
      );

      if (productResult.rowCount === 0) {
        await client.query('ROLLBACK');

        return reply.code(404).send({
          error: 'Product not found'
        });
      }

      const inventoryResult = await client.query(
        `
          INSERT INTO inventory (
            branch_id,
            product_id,
            quantity
          )
          VALUES ($1, $2, $3)

          ON CONFLICT (branch_id, product_id)
          DO UPDATE SET
            quantity = inventory.quantity + EXCLUDED.quantity,
            updated_at = NOW()

          RETURNING *
        `,
        [
          targetBranchId,
          targetProductId,
          change
        ]
      );

      const inventory = inventoryResult.rows[0];

      if (Number(inventory.quantity) < 0) {
        await client.query('ROLLBACK');

        return reply.code(400).send({
          error: 'Insufficient stock'
        });
      }

      await client.query(
        `
          INSERT INTO stock_movements (
            branch_id,
            product_id,
            movement_type,
            quantity_change,
            note,
            created_by
          )
          VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [
          targetBranchId,
          targetProductId,
          movementType,
          change,
          note?.trim() || null,
          request.user.userId
        ]
      );

      await client.query('COMMIT');

      app.publishRealtimeEvent({
        type: 'inventory.updated',
        branchId: targetBranchId,
        resourceId: targetProductId
      });

      return {
        inventory
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
);

const port = Number(process.env.PORT || 3000);

await app.listen({
  host: '0.0.0.0',
  port
});
