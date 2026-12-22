import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FileDto } from '@filedrop/shared';
import { MAX_DESCRIPTION_LENGTH } from '@filedrop/shared';
import { deleteFile, downloadUrl, errorMessage, patchFile, reprocessFile } from '../api/client';
import { formatBytes, formatDate } from '../format';
import { StatusBadge } from './StatusBadge';

export function FileDetail({ file, onClose }: { file: FileDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(file.name);
  const [description, setDescription] = useState(file.description ?? '');
  const [error, setError] = useState<string>();

  // Pick up changes pushed by the server (for example the generated description arriving).
  useEffect(() => setName(file.name), [file.name]);
  useEffect(() => setDescription(file.description ?? ''), [file.description]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['files'] });
  const onError = (e: unknown) => setError(errorMessage(e));

  const save = useMutation({
    mutationFn: () => patchFile(file.id, { name, description: description.trim() || undefined }),
    onSuccess: () => {
      setError(undefined);
      refresh();
    },
    onError,
  });
  const retry = useMutation({ mutationFn: () => reprocessFile(file.id), onSuccess: refresh, onError });
  const remove = useMutation({
    mutationFn: () => deleteFile(file.id),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError,
  });

  const dirty = name !== file.name || description !== (file.description ?? '');

  return (
    <aside className="detail">
      <header>
        <h2>File details</h2>
        <button className="link" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>

      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={255} />
      </label>
      <label>
        Description
        <textarea
          rows={4}
          value={description}
          maxLength={MAX_DESCRIPTION_LENGTH}
          placeholder={file.status === 'ready' ? '' : 'Generated shortly…'}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      <dl>
        <dt>Status</dt>
        <dd>
          <StatusBadge status={file.status} />
        </dd>
        <dt>Type</dt>
        <dd>{file.mimeType}</dd>
        <dt>Size</dt>
        <dd>{formatBytes(file.size)}</dd>
        <dt>Uploaded</dt>
        <dd>{formatDate(file.createdAt)}</dd>
        <dt>SHA-256</dt>
        <dd className="hash">{file.sha256}</dd>
      </dl>

      {error && <p className="error">{error}</p>}

      <div className="actions">
        <button className="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          Save
        </button>
        <a className="button" href={downloadUrl(file.id)}>
          Download
        </a>
        {file.status === 'failed' && (
          <button onClick={() => retry.mutate()} disabled={retry.isPending}>
            Retry
          </button>
        )}
        <button
          className="danger"
          disabled={remove.isPending}
          onClick={() => {
            if (confirm(`Permanently delete "${file.name}"? This cannot be undone.`)) remove.mutate();
          }}
        >
          Delete
        </button>
      </div>
    </aside>
  );
}
