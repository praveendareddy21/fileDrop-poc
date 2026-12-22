import { describe as suite, expect, it } from 'vitest';
import { describe, formatBytes, kindOf } from './describe.js';

suite('formatBytes', () => {
  it('formats bytes', () => expect(formatBytes(512)).toBe('512 B'));
  it('formats KB without decimals', () => expect(formatBytes(380 * 1024)).toBe('380 KB'));
  it('formats MB with one decimal', () => expect(formatBytes(2_483_211)).toBe('2.4 MB'));
  it('formats GB', () => expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB'));
});

suite('kindOf', () => {
  it('maps known types', () => expect(kindOf('application/pdf')).toBe('PDF document'));
  it('falls back for other images', () => expect(kindOf('image/tiff')).toBe('Image'));
  it('falls back to File', () => expect(kindOf('application/x-foo')).toBe('File'));
});

suite('describe', () => {
  it('builds the one-line description', () => {
    const text = describe({
      mimeType: 'application/pdf',
      size: 2_483_211,
      createdAt: new Date(2026, 11, 22, 15, 12), // local time, so the test is time-zone independent
    });
    expect(text).toBe('PDF document, 2.4 MB, uploaded 22 Dec 2026 15:12');
  });
});
