import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { FileEvent } from '@filedrop/shared';
import { listFiles, type ListParams } from '../api/client';

/**
 * File list with cursor pagination. A Server-Sent Events stream keeps it fresh:
 * when it is connected there is no polling; if it drops, the list polls every 10 s.
 */
export function useFiles(params: ListParams) {
  const qc = useQueryClient();
  const [live, setLive] = useState(false);
  const timer = useRef<number>(undefined);

  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false); // EventSource retries by itself
    es.onmessage = (m) => {
      const event = JSON.parse(m.data) as FileEvent;
      if (event.type === 'upsert' || event.type === 'delete') {
        // Debounce: a 50-file batch produces many events in a short time.
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => qc.invalidateQueries({ queryKey: ['files'] }), 200);
      }
    };
    return () => {
      window.clearTimeout(timer.current);
      es.close();
    };
  }, [qc]);

  return useInfiniteQuery({
    queryKey: ['files', params],
    queryFn: ({ pageParam }) => listFiles(params, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: live ? false : 10_000,
  });
}
