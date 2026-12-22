import type { DocumentStatus } from '@filedrop/shared';

const LABEL: Record<DocumentStatus, string> = {
  uploaded: 'Processing',
  queue_pending: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  return <span className={`badge badge-${LABEL[status].toLowerCase()}`}>{LABEL[status]}</span>;
}
