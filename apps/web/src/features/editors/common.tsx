import type { ReactNode } from 'react';
import { ACTION_SEMANTICS, type SemanticAction } from '@animation/shared';
import { CheckboxField } from '../../components/fields';

/** 生成不与现有 ID 冲突的稳定 ID（`prefix-1`、`prefix-2`…）。 */
export function nextStableId(prefix: string, existing: ReadonlyArray<string>): string {
  const used = new Set(existing);
  for (let i = 1; i < 100000; i += 1) {
    const candidate = `${prefix}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now()}`;
}

interface SemanticsPickerProps {
  value: SemanticAction[];
  onChange: (next: SemanticAction[]) => void;
  label?: string;
}

/** 语义动作多选：姿态 / 序列 / 骨骼动作 / 交互适配共用。 */
export function SemanticsPicker({ value, onChange, label = '语义动作（供剧本动作匹配）' }: SemanticsPickerProps) {
  const toggle = (id: SemanticAction, checked: boolean): void => {
    const set = new Set<SemanticAction>(value);
    if (checked) set.add(id);
    else set.delete(id);
    onChange(ACTION_SEMANTICS.map((item) => item.id).filter((id) => set.has(id)));
  };
  return (
    <div>
      <span className="field-label">{label}</span>
      <div className="grid grid-cols-2 gap-1.5 xl:grid-cols-4">
        {ACTION_SEMANTICS.map((item) => (
          <CheckboxField
            key={item.id}
            label={item.label}
            checked={value.includes(item.id)}
            onChange={(checked) => toggle(item.id, checked)}
          />
        ))}
      </div>
    </div>
  );
}

interface MasterListItem {
  id: string;
  label: string;
  sublabel?: string;
  badge?: ReactNode;
}

interface MasterListProps {
  title: string;
  right?: ReactNode;
  items: MasterListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  emptyText: string;
}

/** 编辑器左侧主列表（姿态 / 序列 / 骨骼 / 图层 / 动作等）。 */
export function MasterList({ title, right, items, selectedId, onSelect, emptyText }: MasterListProps) {
  return (
    <div className="border-b border-line py-3 last:border-b-0">
      <div className="mb-2 flex items-center gap-2 px-3">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted">{title}</span>
        {right}
      </div>
      {items.length === 0 && <p className="px-3 pb-1 text-[11px] leading-4 text-muted">{emptyText}</p>}
      <ul className="space-y-0.5 px-2">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item.id)}
              className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${
                item.id === selectedId ? 'border border-accent bg-subtle text-ink' : 'border border-transparent text-ink/85 hover:bg-subtle/70'
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label}</span>
                {item.sublabel && <span className="mt-0.5 block truncate text-[10px] text-muted">{item.sublabel}</span>}
              </span>
              {item.badge}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DisabledBadge({ disabled }: { disabled: boolean }) {
  if (!disabled) return null;
  return <span className="shrink-0 rounded border border-line px-1 text-[10px] text-muted">停用</span>;
}

export function UncalibratedBadge({ label }: { label: string }) {
  if (label === '已校准') return null;
  return <span className="shrink-0 rounded border border-warning/50 px-1 text-[10px] text-warning">{label}</span>;
}
