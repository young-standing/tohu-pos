import {
  publishRealtimeEvent,
  realtimeListenerCount,
  subscribeRealtimeEvents
} from './event_bus.js';

export function resolveRealtimeBranch(user, rawBranchId) {
  const requested = rawBranchId == null ? null : Number(rawBranchId);
  const elevated = ['owner', 'admin'].includes(user.role);
  if (requested !== null && (!Number.isInteger(requested) || requested <= 0)) {
    const error = new Error('Invalid branch ID');
    error.statusCode = 400;
    throw error;
  }
  if (!elevated && requested !== null && requested !== user.branchId) {
    const error = new Error('Forbidden');
    error.statusCode = 403;
    throw error;
  }
  return elevated ? requested : user.branchId;
}

export function canReceiveRealtimeEvent(branchId, event) {
  return event.branchId === null || branchId === null || event.branchId === branchId;
}

export function writeSseFrame(raw, frame, cleanup) {
  if (raw.write(frame)) return true;
  cleanup();
  raw.destroy();
  return false;
}

export default async function realtimeRoutes(app, options = {}) {
  const publishEvent = options.publishEvent ?? publishRealtimeEvent;
  const heartbeatMs = options.heartbeatMs ?? 25000;
  app.decorate('publishRealtimeEvent', (event) => {
    try {
      const published = publishEvent(event);
      app.log.debug({ type: published.type, branchId: published.branchId }, 'Realtime event published');
      return published;
    } catch (error) {
      app.log.error({ err: error, type: event?.type }, 'Realtime publish failed');
      return null;
    }
  });

  app.get('/events', { preHandler: [app.authenticate] }, async (request, reply) => {
    let branchId;
    try {
      branchId = resolveRealtimeBranch(request.user, request.query?.branchId);
    } catch (error) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    const lastEventId = request.headers['last-event-id'] ?? null;

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    reply.raw.flushHeaders?.();
    reply.raw.write(': connected\n\n');

    let cleanedUp = false;
    let heartbeat;
    let unsubscribe = () => {};
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe();
      app.log.info({ branchId, connections: realtimeListenerCount() }, 'SSE connection closed');
    };

    unsubscribe = subscribeRealtimeEvents((event) => {
      if (!canReceiveRealtimeEvent(branchId, event)) return;
      writeSseFrame(reply.raw,
        `id: ${event.eventId}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
      , cleanup);
    });
    heartbeat = setInterval(() => {
      writeSseFrame(reply.raw, ': heartbeat\n\n', cleanup);
    }, heartbeatMs);
    app.log.info(
      { branchId, lastEventId, connections: realtimeListenerCount() },
      'SSE connection opened'
    );
    request.raw.once('close', cleanup);
  });
}
