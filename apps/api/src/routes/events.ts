import type { ServerResponse } from 'node:http';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { ChangeStream } from 'mongodb';
import type { FileEvent } from '@filedrop/shared';
import type { DocumentRecord, Store } from '../db.js';
import { toDto } from '../dto.js';

/** Fans MongoDB change-stream events out to every connected Server-Sent Events client. */
export class EventHub {
  private clients = new Set<ServerResponse>();
  private stream?: ChangeStream<DocumentRecord>;
  private heartbeat?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly store: Store,
    private readonly log: FastifyBaseLogger,
  ) {}

  start(): void {
    this.watch();
    this.heartbeat = setInterval(() => {
      for (const res of this.clients) res.write(': ping\n\n');
    }, 20_000);
  }

  private watch(): void {
    if (this.stopped) return;
    const stream = this.store.documents.watch([], { fullDocument: 'updateLookup' });
    stream.on('change', (change) => {
      if (change.operationType === 'delete') {
        this.broadcast({ type: 'delete', id: change.documentKey._id.toString() });
      } else if (
        (change.operationType === 'insert' ||
          change.operationType === 'update' ||
          change.operationType === 'replace') &&
        change.fullDocument
      ) {
        this.broadcast({ type: 'upsert', file: toDto(change.fullDocument) });
      }
    });
    stream.on('error', (err) => {
      this.log.error({ err }, 'change stream failed, restarting');
      stream.close().catch(() => undefined);
      setTimeout(() => this.watch(), 2000);
    });
    this.stream = stream;
  }

  private broadcast(event: FileEvent): void {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) res.write(frame);
  }

  add(res: ServerResponse): void {
    this.clients.add(res);
  }

  remove(res: ServerResponse): void {
    this.clients.delete(res);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const res of this.clients) res.end();
    this.clients.clear();
    await this.stream?.close().catch(() => undefined);
  }
}

export function registerEventRoutes(app: FastifyInstance, hub: EventHub): void {
  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    hub.add(res);
    req.raw.on('close', () => hub.remove(res));
  });
}
