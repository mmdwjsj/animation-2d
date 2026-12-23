import { useRef, type ReactNode } from 'react';
import MediaSlot from '../../components/MediaSlot';
import { imageFileFilter } from '../../lib/files';

interface UploadSlotProps {
  title: string;
  src?: string | null;
  hint?: string;
  badge?: ReactNode;
  actionLabel?: string;
  onPick: (file: File) => void | Promise<void>;
  onClear?: () => void;
  busy?: boolean;
  size?: 'sm' | 'md' | 'lg';
  objectFit?: 'contain' | 'cover';
  testId?: string;
  clearLabel?: string;
}

/** MediaSlot + 隐藏 file input：点击主按钮选择图片并回调 File。 */
export default function UploadSlot({
  title,
  src,
  hint,
  badge,
  actionLabel,
  onPick,
  onClear,
  busy = false,
  size = 'md',
  objectFit = 'contain',
  testId,
  clearLabel = '移除',
}: UploadSlotProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <MediaSlot
        title={title}
        src={src ?? null}
        hint={hint}
        badge={badge}
        actionLabel={busy ? '处理中…' : (actionLabel ?? (src ? '替换' : '上传'))}
        onAction={() => inputRef.current?.click()}
        disabled={busy}
        size={size}
        objectFit={objectFit}
        testId={testId}
        extra={
          onClear && src ? (
            <button
              type="button"
              disabled={busy}
              onClick={onClear}
              className="h-7 shrink-0 whitespace-nowrap rounded border border-line px-1.5 text-[11px] text-muted hover:border-danger hover:text-danger disabled:cursor-not-allowed disabled:opacity-45"
            >
              {clearLabel}
            </button>
          ) : undefined
        }
      />
      <input
        ref={inputRef}
        type="file"
        accept={imageFileFilter()}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void onPick(file);
        }}
      />
    </>
  );
}
