import type { SaveStatus } from '../lib/useAutosave';

const LABELS: Record<SaveStatus, string> = {
  saved: '已保存',
  dirty: '有未保存修改',
  saving: '保存中…',
  error: '保存失败',
};

const TONES: Record<SaveStatus, string> = {
  saved: 'border-success/50 text-success',
  dirty: 'border-warning/50 text-warning',
  saving: 'border-accent/50 text-accent',
  error: 'border-danger/50 text-danger',
};

interface StatusBadgeProps {
  status: SaveStatus;
  /** 覆盖默认文案，例如「本地有未保存修改」。 */
  label?: string;
  title?: string;
  testId?: string;
}

/** 统一的保存状态徽标：已保存 / 未保存 / 保存中 / 保存失败。 */
export default function StatusBadge({ status, label, title, testId }: StatusBadgeProps) {
  return (
    <span
      data-testid={testId}
      title={title}
      className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2 text-[11px] leading-none ${TONES[status]}`}
    >
      {label ?? LABELS[status]}
    </span>
  );
}
