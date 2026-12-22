import { ObjectId } from 'mongodb';
import { HttpError } from './errors.js';

/** Strip any path, control characters and over-long names from a client-supplied filename. */
export function sanitizeName(raw: string | undefined): string {
  const base = (raw ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean || 'unnamed').slice(0, 255);
}

export function parseId(raw: string): ObjectId {
  if (!/^[0-9a-f]{24}$/i.test(raw)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid file id');
  }
  return new ObjectId(raw);
}

// ---- cursor pagination -------------------------------------------------

export interface Cursor {
  /** Sort value: ISO date string for createdAt, number for size. */
  v: string | number;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if ((typeof c.v !== 'string' && typeof c.v !== 'number') || !/^[0-9a-f]{24}$/i.test(c.id)) {
      throw new Error('bad shape');
    }
    return c;
  } catch {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid cursor');
  }
}

// ---- HTTP Range --------------------------------------------------------

export type ParsedRange = { start: number; end: number } | 'invalid' | null;

/**
 * Parse a single-range `Range: bytes=...` header against a file of `total` bytes.
 * Returns null when the header is absent or ignorable (full response),
 * 'invalid' when it cannot be satisfied (416), or an inclusive byte range.
 */
export function parseRange(header: string | undefined, total: number): ParsedRange {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // unsupported unit or multi-range: serve the whole file
  const [, a, b] = m;
  if (a === '' && b === '') return 'invalid';
  if (total === 0) return 'invalid';
  if (a === '') {
    const suffix = Number(b);
    if (suffix === 0) return 'invalid';
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(a);
  const end = b === '' ? total - 1 : Math.min(Number(b), total - 1);
  if (start >= total || end < start) return 'invalid';
  return { start, end };
}

export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// ---- type detection ----------------------------------------------------

/** Plain-text formats have no magic bytes; trust the extension if the content has no NUL bytes. */
export function mimeForText(name: string, head: Buffer): string | null {
  if (head.includes(0)) return null;
  const ext = name.toLowerCase().split('.').pop();
  switch (ext) {
    case 'txt':
      return 'text/plain';
    case 'csv':
      return 'text/csv';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    default:
      return null;
  }
}

export function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}
