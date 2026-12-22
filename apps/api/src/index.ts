import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { connectStore } from './db.js';
import { startJobs } from './jobs.js';
import { Publisher } from './mq.js';

const config = loadConfig();
const store = await connectStore(config.mongoUrl);

// The Fastify logger is created inside buildApp; Publisher gets a lightweight proxy first.
const logProxy = {
  info: (o: unknown, m?: string) => app.log.info(o as object, m),
  warn: (o: unknown, m?: string) => app.log.warn(o as object, m),
  error: (o: unknown, m?: string) => app.log.error(o as object, m),
};
const publisher = new Publisher(config.amqpUrl, logProxy);
const { app, hub } = buildApp(config, store, publisher);

await publisher.start();
hub.start();
const stopJobs = startJobs(store, publisher, app.log, {
  sweepMs: config.sweepIntervalMs,
  cleanupMs: config.cleanupIntervalMs,
});
await app.listen({ port: config.port, host: '0.0.0.0' });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down');
  stopJobs();
  await hub.stop();
  await app.close();
  await publisher.stop();
  await store.client.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
