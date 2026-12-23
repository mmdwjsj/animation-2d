import { formatDateTime } from '../lib/format';

interface DraftRestoreBannerProps {
  savedAt: number;
  onRestore: () => void;
  onDiscard: () => void;
  label?: string;
}

/** 本地草稿恢复条（PRD 12.4）：上次保存失败留下的浏览器本地备份。 */
export default function DraftRestoreBanner({ savedAt, onRestore, onDiscard, label }: DraftRestoreBannerProps) {
  return (
    <div className="flex items-center gap-3 border-b border-warning/40 bg-warning/10 px-5 py-2 text-xs text-warning">
      <span className="min-w-0 flex-1">
        检测到 {formatDateTime(new Date(savedAt).toISOString())} 的本地未保存草稿{label ? `（${label}）` : ''}，可恢复后继续编辑。
      </span>
      <button
        type="button"
        onClick={onRestore}
        className="h-7 shrink-0 rounded border border-warning/60 px-2.5 text-xs text-warning hover:bg-warning/20"
      >
        恢复草稿
      </button>
      <button
        type="button"
        onClick={onDiscard}
        className="h-7 shrink-0 rounded border border-line px-2.5 text-xs text-muted hover:bg-subtle hover:text-ink"
      >
        丢弃草稿
      </button>
    </div>
  );
}
