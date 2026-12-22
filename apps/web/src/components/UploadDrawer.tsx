import { useDropzone } from 'react-dropzone';
import { MAX_DESCRIPTION_LENGTH } from '@filedrop/shared';
import { formatBytes } from '../format';
import type { UploadItem, UploadState } from '../hooks/useUploads';

interface Props {
  items: UploadItem[];
  onStage: (files: File[]) => void;
  onDescription: (key: string, value: string) => void;
  onStart: () => void;
  onCancel: (key: string) => void;
  onClearFinished: () => void;
  onOpenFile: (id: string) => void;
  onClose: () => void;
}

const LABEL: Record<UploadState, string> = {
  staged: 'Ready to upload',
  queued: 'Waiting…',
  uploading: 'Uploading',
  done: 'Uploaded',
  error: 'Failed',
  duplicate: 'Already exists',
};

export function UploadDrawer({ items, onStage, onDescription, onStart, onCancel, onClearFinished, onOpenFile, onClose }: Props) {
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop: onStage, noClick: false });
  const staged = items.filter((i) => i.state === 'staged').length;
  const finished = items.some((i) => ['done', 'error', 'duplicate'].includes(i.state));

  return (
    <aside className="detail drawer">
      <header>
        <h2>Upload files</h2>
        <button className="link" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>

      <div {...getRootProps({ className: `dropzone ${isDragActive ? 'drag' : ''}` })}>
        <input {...getInputProps()} />
        <p>Drop files here, or click to choose</p>
        <small>Up to 100 MB each · PDF, images, Office, ZIP, text</small>
      </div>

      <ul className="uploads">
        {items.map((i) => (
          <li key={i.key} className={`up-${i.state}`}>
            <div className="row">
              <strong title={i.file.name}>{i.file.name}</strong>
              <span className="muted">{formatBytes(i.file.size)}</span>
              {(i.state === 'staged' || i.state === 'queued' || i.state === 'uploading') && (
                <button className="link" onClick={() => onCancel(i.key)} aria-label={`Remove ${i.file.name}`}>
                  ✕
                </button>
              )}
            </div>
            {i.state === 'staged' && (
              <input
                placeholder="Description (optional, generated if empty)"
                value={i.description}
                maxLength={MAX_DESCRIPTION_LENGTH}
                onChange={(e) => onDescription(i.key, e.target.value)}
              />
            )}
            {i.state === 'uploading' && <progress value={i.progress} max={1} />}
            <div className="status">
              {LABEL[i.state]}
              {i.message && <span className="error"> · {i.message}</span>}
              {i.existingId && (
                <button className="link" onClick={() => onOpenFile(i.existingId!)}>
                  {' '}
                  Open existing
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <div className="actions">
        <button className="primary" disabled={staged === 0} onClick={onStart}>
          Upload {staged > 0 ? `${staged} file${staged > 1 ? 's' : ''}` : ''}
        </button>
        {finished && <button onClick={onClearFinished}>Clear finished</button>}
      </div>
    </aside>
  );
}
