import { useEffect, useRef, useState } from 'react';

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

/**
 * 编辑器通用「更多操作」菜单。
 * 低频、破坏性或需要解释的操作统一收进这里，避免卡片上堆一排按钮。
 */
export default function ActionMenu({
  items,
  label = '更多操作',
  disabled = false,
  testId,
  className = '',
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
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
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        data-testid={testId ? `${testId}-toggle` : undefined}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-8 items-center gap-1 rounded border border-line px-2.5 text-xs text-muted hover:bg-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
      >
        {label}
        <span aria-hidden="true" className="text-[10px]">⌄</span>
      </button>
      {open && (
        <div
          data-testid={testId}
          className="absolute right-0 top-full z-30 mt-1 w-56 overflow-hidden rounded border border-line bg-elevated py-1 shadow-xl"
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
              className={`block w-full px-3 py-2 text-left text-xs hover:bg-hovered disabled:cursor-not-allowed disabled:opacity-45 ${
                item.danger ? 'text-danger' : 'text-ink'
              }`}
            >
              <span>{item.label}</span>
              {item.hint && <span className="mt-0.5 block text-[11px] leading-4 text-muted">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
