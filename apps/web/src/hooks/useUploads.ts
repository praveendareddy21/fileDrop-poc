import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ALLOWED_MIME_TYPES, MAX_DESCRIPTION_LENGTH, MAX_UPLOAD_BYTES_DEFAULT } from '@filedrop/shared';
import { uploadFile } from '../api/client';

export type UploadState = 'staged' | 'queued' | 'uploading' | 'done' | 'error' | 'duplicate';

export interface UploadItem {
  key: string;
  file: File;
  description: string;
  state: UploadState;
  progress: number;
  message?: string;
  existingId?: string;
}

const CONCURRENCY = 3;
const TEXT_EXT = /\.(txt|csv|md|markdown)$/i;

/** Client-side pre-check; the server re-checks everything (size, and type by content). */
export function precheck(file: File): string | undefined {
  if (file.size > MAX_UPLOAD_BYTES_DEFAULT) return 'Larger than 100 MB';
  if (file.size === 0) return 'File is empty';
  const known = file.type && (ALLOWED_MIME_TYPES as readonly string[]).includes(file.type);
  if (!known && !TEXT_EXT.test(file.name)) return `Type ${file.type || 'unknown'} is not allowed`;
  return undefined;
}

/** Staged files wait for the user's optional description, then upload three at a time. */
export function useUploads() {
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadItem[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const patch = useCallback((key: string, change: Partial<UploadItem>) => {
    setItems((all) => all.map((i) => (i.key === key ? { ...i, ...change } : i)));
  }, []);

  const stage = useCallback((files: File[]) => {
    setItems((all) => [
      ...all,
      ...files.map((file): UploadItem => {
        const problem = precheck(file);
        return {
          key: `${file.name}-${file.size}-${crypto.randomUUID()}`,
          file,
          description: '',
          state: problem ? 'error' : 'staged',
          progress: 0,
          message: problem,
        };
      }),
    ]);
  }, []);

  const setDescription = (key: string, description: string) =>
    patch(key, { description: description.slice(0, MAX_DESCRIPTION_LENGTH) });

  const start = useCallback(() => {
    setItems((all) => all.map((i) => (i.state === 'staged' ? { ...i, state: 'queued' } : i)));
  }, []);

  const cancel = useCallback((key: string) => {
    aborts.current.get(key)?.abort();
    setItems((all) => all.filter((i) => i.key !== key));
  }, []);

  const clearFinished = useCallback(() => {
    setItems((all) => all.filter((i) => i.state === 'staged' || i.state === 'queued' || i.state === 'uploading'));
  }, []);

  // Scheduler: whenever the list changes, start queued items while fewer than 3 are running.
  useEffect(() => {
    const running = items.filter((i) => i.state === 'uploading').length;
    const next = items.filter((i) => i.state === 'queued').slice(0, CONCURRENCY - running);
    for (const item of next) {
      const ctrl = new AbortController();
      aborts.current.set(item.key, ctrl);
      patch(item.key, { state: 'uploading', progress: 0 });
      uploadFile(item.file, item.description, (p) => patch(item.key, { progress: p }), ctrl.signal)
        .then((r) => {
          if (r.ok) {
            patch(item.key, { state: 'done', progress: 1 });
            qc.invalidateQueries({ queryKey: ['files'] });
          } else if (r.error?.code === 'DUPLICATE_FILE') {
            patch(item.key, { state: 'duplicate', message: r.error.message, existingId: r.error.existing?.id });
          } else {
            patch(item.key, { state: 'error', message: r.error?.message });
          }
        })
        .catch(() => undefined) // cancelled: the item was already removed
        .finally(() => aborts.current.delete(item.key));
    }
  }, [items, patch, qc]);

  return { items, stage, setDescription, start, cancel, clearFinished };
}
