import type { FastifyInstance } from 'fastify';
import type { Store } from '../db.js';
import type { Publisher } from '../mq.js';

export function registerHealthRoute(app: FastifyInstance, store: Store, publisher: Publisher): void {
  app.get('/api/health', async (_req, reply) => {
    let mongo = false;
    try {
      await store.db.command({ ping: 1 });
      mongo = true;
    } catch {
      /* reported below */
    }
    const rabbitmq = publisher.connected;
    const ok = mongo && rabbitmq;
    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      mongo: mongo ? 'up' : 'down',
      rabbitmq: rabbitmq ? 'up' : 'down',
    });
  });
}
