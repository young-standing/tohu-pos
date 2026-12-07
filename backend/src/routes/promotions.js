import pool from '../lib/db.js';

import {
  requireRole
} from '../lib/auth.js';

import {
  getPromotions,
  getPromotionById,
  createPromotion,
  updatePromotion,
  setPromotionActive
} from '../services/promotions/service.js';


function sendError(
  app,
  reply,
  error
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
        error:
          error.message,

        ...(error.details ?? {})
      });
  }

  app.log.error(
    {
      err: error
    },
    'Promotion request failed'
  );

  return reply
    .code(500)
    .send({
      error:
        'Promotion request failed'
    });
}

function publishPromotionUpdated(app, result, fallbackId) {
  const promotion = result?.promotion ?? result;
  const resourceId = promotion?.id ?? fallbackId;
  const branchIds = Array.isArray(promotion?.branchIds)
    ? promotion.branchIds
    : [];
  if (branchIds.length === 0) {
    app.publishRealtimeEvent({ type: 'promotion.updated', resourceId });
    return;
  }
  for (const branchId of new Set(branchIds.map(Number))) {
    app.publishRealtimeEvent({ type: 'promotion.updated', branchId, resourceId });
  }
}


export default async function promotionRoutes(app) {

  app.get(
    '/promotions',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getPromotions(
          pool,
          request.query
        );

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );


  app.get(
    '/promotions/:id',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getPromotionById(
          pool,
          request.params.id
        );

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );


  app.post(
    '/promotions',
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
        const result =
          await createPromotion(
          pool,
          request.body,
          request.user
        );

        publishPromotionUpdated(app, result);

        return reply
          .code(201)
          .send(result);

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );


  app.patch(
    '/promotions/:id',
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
        const result = await updatePromotion(
          pool,
          request.params.id,
          request.body,
          request.user
        );
        publishPromotionUpdated(app, result, request.params.id);
        return result;

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );


  app.post(
    '/promotions/:id/activate',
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
        const result = await setPromotionActive(
          pool,
          request.params.id,
          true,
          request.user
        );
        publishPromotionUpdated(app, result, request.params.id);
        return result;

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );


  app.post(
    '/promotions/:id/deactivate',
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
        const result = await setPromotionActive(
          pool,
          request.params.id,
          false,
          request.user
        );
        publishPromotionUpdated(app, result, request.params.id);
        return result;

      } catch (error) {
        return sendError(
          app,
          reply,
          error
        );
      }
    }
  );
}
