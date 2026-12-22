import { randomUUID } from 'node:crypto';
import amqp, { type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { MongoClient, ObjectId } from 'mongodb';
import {
  JobMessage,
  MAX_ATTEMPTS,
  QUEUE_DESCRIBE,
  QUEUE_RETRY,
  declareTopology,
  type DocumentStatus,
} from '@filedrop/shared';
import { describe } from './describe.js';

interface DocumentRecord {
  _id: ObjectId;
  mimeType: string;
  size: number;
  status: DocumentStatus;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const log = (level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...extra }));

const MONGO_URL = process.env.MONGO_URL ?? 'mongodb://localhost:27017/filedrop?directConnection=true';
const AMQP_URL =
  process.env.AMQP_URL ?? `amqp://app:${encodeURIComponent(process.env.RABBIT_PW ?? 'guest')}@localhost:5672`;
const PREFETCH = Number(process.env.WORKER_PREFETCH ?? 10);

const mongo = new MongoClient(MONGO_URL, { serverSelectionTimeoutMS: 30_000 });
await mongo.connect();
const documents = mongo.db().collection<DocumentRecord>('documents');

async function connectBroker(): Promise<{ close: () => Promise<void>; ch: ConfirmChannel }> {
  for (let attempt = 1; ; attempt++) {
    try {
      const conn = await amqp.connect(AMQP_URL);
      const ch = await conn.createConfirmChannel();
      // Any broker failure ends the process; Docker restarts it (restart: unless-stopped).
      conn.on('error', (err) => log('error', 'RabbitMQ connection error', { err: String(err) }));
      conn.on('close', () => {
        log('error', 'RabbitMQ connection closed, exiting');
        process.exit(1);
      });
      await declareTopology(ch);
      return { ch, close: () => conn.close() };
    } catch (err) {
      log('warn', 'RabbitMQ not ready, retrying', { attempt, err: String(err) });
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

const { ch, close } = await connectBroker();
await ch.prefetch(PREFETCH);

/** Republish to the backoff queue with attempt + 1, waiting for the broker's confirm. */
function scheduleRetry(job: JobMessage): Promise<void> {
  const next: JobMessage = { ...job, messageId: randomUUID(), attempt: job.attempt + 1 };
  return new Promise((resolve, reject) => {
    ch.sendToQueue(
      QUEUE_RETRY,
      Buffer.from(JSON.stringify(next)),
      { persistent: true, contentType: 'application/json', messageId: next.messageId },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

async function handle(msg: ConsumeMessage): Promise<void> {
  // 1. Validate. A malformed message can never succeed: dead-letter it straight away.
  let job: JobMessage;
  try {
    job = JobMessage.parse(JSON.parse(msg.content.toString('utf8')));
  } catch (err) {
    log('error', 'malformed message, dead-lettering', { err: String(err) });
    ch.nack(msg, false, false);
    return;
  }

  try {
    // 2. Load the record (never the file bytes). Skip if deleted or already described.
    const id = new ObjectId(job.documentId);
    const doc = await documents.findOne({ _id: id });
    if (!doc || doc.description) {
      log('info', 'nothing to do', { documentId: job.documentId, deleted: !doc });
      ch.ack(msg);
      return;
    }

    // 3. Build the description and write it only if nobody else did meanwhile.
    const description = describe(doc);
    const res = await documents.updateOne(
      { _id: id, description: null, status: { $in: ['uploaded', 'failed'] } },
      { $set: { description, status: 'ready', updatedAt: new Date() } },
    );
    log('info', 'described', { documentId: job.documentId, attempt: job.attempt, written: res.modifiedCount === 1 });
    ch.ack(msg);
  } catch (err) {
    log('error', 'job failed', { documentId: job.documentId, attempt: job.attempt, err: String(err) });
    if (job.attempt < MAX_ATTEMPTS) {
      try {
        await scheduleRetry(job);
        ch.ack(msg);
      } catch {
        ch.nack(msg, false, true); // could not queue the retry: let the broker redeliver
      }
      return;
    }
    // Out of attempts: mark the record failed (best effort), then dead-letter.
    await documents
      .updateOne(
        { _id: new ObjectId(job.documentId), description: null },
        { $set: { status: 'failed', updatedAt: new Date() } },
      )
      .catch((e) => log('error', 'could not mark record failed', { err: String(e) }));
    ch.nack(msg, false, false);
  }
}

await ch.consume(QUEUE_DESCRIBE, (msg) => {
  if (msg) void handle(msg);
});
log('info', 'worker started', { queue: QUEUE_DESCRIBE, prefetch: PREFETCH });

async function shutdown(signal: string): Promise<void> {
  log('info', 'shutting down', { signal });
  await close().catch(() => undefined);
  await mongo.close().catch(() => undefined);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
