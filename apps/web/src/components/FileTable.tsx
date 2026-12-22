import type { FileDto } from '@filedrop/shared';
import { formatBytes, formatDate, iconFor } from '../format';
import { StatusBadge } from './StatusBadge';

interface Props {
  files: FileDto[];
  selected: Set<string>;
  activeId?: string;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (id: string) => void;
}

export function FileTable({ files, selected, activeId, onToggle, onToggleAll, onOpen }: Props) {
  const allChecked = files.length > 0 && files.every((f) => selected.has(f.id));
  return (
    <table className="files">
      <thead>
        <tr>
          <th style={{ width: 32 }}>
            <input
              type="checkbox"
              aria-label="Select all"
              checked={allChecked}
              onChange={(e) => onToggleAll(e.target.checked)}
            />
          </th>
          <th>Name</th>
          <th>Description</th>
          <th>Size</th>
          <th>Uploaded</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {files.map((f) => (
          <tr key={f.id} className={f.id === activeId ? 'active' : ''} onClick={() => onOpen(f.id)}>
            <td onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={`Select ${f.name}`}
                checked={selected.has(f.id)}
                onChange={() => onToggle(f.id)}
              />
            </td>
            <td className="name">
              <span className="icon">{iconFor(f.mimeType)}</span> {f.name}
            </td>
            <td className="desc">{f.description ?? <span className="muted">…</span>}</td>
            <td>{formatBytes(f.size)}</td>
            <td>{formatDate(f.createdAt)}</td>
            <td>
              <StatusBadge status={f.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
