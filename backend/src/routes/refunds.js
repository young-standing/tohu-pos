import pool from '../lib/db.js';

import {
  requireRole
} from '../lib/auth.js';

import {
  refundSale
} from '../services/refunds/refund.js';


export default async function refundRoutes(app) {

  app.post(
    '/sales/:id/refunds',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin',
          'manager'
        ])
      ]
    },

    async (request, reply) => {
      try {

        const result =
          await refundSale(
            pool,
            request.user,
            request.params.id,
            request.body
          );

        if (!result.replayed) {
          const branchId = result.refund?.branchId ?? request.user.branchId;
          if (branchId != null) {
            app.publishRealtimeEvent({ type: 'sale.updated', branchId, resourceId: request.params.id });
            app.publishRealtimeEvent({ type: 'inventory.updated', branchId });
          }
        }


        return reply
          .code(
              result.replayed
                ? 200
                : 201
            )
            .send(result);


      } catch (error) {

        const statusCode =
          Number(
            error.statusCode
          );


        if (
          Number.isInteger(
            statusCode
          ) &&
          statusCode >= 400 &&
          statusCode <= 499
        ) {
          return reply
            .code(statusCode)
            .send({
              error:
                error.message,

              ...(error.details ?? {})
            });
        }


        app.log.error(
          {
            err: error
          },
          'Refund failed'
        );


        return reply
          .code(500)
          .send({
            error:
              'Refund failed'
          });
      }
    }
  );
}
