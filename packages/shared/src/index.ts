import { z } from 'zod';

// ---------------------------------------------------------------- limits

export const MAX_UPLOAD_BYTES_DEFAULT = 100 * 1024 * 1024;
export const MAX_DESCRIPTION_LENGTH = 1000;
export const MAX_NAME_LENGTH = 255;
export const MAX_ATTEMPTS = 3;

/** MIME types accepted after sniffing the first bytes of the file. */
export const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'text/plain',
  'text/csv',
  'text/markdown',
] as const;

export function isAllowedMime(mime: string): boolean {
  return (ALLOWED_MIME_TYPES as readonly string[]).includes(mime);
}

// ---------------------------------------------------------------- records

export const DOCUMENT_STATUSES = ['uploaded', 'ready', 'failed', 'queue_pending'] as const;
export const DocumentStatus = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof DocumentStatus>;

/** A document as returned by the REST API (ids and dates are strings). */
export const FileDto = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string(),
  status: DocumentStatus,
  description: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FileDto = z.infer<typeof FileDto>;

// ---------------------------------------------------------------- errors

export const ERROR_CODES = [
  'UNAUTHORIZED',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_TYPE',
  'DUPLICATE_FILE',
  'INVALID_STATE',
  'RANGE_NOT_SATISFIABLE',
  'BAD_REQUEST',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Present on DUPLICATE_FILE: the file that already holds this content. */
    existing?: { id: string; name: string; createdAt: string };
  };
}

// ---------------------------------------------------------------- API shapes

export const ListQuery = z.object({
  q: z.string().trim().min(1).optional(),
  status: DocumentStatus.optional(),
  sort: z.enum(['createdAt', 'size']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});
export type ListQuery = z.infer<typeof ListQuery>;

export const PatchBody = z
  .object({
    name: z.string().trim().min(1).max(MAX_NAME_LENGTH).optional(),
    description: z.string().trim().min(1).max(MAX_DESCRIPTION_LENGTH).optional(),
  })
  .refine((b) => b.name !== undefined || b.description !== undefined, {
    message: 'Provide name and/or description',
  });
export type PatchBody = z.infer<typeof PatchBody>;

export type UploadResult =
  | { ok: true; file: FileDto }
  | { ok: false; name: string; error: ApiErrorBody['error'] };

export interface UploadResponse {
  results: UploadResult[];
}

export interface ListResponse {
  items: FileDto[];
  nextCursor: string | null;
}

/** Payload of each Server-Sent Event on /api/events. */
export type FileEvent =
  | { type: 'upsert'; file: FileDto }
  | { type: 'delete'; id: string };

// ---------------------------------------------------------------- RabbitMQ

export const EXCHANGE = 'files';
export const DLX = 'files.dlx';
export const QUEUE_DESCRIBE = 'describe';
export const QUEUE_RETRY = 'describe.retry';
export const QUEUE_DLQ = 'describe.dlq';
export const RK_UPLOADED = 'file.uploaded';
export const RK_REPROCESS = 'file.reprocess';
export const RETRY_DELAY_MS = 30_000;
export const DELIVERY_LIMIT = 5;

export const JobMessage = z.object({
  messageId: z.string().uuid(),
  type: z.enum([RK_UPLOADED, RK_REPROCESS]),
  documentId: z.string().regex(/^[0-9a-f]{24}$/),
  attempt: z.number().int().min(1),
  occurredAt: z.string(),
});
export type JobMessage = z.infer<typeof JobMessage>;

/** The few channel methods needed to declare the topology (satisfied by amqplib). */
export interface TopologyChannel {
  assertExchange(name: string, type: string, options?: object): Promise<unknown>;
  assertQueue(name: string, options?: object): Promise<unknown>;
  bindQueue(queue: string, exchange: string, pattern: string): Promise<unknown>;
}

/** Idempotent. Called by both the API and the worker on startup. */
export async function declareTopology(ch: TopologyChannel): Promise<void> {
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DLX, 'direct', { durable: true });

  await ch.assertQueue(QUEUE_DESCRIBE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': DELIVERY_LIMIT,
      'x-dead-letter-exchange': DLX,
      'x-dead-letter-routing-key': 'describe',
    },
  });
  await ch.bindQueue(QUEUE_DESCRIBE, EXCHANGE, RK_UPLOADED);
  await ch.bindQueue(QUEUE_DESCRIBE, EXCHANGE, RK_REPROCESS);

  // Backoff queue: messages wait here, then dead-letter back into the exchange.
  await ch.assertQueue(QUEUE_RETRY, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': RETRY_DELAY_MS,
      'x-dead-letter-exchange': EXCHANGE,
      'x-dead-letter-routing-key': RK_UPLOADED,
    },
  });

  await ch.assertQueue(QUEUE_DLQ, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });
  await ch.bindQueue(QUEUE_DLQ, DLX, 'describe');
}
