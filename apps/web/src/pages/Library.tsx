import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DOCUMENT_STATUSES, type DocumentStatus } from '@filedrop/shared';
import { deleteFile, errorMessage, type ListParams } from '../api/client';
import { FileDetail } from '../components/FileDetail';
import { FileTable } from '../components/FileTable';
import { UploadDrawer } from '../components/UploadDrawer';
import { useFiles } from '../hooks/useFiles';
import { useUploads } from '../hooks/useUploads';

export function Library() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<DocumentStatus | ''>('');
  const [sortKey, setSortKey] = useState('createdAt:desc');
  const [selected, setSelected] = useState(new Set<string>());
  const [activeId, setActiveId] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const params = useMemo<ListParams>(() => {
    const [sort, order] = sortKey.split(':') as [ListParams['sort'], ListParams['order']];
    return { q: search.trim() || undefined, status: status || undefined, sort, order };
  }, [search, status, sortKey]);

  const files = useFiles(params);
  const uploads = useUploads();
  const items = useMemo(() => files.data?.pages.flatMap((p) => p.items) ?? [], [files.data]);
  const active = items.find((f) => f.id === activeId);

  const bulkDelete = useMutation({
    mutationFn: async (ids: string[]) => {
      await Promise.all(ids.map(deleteFile));
    },
    onSuccess: () => {
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['files'] });
    },
  });

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const openUpload = () => {
    setActiveId(undefined);
    setDrawerOpen(true);
  };

  return (
    <div className="layout">
      <main>
        <header className="toolbar">
          <h1>FileDrop</h1>
          <input
            className="search"
            type="search"
            placeholder="Search name or description…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select value={status} onChange={(e) => setStatus(e.target.value as DocumentStatus | '')}>
            <option value="">All statuses</option>
            {DOCUMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select value={sortKey} onChange={(e) => setSortKey(e.target.value)}>
            <option value="createdAt:desc">Newest first</option>
            <option value="createdAt:asc">Oldest first</option>
            <option value="size:desc">Largest first</option>
            <option value="size:asc">Smallest first</option>
          </select>
          {selected.size > 0 && (
            <button
              className="danger"
              disabled={bulkDelete.isPending}
              onClick={() => {
                if (confirm(`Permanently delete ${selected.size} file(s)? This cannot be undone.`)) {
                  bulkDelete.mutate([...selected]);
                }
              }}
            >
              Delete {selected.size}
            </button>
          )}
          <button className="primary" onClick={openUpload}>
            Upload
          </button>
        </header>

        {bulkDelete.isError && <p className="error">{errorMessage(bulkDelete.error)}</p>}
        {files.isLoading && <p className="muted pad">Loading…</p>}
        {files.isError && <p className="error pad">Could not load files. Is the API running?</p>}
        {files.isSuccess && items.length === 0 && (
          <p className="muted pad">
            {search || status ? 'No files match your search.' : 'No files yet. Click Upload to add some.'}
          </p>
        )}

        {items.length > 0 && (
          <FileTable
            files={items}
            selected={selected}
            activeId={activeId}
            onToggle={toggle}
            onToggleAll={(c) => setSelected(c ? new Set(items.map((f) => f.id)) : new Set())}
            onOpen={(id) => {
              setDrawerOpen(false);
              setActiveId(id);
            }}
          />
        )}
        {files.hasNextPage && (
          <button className="more" onClick={() => files.fetchNextPage()} disabled={files.isFetchingNextPage}>
            {files.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        )}
      </main>

      {drawerOpen && (
        <UploadDrawer
          items={uploads.items}
          onStage={uploads.stage}
          onDescription={uploads.setDescription}
          onStart={uploads.start}
          onCancel={uploads.cancel}
          onClearFinished={uploads.clearFinished}
          onOpenFile={(id) => {
            setDrawerOpen(false);
            setActiveId(id);
          }}
          onClose={() => setDrawerOpen(false)}
        />
      )}
      {!drawerOpen && active && <FileDetail key={active.id} file={active} onClose={() => setActiveId(undefined)} />}
    </div>
  );
}
