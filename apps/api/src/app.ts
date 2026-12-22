import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@filedrop/shared';
import type { Config } from './config.js';
import type { Store } from './db.js';
import { HttpError } from './errors.js';
import type { Publisher } from './mq.js';
import { EventHub, registerEventRoutes } from './routes/events.js';
import { registerFileRoutes } from './routes/files.js';
import { registerHealthRoute } from './routes/health.js';

function keyMatches(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildApp(config: Config, store: Store, publisher: Publisher): { app: FastifyInstance; hub: EventHub } {
  const app = Fastify({ logger: { level: config.logLevel } });
  const hub = new EventHub(store, app.log);

  app.register(multipart, {
    throwFileSizeLimit: false, // oversize files are flagged as truncated and answered with 413
    limits: { fileSize: config.maxUploadBytes, files: 50, fields: 200, parts: 400 },
  });

  // Static API key for the single demo user. Health stays open for Docker health checks.
  app.addHook('onRequest', async (req) => {
    if (req.url.split('?')[0] === '/api/health') return;
    if (!keyMatches(req.headers['x-api-key'], config.apiKey)) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid X-API-Key header');
    }
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    const send = (status: number, error: ApiErrorBody['error']) => reply.code(status).send({ error });
    if (err instanceof HttpError) return send(err.status, err.toBody());
    if (err instanceof ZodError) {
      return send(400, {
        code: 'VALIDATION_ERROR',
        message: err.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '),
      });
    }
    const status = (err as FastifyError).statusCode;
    if (status && status < 500) {
      return send(status, { code: status === 413 ? 'FILE_TOO_LARGE' : 'BAD_REQUEST', message: err.message });
    }
    req.log.error({ err }, 'unhandled error');
    return send(500, { code: 'INTERNAL_ERROR', message: 'Internal server error' });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } } satisfies ApiErrorBody),
  );

  registerHealthRoute(app, store, publisher);
  registerFileRoutes(app, { store, publisher, config });
  registerEventRoutes(app, hub);
  return { app, hub };
}
