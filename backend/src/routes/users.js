import pool from '../lib/db.js';

import {
  requireRole
} from '../lib/auth.js';

import {
  getUsers,
  getUserById,
  createUser,
  updateUser,
  setUserActive,
  resetUserPassword,
  getBranches
} from '../services/users/service.js';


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
    'User management request failed'
  );


  return reply
    .code(500)
    .send({
      error:
        'User management request failed'
    });
}


export default async function userRoutes(app) {

  // -----------------------------------------
  // BRANCHES
  // -----------------------------------------

  app.get(
    '/branches',
    {
      preHandler: [
        app.authenticate
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await getBranches(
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


  // -----------------------------------------
  // USERS LIST
  // -----------------------------------------

  app.get(
    '/users',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await getUsers(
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


  // -----------------------------------------
  // SINGLE USER
  // -----------------------------------------

  app.get(
    '/users/:id',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await getUserById(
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


  // -----------------------------------------
  // CREATE USER
  // -----------------------------------------

  app.post(
    '/users',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        const result =
          await createUser(
            pool,
            request.user,
            request.body
          );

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


  // -----------------------------------------
  // UPDATE USER
  // -----------------------------------------

  app.patch(
    '/users/:id',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await updateUser(
          pool,
          request.user,
          request.params.id,
          request.body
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


  // -----------------------------------------
  // ACTIVATE
  // -----------------------------------------

  app.post(
    '/users/:id/activate',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await setUserActive(
          pool,
          request.user,
          request.params.id,
          true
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


  // -----------------------------------------
  // DEACTIVATE
  // -----------------------------------------

  app.post(
    '/users/:id/deactivate',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await setUserActive(
          pool,
          request.user,
          request.params.id,
          false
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


  // -----------------------------------------
  // RESET PASSWORD
  // -----------------------------------------

  app.post(
    '/users/:id/reset-password',
    {
      preHandler: [
        app.authenticate,

        requireRole([
          'owner',
          'admin'
        ])
      ]
    },
    async (
      request,
      reply
    ) => {
      try {
        return await resetUserPassword(
          pool,
          request.user,
          request.params.id,
          request.body?.password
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
