import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { MultipartFile } from '@fastify/multipart';
import { fileTypeFromBuffer } from 'file-type';
import { ObjectId, type Filter } from 'mongodb';
import {
  ListQuery,
  MAX_DESCRIPTION_LENGTH,
  PatchBody,
  RK_REPROCESS,
  RK_UPLOADED,
  isAllowedMime,
  type ApiErrorBody,
  type ListResponse,
  type UploadResponse,
  type UploadResult,
} from '@filedrop/shared';
import type { Config } from '../config.js';
import type { DocumentRecord, Store } from '../db.js';
import { toDto } from '../dto.js';
import { HttpError } from '../errors.js';
import { makeJob, type Publisher } from '../mq.js';
import {
  contentDisposition,
  decodeCursor,
  encodeCursor,
  isDuplicateKey,
  mimeForText,
  parseId,
  parseRange,
  sanitizeName,
} from '../util.js';

interface Deps {
  store: Store;
  publisher: Publisher;
  config: Config;
}

type Outcome = { status: number; result: UploadResult };

const SNIFF_BYTES = 64 * 1024;

export function registerFileRoutes(app: FastifyInstance, { store, publisher, config }: Deps): void {
  const { documents, bucket } = store;

  // ------------------------------------------------------------ upload
  async function storeOne(part: MultipartFile, descriptionRaw: string | undefined): Promise<Outcome> {
    const name = sanitizeName(part.filename);
    const fail = (status: number, error: ApiErrorBody['error']): Outcome => ({
      status,
      result: { ok: false, name, error },
    });
    const description = descriptionRaw?.trim() ? descriptionRaw.trim() : null;

    if (description && description.length > MAX_DESCRIPTION_LENGTH) {
      part.file.resume();
      return fail(400, {
        code: 'VALIDATION_ERROR',
        message: `Description is longer than ${MAX_DESCRIPTION_LENGTH} characters`,
      });
    }

    // Stream straight into GridFS while hashing, counting and keeping the head for sniffing.
    const hash = createHash('sha256');
    let size = 0;
    const head: Buffer[] = [];
    let headLen = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        if (headLen < SNIFF_BYTES) {
          head.push(chunk);
          headLen += chunk.length;
        }
        cb(null, chunk);
      },
    });
    const upload = bucket.openUploadStream(name);
    try {
      await pipeline(part.file, meter, upload);
    } catch (err) {
      await upload.abort().catch(() => undefined); // leaves no partial chunks behind
      throw err;
    }

    const discard = () => bucket.delete(upload.id).catch(() => undefined);

    if (part.file.truncated) {
      await discard();
      return fail(413, {
        code: 'FILE_TOO_LARGE',
        message: `File exceeds the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB limit`,
      });
    }
    if (size === 0) {
      await discard();
      return fail(400, { code: 'VALIDATION_ERROR', message: 'File is empty' });
    }

    // The real type comes from the content, not from the client's declared type.
    const headBuf = Buffer.concat(head).subarray(0, SNIFF_BYTES);
    const sniffed = await fileTypeFromBuffer(headBuf);
    const mimeType = sniffed?.mime ?? mimeForText(name, headBuf);
    if (!mimeType || !isAllowedMime(mimeType)) {
      await discard();
      return fail(415, {
        code: 'UNSUPPORTED_TYPE',
        message: mimeType
          ? `File type ${mimeType} is not allowed`
          : 'Could not verify the file type, so it was not accepted',
      });
    }

    const sha256 = hash.digest('hex');
    const duplicate = async (): Promise<Outcome | null> => {
      const existing = await documents.findOne({ sha256 });
      if (!existing) return null;
      await discard();
      return fail(409, {
        code: 'DUPLICATE_FILE',
        message: `Identical to existing file '${existing.name}'`,
        existing: {
          id: existing._id.toString(),
          name: existing.name,
          createdAt: existing.createdAt.toISOString(),
        },
      });
    };
    const early = await duplicate();
    if (early) return early;

    const now = new Date();
    const record: DocumentRecord = {
      _id: new ObjectId(),
      name,
      mimeType,
      size,
      sha256,
      fileId: upload.id,
      status: description ? 'ready' : 'uploaded',
      description,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await documents.insertOne(record);
    } catch (err) {
      if (isDuplicateKey(err)) {
        // Lost a race with an identical concurrent upload.
        const lost = await duplicate();
        if (lost) return lost;
      }
      await discard();
      throw err;
    }

    // Only files without a user description need the background job.
    if (!description) {
      const confirmed = await publisher.publish(makeJob(record._id.toString(), RK_UPLOADED));
      if (!confirmed) {
        await documents.updateOne(
          { _id: record._id, status: 'uploaded' },
          { $set: { status: 'queue_pending', updatedAt: new Date() } },
        );
        record.status = 'queue_pending';
      }
    }
    return { status: 201, result: { ok: true, file: toDto(record) } };
  }

  app.post('/api/files', async (req, reply) => {
    if (!req.isMultipart()) {
      throw new HttpError(400, 'BAD_REQUEST', 'Expected multipart/form-data');
    }
    const outcomes: Outcome[] = [];
    let pendingDescription: string | undefined;

    for await (const part of req.parts()) {
      if (part.type === 'field') {
        // A "description" field applies to the next "file" part.
        if (part.fieldname === 'description' && typeof part.value === 'string') {
          pendingDescription = part.value;
        }
        continue;
      }
      const description = pendingDescription;
      pendingDescription = undefined;
      outcomes.push(await storeOne(part, description));
    }

    if (outcomes.length === 0) {
      throw new HttpError(400, 'BAD_REQUEST', 'No file found in the request');
    }
    const results = outcomes.map((o) => o.result);
    if (outcomes.some((o) => o.status === 201)) {
      return reply.code(201).send({ results } satisfies UploadResponse);
    }
    const first = outcomes[0]!;
    const firstError = first.result.ok ? undefined : first.result.error;
    return reply.code(first.status).send({ error: firstError, results });
  });

  // ------------------------------------------------------------ list
  app.get('/api/files', async (req): Promise<ListResponse> => {
    const { q, status, sort, order, limit, cursor } = ListQuery.parse(req.query);
    const dir = order === 'asc' ? 1 : -1;
    const op = dir === 1 ? '$gt' : '$lt';
    const filter: Filter<DocumentRecord> = {};
    if (q) filter.$text = { $search: q };
    if (status) filter.status = status;
    if (cursor) {
      const c = decodeCursor(cursor);
      const v = sort === 'size' ? Number(c.v) : new Date(String(c.v));
      const id = new ObjectId(c.id);
      filter.$and = [{ $or: [{ [sort]: { [op]: v } }, { [sort]: v, _id: { [op]: id } }] }];
    }

    const rows = await documents
      .find(filter)
      .sort({ [sort]: dir, _id: dir })
      .limit(limit + 1)
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ v: sort === 'size' ? last.size : last.createdAt.toISOString(), id: last._id.toString() })
        : null;
    return { items: page.map(toDto), nextCursor };
  });

  // ------------------------------------------------------------ one record
  async function loadOr404(rawId: string): Promise<DocumentRecord> {
    const rec = await documents.findOne({ _id: parseId(rawId) });
    if (!rec) throw new HttpError(404, 'NOT_FOUND', 'File not found');
    return rec;
  }

  app.get<{ Params: { id: string } }>('/api/files/:id', async (req) => toDto(await loadOr404(req.params.id)));

  // ------------------------------------------------------------ download
  app.get<{ Params: { id: string } }>('/api/files/:id/content', async (req, reply) => {
    const rec = await loadOr404(req.params.id);
    const range = parseRange(req.headers.range, rec.size);

    reply
      .header('Content-Type', rec.mimeType)
      .header('Content-Disposition', contentDisposition(rec.name))
      .header('Accept-Ranges', 'bytes')
      .header('X-Content-Type-Options', 'nosniff');

    if (range === 'invalid') {
      reply.header('Content-Range', `bytes */${rec.size}`);
      throw new HttpError(416, 'RANGE_NOT_SATISFIABLE', 'Requested range not satisfiable');
    }
    if (range) {
      reply
        .code(206)
        .header('Content-Range', `bytes ${range.start}-${range.end}/${rec.size}`)
        .header('Content-Length', range.end - range.start + 1);
      // GridFS `end` is exclusive.
      return reply.send(bucket.openDownloadStream(rec.fileId, { start: range.start, end: range.end + 1 }));
    }
    reply.header('Content-Length', rec.size);
    return reply.send(bucket.openDownloadStream(rec.fileId));
  });

  // ------------------------------------------------------------ edit
  app.patch<{ Params: { id: string } }>('/api/files/:id', async (req) => {
    const body = PatchBody.parse(req.body);
    const set: Partial<DocumentRecord> = { updatedAt: new Date() };
    if (body.name) set.name = body.name;
    if (body.description) {
      set.description = body.description;
      set.status = 'ready'; // a user-written description is final; the worker never overwrites it
    }
    const updated = await documents.findOneAndUpdate(
      { _id: parseId(req.params.id) },
      { $set: set },
      { returnDocument: 'after' },
    );
    if (!updated) throw new HttpError(404, 'NOT_FOUND', 'File not found');
    return toDto(updated);
  });

  // ------------------------------------------------------------ delete (permanent)
  app.delete<{ Params: { id: string } }>('/api/files/:id', async (req, reply) => {
    const rec = await documents.findOne({ _id: parseId(req.params.id) });
    if (rec) {
      try {
        await bucket.delete(rec.fileId); // bytes first, then the record
      } catch (err) {
        if (!String((err as Error).message).includes('FileNotFound')) throw err;
      }
      await documents.deleteOne({ _id: rec._id });
    }
    return reply.code(204).send();
  });

  // ------------------------------------------------------------ reprocess
  app.post<{ Params: { id: string } }>('/api/files/:id/reprocess', async (req, reply) => {
    const rec = await loadOr404(req.params.id);
    if (rec.status !== 'failed') {
      throw new HttpError(409, 'INVALID_STATE', `Only failed files can be reprocessed (status is '${rec.status}')`);
    }
    const updated = await documents.findOneAndUpdate(
      { _id: rec._id, status: 'failed' },
      { $set: { status: 'uploaded', updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new HttpError(409, 'INVALID_STATE', 'File is no longer in a failed state');
    const confirmed = await publisher.publish(makeJob(rec._id.toString(), RK_REPROCESS));
    if (!confirmed) {
      const pending = await documents.findOneAndUpdate(
        { _id: rec._id, status: 'uploaded' },
        { $set: { status: 'queue_pending', updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
      return reply.code(202).send(toDto(pending ?? updated));
    }
    return reply.code(202).send(toDto(updated));
  });
}
