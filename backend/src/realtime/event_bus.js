import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publishRealtimeEvent(input) {
  const event = {
    type: input.type,
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    branchId: input.branchId == null ? null : Number(input.branchId),
    resourceId: input.resourceId == null ? null : Number(input.resourceId)
  };
  bus.emit('event', event);
  return event;
}

export function subscribeRealtimeEvents(listener) {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}

export function realtimeListenerCount() {
  return bus.listenerCount('event');
}
