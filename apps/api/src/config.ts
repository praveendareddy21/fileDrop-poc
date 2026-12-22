import { z } from 'zod';

const Env = z.object({
  PORT: z.coerce.number().int().default(3000),
  LOG_LEVEL: z.string().default('info'),
  // Defaults suit local development against `npm run dev:infra`.
  MONGO_URL: z.string().default('mongodb://localhost:27017/filedrop?directConnection=true'),
  AMQP_URL: z.string().optional(),
  RABBIT_PW: z.string().optional(),
  API_KEY: z.string().min(8, 'API_KEY must be at least 8 characters'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(100),
  SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  CLEANUP_INTERVAL_MS: z.coerce.number().int().positive().default(24 * 60 * 60 * 1000),
});

export interface Config {
  port: number;
  logLevel: string;
  mongoUrl: string;
  amqpUrl: string;
  apiKey: string;
  maxUploadBytes: number;
  sweepIntervalMs: number;
  cleanupIntervalMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(env);
  const amqpUrl =
    e.AMQP_URL ?? `amqp://app:${encodeURIComponent(e.RABBIT_PW ?? 'guest')}@localhost:5672`;
  return {
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    mongoUrl: e.MONGO_URL,
    amqpUrl,
    apiKey: e.API_KEY,
    maxUploadBytes: Math.floor(e.MAX_UPLOAD_MB * 1024 * 1024),
    sweepIntervalMs: e.SWEEP_INTERVAL_MS,
    cleanupIntervalMs: e.CLEANUP_INTERVAL_MS,
  };
}
