import jwt from '@fastify/jwt';
import pool from './db.js';

export async function registerAuth(app, { database = pool } = {}) {
  const jwtSecret = process.env.JWT_SECRET;

  if (
    typeof jwtSecret !== 'string' ||
    jwtSecret.length < 32
  ) {
    throw new Error(
      'JWT_SECRET must be set and at least 32 characters long'
    );
  }

  await app.register(jwt, {
    secret: jwtSecret,
    sign: {
      expiresIn: '12h'
    }
  });

  app.decorate(
    'authenticate',
    async function (request, reply) {
      try {
        await request.jwtVerify();

        const userId =
          Number(request.user.userId);

        if (
          !Number.isInteger(userId) ||
          userId <= 0
        ) {
          return reply
            .code(401)
            .send({
              error: 'Unauthorized'
            });
        }

        const result =
          await database.query(
            `
              SELECT
                id,
                username,
                branch_id,
                role,
                is_active
              FROM users
              WHERE id = $1
              LIMIT 1
            `,
            [userId]
          );

        const user =
          result.rows[0];

        if (
          !user ||
          !user.is_active
        ) {
          return reply
            .code(401)
            .send({
              error: 'Unauthorized'
            });
        }

        Object.assign(
          request.user,
          {
            userId:
              Number(user.id),

            username:
              user.username,

            branchId:
              user.branch_id === null
                ? null
                : Number(user.branch_id),

            role:
              user.role
          }
        );

      } catch {
        return reply
          .code(401)
          .send({
            error: 'Unauthorized'
          });
      }
    }
  );
}

export function requireRole(roles) {
  return async function (
    request,
    reply
  ) {
    if (
      !roles.includes(
        request.user.role
      )
    ) {
      return reply
        .code(403)
        .send({
          error: 'Forbidden'
        });
    }
  };
}
