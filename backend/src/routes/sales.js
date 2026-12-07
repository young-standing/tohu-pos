import pool from '../lib/db.js';

import {
  checkoutSale
} from '../services/checkout/checkout.js';

import {
  getSalesList,
  getSaleDetails,
  getSaleByReceipt
} from '../services/sales/read.js';


function sendError(
  app,
  reply,
  error,
  message
) {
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
        error: error.message,
        ...(error.details ?? {})
      });
  }

  app.log.error(
    {
      err: error
    },
    message
  );

  return reply
    .code(500)
    .send({
      error: message
    });
}


export default async function salesRoutes(app) {

  // =========================================
  // CHECKOUT
  // =========================================

  app.post(
    '/sales/checkout',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        const result =
          await checkoutSale(
            pool,
            request.user,
            request.body
          );

        if (!result.replayed) {
          const branchId = result.sale?.branch?.id ?? request.body?.branchId ?? request.user.branchId;
          const saleId = result.sale?.id ?? result.saleId;
          if (branchId != null) {
            app.publishRealtimeEvent({ type: 'sale.updated', branchId, resourceId: saleId });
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
        return sendError(
          app,
          reply,
          error,
          'Checkout failed'
        );
      }
    }
  );


  // =========================================
  // SALES LIST
  // =========================================

  app.get(
    '/sales',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getSalesList(
          pool,
          request.user,
          request.query
        );

      } catch (error) {
        return sendError(
          app,
          reply,
          error,
          'Failed to load sales'
        );
      }
    }
  );


  // =========================================
  // FIND RECEIPT
  //
  // IMPORTANT:
  // Define this before /sales/:id
  // =========================================

  app.get(
    '/sales/receipt/:receiptNo',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getSaleByReceipt(
          pool,
          request.user,
          request.params.receiptNo,
          request.query?.branchId
        );

      } catch (error) {
        return sendError(
          app,
          reply,
          error,
          'Failed to load receipt'
        );
      }
    }
  );


  // =========================================
  // SINGLE SALE
  // =========================================

  app.get(
    '/sales/:id',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getSaleDetails(
          pool,
          request.user,
          request.params.id
        );

      } catch (error) {
        return sendError(
          app,
          reply,
          error,
          'Failed to load sale'
        );
      }
    }
  );
}
