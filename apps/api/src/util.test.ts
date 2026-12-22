import { describe, expect, it } from 'vitest';
import { contentDisposition, decodeCursor, encodeCursor, mimeForText, parseRange, sanitizeName } from './util.js';

describe('parseRange', () => {
  it('returns null without a header', () => expect(parseRange(undefined, 100)).toBeNull());
  it('parses start-end', () => expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 }));
  it('parses open end', () => expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 }));
  it('parses suffix', () => expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 }));
  it('clamps end to file size', () => expect(parseRange('bytes=0-500', 100)).toEqual({ start: 0, end: 99 }));
  it('rejects start beyond file', () => expect(parseRange('bytes=100-', 100)).toBe('invalid'));
  it('rejects reversed range', () => expect(parseRange('bytes=9-2', 100)).toBe('invalid'));
  it('ignores multi-range', () => expect(parseRange('bytes=0-1,5-6', 100)).toBeNull());
});

describe('cursor', () => {
  it('round-trips', () => {
    const c = { v: '2026-12-22T15:12:00.000Z', id: '665f1a2b3c4d5e6f7a8b9c0d' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
  it('rejects garbage', () => expect(() => decodeCursor('not-a-cursor')).toThrow());
});

describe('sanitizeName', () => {
  it('strips paths', () => expect(sanitizeName('C:\\temp\\..\\a/b/report.pdf')).toBe('report.pdf'));
  it('falls back for empty', () => expect(sanitizeName('  ')).toBe('unnamed'));
});

describe('contentDisposition', () => {
  it('escapes quotes and non-ascii', () => {
    const h = contentDisposition('na"me é.pdf');
    expect(h).toContain('filename="na_me _.pdf"');
    expect(h).toContain("filename*=UTF-8''na%22me%20%C3%A9.pdf");
  });
});

describe('mimeForText', () => {
  it('accepts text by extension', () => expect(mimeForText('a.csv', Buffer.from('a,b'))).toBe('text/csv'));
  it('rejects binary content', () => expect(mimeForText('a.txt', Buffer.from([1, 0, 2]))).toBeNull());
  it('rejects unknown extension', () => expect(mimeForText('a.exe', Buffer.from('x'))).toBeNull());
});
