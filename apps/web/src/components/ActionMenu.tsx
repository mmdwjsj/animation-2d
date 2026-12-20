import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ActionItem {
  key: string;
  label: string;
  onClick: () => void;
  /** 破坏性动作统一用危险色，但仍收在菜单里，避免误点。 */
  danger?: boolean;
  disabled?: boolean;
  /** 菜单项下方的补充说明，用于解释后果。 */
  hint?: string;
  /** 需要兼容既有自动化脚本时显式指定。 */
  testId?: string;
}

interface ActionMenuProps {
  items: readonly ActionItem[];
  label?: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
}

interface MenuPosition {
  left: number;
  top: number;
  maxHeight: number;
}

const GAP = 4;
const EDGE = 8;

/**
 * 编辑器通用「更多操作」菜单。
 *
 * 菜单通过 Portal 挂到 body 上并用 fixed 定位，不受祖先的 overflow / 滚动容器 /
 * 窄槽位 / 层叠上下文影响（缩略图槽只有 90px 宽，绝对定位会被裁成只剩一个框）。
 * 位置按触发按钮实时计算，空间不够时向上翻转并限制最大高度。
 */
export default function ActionMenu({
  items,
  label = '更多操作',
  disabled = false,
  testId,
  className = '',
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const place = (): void => {
    const anchor = triggerRef.current?.getBoundingClientRect();
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // 右对齐触发按钮，越界时贴边。
    let left = anchor.right - width;
    if (left < EDGE) left = EDGE;
    if (left + width > viewportWidth - EDGE) left = Math.max(EDGE, viewportWidth - EDGE - width);

    // 优先向下，放不下就翻到按钮上方。
    let top = anchor.bottom + GAP;
    if (top + height > viewportHeight - EDGE) {
      const above = anchor.top - GAP - height;
      top = above >= EDGE ? above : Math.max(EDGE, viewportHeight - EDGE - height);
    }

    const maxHeight = Math.max(120, viewportHeight - EDGE * 2);
    setPosition({ left, top, maxHeight });
  };

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    place();
    const onScroll = (): void => place();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        data-testid={testId ? `${testId}-toggle` : undefined}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-line px-2.5 text-xs text-muted hover:bg-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
      >
        {label}
        <span aria-hidden="true" className="text-[10px]">⌄</span>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          data-testid={testId}
          style={{
            position: 'fixed',
            left: position?.left ?? -9999,
            top: position?.top ?? -9999,
            maxHeight: position?.maxHeight ?? undefined,
            visibility: position ? 'visible' : 'hidden',
          }}
          className="z-[60] w-max min-w-[180px] max-w-[280px] overflow-y-auto rounded border border-line bg-elevated py-1 shadow-xl"
        >
          {items.length === 0 && (
            <p className="px-3 py-2 text-xs text-muted">暂无可用操作</p>
          )}
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={item.disabled}
              data-testid={item.testId ?? (testId ? `${testId}-${item.key}` : undefined)}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              className={`block w-full whitespace-nowrap px-3 py-2 text-left text-xs hover:bg-hovered disabled:cursor-not-allowed disabled:opacity-45 ${
                item.danger ? 'text-danger' : 'text-ink'
              }`}
            >
              <span>{item.label}</span>
              {item.hint && <span className="mt-0.5 block whitespace-normal text-[11px] leading-4 text-muted">{item.hint}</span>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
