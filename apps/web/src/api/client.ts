import axios, { AxiosError } from 'axios';
import type {
  ApiErrorBody,
  DocumentStatus,
  FileDto,
  ListResponse,
  UploadResponse,
} from '@filedrop/shared';

// One origin: Nginx (Docker) or the Vite dev proxy forwards /api and adds the API key.
const http = axios.create({ baseURL: '/api' });

export interface ListParams {
  q?: string;
  status?: DocumentStatus;
  sort: 'createdAt' | 'size';
  order: 'asc' | 'desc';
}

export async function listFiles(params: ListParams, cursor?: string): Promise<ListResponse> {
  const { data } = await http.get<ListResponse>('/files', {
    params: { ...params, q: params.q || undefined, status: params.status || undefined, cursor, limit: 50 },
  });
  return data;
}

export async function patchFile(id: string, body: { name?: string; description?: string }): Promise<FileDto> {
  const { data } = await http.patch<FileDto>(`/files/${id}`, body);
  return data;
}

export async function deleteFile(id: string): Promise<void> {
  await http.delete(`/files/${id}`);
}

export async function reprocessFile(id: string): Promise<FileDto> {
  const { data } = await http.post<FileDto>(`/files/${id}/reprocess`);
  return data;
}

export const downloadUrl = (id: string) => `/api/files/${id}/content`;

export interface UploadOutcome {
  ok: boolean;
  file?: FileDto;
  error?: ApiErrorBody['error'];
}

/** Upload one file. The description field must come before the file part. */
export async function uploadFile(
  file: File,
  description: string,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<UploadOutcome> {
  const form = new FormData();
  if (description.trim()) form.append('description', description.trim());
  form.append('file', file, file.name);
  try {
    const { data } = await http.post<UploadResponse>('/files', form, {
      signal,
      onUploadProgress: (e) => onProgress(e.total ? e.loaded / e.total : 0),
    });
    const r = data.results[0];
    return r?.ok ? { ok: true, file: r.file } : { ok: false, error: r?.error };
  } catch (err) {
    if (axios.isCancel(err)) throw err;
    const body = (err as AxiosError<{ error?: ApiErrorBody['error'] }>).response?.data;
    return {
      ok: false,
      error: body?.error ?? { code: 'INTERNAL_ERROR', message: 'Upload failed. Check your connection and retry.' },
    };
  }
}

export function errorMessage(err: unknown): string {
  const body = (err as AxiosError<{ error?: { message?: string } }>)?.response?.data;
  return body?.error?.message ?? (err instanceof Error ? err.message : 'Something went wrong');
}
