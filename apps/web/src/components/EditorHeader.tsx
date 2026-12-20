import type { ReactNode } from 'react';
import Button from './Button';
import HelpLink from './HelpLink';

interface EditorHeaderProps {
  backLabel: string;
  onBack: () => void;
  title: string;
  /** 标题后面的一串轻量元信息，例如 ID、版本、素材状态。 */
  meta?: ReactNode;
  saveLabel: string;
  saveTone?: 'normal' | 'success' | 'warning' | 'danger';
  helpSection?: string;
  helpLabel?: string;
  /** 右侧的额外动作，例如「导出素材包」。 */
  actions?: ReactNode;
  onSave?: () => void;
  busy?: boolean;
}

const SAVE_TONES: Record<NonNullable<EditorHeaderProps['saveTone']>, string> = {
  normal: 'text-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

/** 人物 / 场景 / 道具三个编辑器共用的顶栏，返回、状态与保存位置一致。 */
export default function EditorHeader({
  backLabel,
  onBack,
  title,
  meta,
  saveLabel,
  saveTone = 'normal',
  helpSection,
  helpLabel,
  actions,
  onSave,
  busy = false,
}: EditorHeaderProps) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-5">
      <div className="flex min-w-0 items-center gap-4">
        <Button variant="ghost" onClick={onBack}>← {backLabel}</Button>
        <span className="truncate text-sm font-semibold text-ink">{title}</span>
        {meta && <div className="flex shrink-0 items-center gap-3 text-xs text-muted">{meta}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span className={`text-xs ${SAVE_TONES[saveTone]}`}>{saveLabel}</span>
        {helpSection && <HelpLink section={helpSection} label={helpLabel} />}
        {actions}
        {onSave && (
          <Button disabled={busy} onClick={onSave}>立即保存</Button>
        )}
      </div>
    </header>
  );
}
