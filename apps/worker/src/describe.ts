const KIND: Record<string, string> = {
  'application/pdf': 'PDF document',
  'image/jpeg': 'JPEG image',
  'image/png': 'PNG image',
  'image/gif': 'GIF image',
  'image/webp': 'WebP image',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel spreadsheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint presentation',
  'application/zip': 'ZIP archive',
  'text/plain': 'Text file',
  'text/csv': 'CSV file',
  'text/markdown': 'Markdown file',
};

export function kindOf(mimeType: string): string {
  return KIND[mimeType] ?? (mimeType.startsWith('image/') ? 'Image' : 'File');
}

/** 380 KB, 2.4 MB: one decimal from MB upwards, whole numbers below. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return i === 0 ? `${Math.round(value)} KB` : `${value.toFixed(1)} ${units[i]}`;
}

/** `22 Dec 2026 15:12` in the container's time zone (set with TZ). */
export function formatDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('day')} ${p('month')} ${p('year')} ${p('hour')}:${p('minute')}`;
}

export interface Describable {
  mimeType: string;
  size: number;
  createdAt: Date;
}

export function describe(doc: Describable): string {
  return `${kindOf(doc.mimeType)}, ${formatBytes(doc.size)}, uploaded ${formatDate(doc.createdAt)}`;
}
