import pool from '../lib/db.js';

import {
  requireRole
} from '../lib/auth.js';

import {
  getAuditLogs
} from '../services/audit/read.js';


export default async function auditRoutes(app) {

  app.get(
    '/audit-logs',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },

    async (request, reply) => {
      try {
        return await getAuditLogs(
          pool,
          request.query
        );

      } catch (error) {
        if (Number(error.statusCode) >= 400 && Number(error.statusCode) <= 499) {
          return reply.code(Number(error.statusCode)).send({ error: error.message });
        }
        app.log.error(
          { err: error },
          'Audit log query failed'
        );

        return reply
          .code(500)
          .send({
            error: 'Audit log query failed'
          });
      }
    }
  );
}
