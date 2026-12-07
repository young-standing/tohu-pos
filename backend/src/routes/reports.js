import pool from '../lib/db.js';

import {
  requireRole
} from '../lib/auth.js';

import {
  getDashboardReport,
  getSalesByDay
} from '../services/reports/service.js';


function sendError(
  app,
  reply,
  error
) {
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
    'Report request failed'
  );


  return reply
    .code(500)
    .send({
      error:
        'Report request failed'
    });
}


export default async function reportRoutes(app) {

  app.get(
    '/reports/dashboard',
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

    async (
      request,
      reply
    ) => {
      try {
        return await getDashboardReport(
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
    '/reports/sales-by-day',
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

    async (
      request,
      reply
    ) => {
      try {
        return await getSalesByDay(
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
}
