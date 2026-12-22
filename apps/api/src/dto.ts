import type { FileDto } from '@filedrop/shared';
import type { DocumentRecord } from './db.js';

export function toDto(r: DocumentRecord): FileDto {
  return {
    id: r._id.toString(),
    name: r.name,
    mimeType: r.mimeType,
    size: r.size,
    sha256: r.sha256,
    status: r.status,
    description: r.description,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
