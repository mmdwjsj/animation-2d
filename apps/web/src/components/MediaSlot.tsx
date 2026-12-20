import type { ReactNode } from 'react';

interface MediaSlotProps {
  /** 槽位名，例如「完整图片」「闭嘴」。 */
  title: string;
  /** 缩略图地址；为空时显示空态。 */
  src?: string | null;
  /** 标题下方的一行说明。 */
  hint?: string;
  /** 缩略区右上角的角标（已配置 / 缺失等）。 */
  badge?: ReactNode;
  /** 点击缩略区＝选中该项，不再承载编辑动作。 */
  selected?: boolean;
  onClick?: () => void;
  /** 该槽位唯一的主操作（上传 / 替换）。 */
  actionLabel?: string;
  onAction?: () => void;
  disabled?: boolean;
  testId?: string;
  /** 主操作按钮的 testId；不传时用 `${testId}-action`。 */
  actionTestId?: string;
  /** 缩略区高度档位。 */
  size?: 'sm' | 'md' | 'lg';
  /** 主操作右侧的附加区域，通常放 ActionMenu。 */
  extra?: ReactNode;
  objectFit?: 'contain' | 'cover';
}

const HEIGHTS: Record<NonNullable<MediaSlotProps['size']>, string> = {
  sm: 'h-[72px]',
  md: 'h-[104px]',
  lg: 'h-[150px]',
};

const FITS: Record<NonNullable<MediaSlotProps['objectFit']>, string> = {
  contain: 'object-contain',
  cover: 'object-cover',
};

/**
 * 编辑器通用图片槽：图片 + 唯一主操作 + 更多操作。
 * 一个槽位只表达一件事，避免同一张图旁边出现两组功能重复的按钮。
 */
export default function MediaSlot({
  title,
  src,
  hint,
  badge,
  selected = false,
  onClick,
  actionLabel,
  onAction,
  disabled = false,
  testId,
  actionTestId,
  size = 'md',
  extra,
  objectFit = 'contain',
}: MediaSlotProps) {
  return (
    <div
      data-testid={testId}
      className={`rounded border bg-panel px-2.5 py-2 ${selected ? 'border-accent' : 'border-line'}`}
    >
      <div className="mb-1.5 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-ink" title={title}>{title}</span>
        {badge}
      </div>
      <button
        type="button"
        disabled={!onClick}
        onClick={onClick}
        data-testid={testId ? `${testId}-preview` : undefined}
        className={`flex w-full items-center justify-center overflow-hidden rounded border border-line bg-page ${HEIGHTS[size]} ${
          onClick ? 'cursor-pointer hover:border-accent' : 'cursor-default'
        }`}
      >
        {src ? (
          <img src={src} alt={title} draggable={false} className={`h-full w-full ${FITS[objectFit]}`} />
        ) : (
          <span className="px-2 text-center text-[11px] leading-4 text-muted">暂未配置图片</span>
        )}
      </button>
      {hint && <p className="mt-1.5 truncate text-[11px] text-muted" title={hint}>{hint}</p>}
      {(actionLabel || extra) && (
        <div className="mt-2 flex flex-nowrap items-center gap-1.5">
          {actionLabel && onAction && (
            <button
              type="button"
              disabled={disabled}
              data-testid={actionTestId ?? (testId ? `${testId}-action` : undefined)}
              onClick={onAction}
              className="h-7 min-w-0 flex-1 whitespace-nowrap rounded border border-line bg-subtle px-1.5 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              {actionLabel}
            </button>
          )}
          {extra}
        </div>
      )}
    </div>
  );
}
