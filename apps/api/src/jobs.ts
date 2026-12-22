import { RK_UPLOADED } from '@filedrop/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Store } from './db.js';
import { makeJob, type Publisher } from './mq.js';

/** Republishes records whose job could not be queued at upload time (status `queue_pending`). */
export async function sweepQueuePending(store: Store, publisher: Publisher, log: FastifyBaseLogger): Promise<number> {
  if (!publisher.connected) return 0;
  let count = 0;
  const pending = store.documents.find({ status: 'queue_pending' }).limit(500);
  for await (const rec of pending) {
    if (!(await publisher.publish(makeJob(rec._id.toString(), RK_UPLOADED)))) break;
    await store.documents.updateOne(
      { _id: rec._id, status: 'queue_pending' },
      { $set: { status: 'uploaded', updatedAt: new Date() } },
    );
    count++;
  }
  if (count) log.info({ count }, 'sweeper republished queue_pending jobs');
  return count;
}

/** Removes GridFS files that no `documents` record points to (e.g. after a crash mid-upload). */
export async function cleanupOrphans(store: Store, log: FastifyBaseLogger): Promise<number> {
  const olderThan = new Date(Date.now() - 60 * 60 * 1000); // leave in-flight uploads alone
  const referenced = new Set(
    (await store.documents.find({}, { projection: { fileId: 1 } }).toArray()).map((d) => d.fileId.toString()),
  );
  let removed = 0;
  for await (const file of store.bucket.find({ uploadDate: { $lt: olderThan } })) {
    if (!referenced.has(file._id.toString())) {
      await store.bucket.delete(file._id).catch(() => undefined);
      removed++;
    }
  }
  if (removed) log.info({ removed }, 'removed orphaned GridFS files');
  return removed;
}

export function startJobs(
  store: Store,
  publisher: Publisher,
  log: FastifyBaseLogger,
  opts: { sweepMs: number; cleanupMs: number },
): () => void {
  const guard = (fn: () => Promise<unknown>, what: string) => () => {
    fn().catch((err) => log.error({ err }, `${what} failed`));
  };
  const sweep = setInterval(guard(() => sweepQueuePending(store, publisher, log), 'sweeper'), opts.sweepMs);
  const cleanup = setInterval(guard(() => cleanupOrphans(store, log), 'orphan cleanup'), opts.cleanupMs);
  return () => {
    clearInterval(sweep);
    clearInterval(cleanup);
  };
}
