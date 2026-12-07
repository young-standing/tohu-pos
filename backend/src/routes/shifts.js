import pool from '../lib/db.js';

import {
  openShift,
  getCurrentShift,
  getShifts,
  getShiftById,
  addCashMovement,
  closeShift
} from '../services/shifts/service.js';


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
    'Shift request failed'
  );


  return reply
    .code(500)
    .send({
      error:
        'Shift request failed'
    });
}


export default async function shiftRoutes(app) {

  app.post(
    '/shifts/open',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        const result =
          await openShift(
            pool,
            request.user,
            request.body
          );

        app.publishRealtimeEvent({
          type: 'shift.updated',
          branchId: result.shift?.branchId,
          resourceId: result.shift?.id
        });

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


  // Must stay before /shifts/:id
  app.get(
    '/shifts/current',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getCurrentShift(
          pool,
          request.user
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
    '/shifts',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getShifts(
          pool,
          request.user,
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
    '/shifts/:id',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        return await getShiftById(
          pool,
          request.user,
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
    '/shifts/:id/cash-movements',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        const result =
          await addCashMovement(
            pool,
            request.user,
            request.params.id,
            request.body
          );

        app.publishRealtimeEvent({
          type: 'shift.updated',
          branchId: result.branchId ?? request.user.branchId,
          resourceId: result.cashMovement?.shiftId
        });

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


  app.post(
    '/shifts/:id/close',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (request, reply) => {
      try {
        const result = await closeShift(
          pool,
          request.user,
          request.params.id,
          request.body
        );

        app.publishRealtimeEvent({
          type: 'shift.updated',
          branchId: result.shift?.branchId,
          resourceId: result.shift?.id
        });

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
