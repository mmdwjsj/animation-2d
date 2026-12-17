import {
  POSE_SELECTOR_STATUS_LABELS,
  type PoseSelectorOption,
  type PoseSelectorState,
} from '@animation/shared';
import { characterAssetUrl } from '../../lib/api';

/**
 * V1.2.1 阶段六：工作台姿态选择器（PRD 6.5.8 / 专项验收 9）。
 * 只展示人物描述符里真实定义的姿态；停用与素材缺失的姿态明确禁用并给出原因，
 * 绝不静默回退到站立。选中项以稳定 poseId 为准，不依赖显示名称。
 */

export function poseNameOf(state: PoseSelectorState | null, poseId: string): string {
  return state?.options.find((option) => option.poseId === poseId)?.name ?? poseId;
}

interface PoseSelectorProps {
  state: PoseSelectorState | null;
  currentPoseId: string | null;
  onSelect: (poseId: string, option: PoseSelectorOption) => void;
  disabled?: boolean;
}

export default function PoseSelector({
  state,
  currentPoseId,
  onSelect,
  disabled = false,
}: PoseSelectorProps) {
  if (!state) {
    return (
      <p className="text-[11px] leading-5 text-muted" data-testid="pose-selector-empty">
        该人物暂无素材库姿态配置，沿用站立 / 坐着兼容视图。
      </p>
    );
  }
  return (
    <div className="space-y-1.5" data-testid="pose-selector">
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>姿态（稳定 ID 引用）</span>
        <span data-testid="pose-selector-count">
          可用 {state.availableCount} / {state.totalCount} · 固定 v{state.assetVersion}
        </span>
      </div>
      {state.options.map((option) => {
        const unavailable = option.status !== 'available';
        const active = currentPoseId === option.poseId;
        return (
          <button
            key={option.poseId}
            type="button"
            data-testid={`pose-option-${option.poseId}`}
            data-pose-id={option.poseId}
            data-status={option.status}
            data-test-status={option.status}
            disabled={disabled || (unavailable && !active)}
            title={option.reason ?? `${option.name}（${option.poseId}）`}
            aria-pressed={active}
            className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left text-xs ${
              active ? 'border-accent bg-elevated' : 'border-line bg-page'
            } ${unavailable ? 'opacity-60' : 'hover:border-accent'}`}
            onClick={() => onSelect(option.poseId, option)}
          >
            <span className="flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded border border-line bg-subtle">
              {option.thumbnail ? (
                <img
                  src={characterAssetUrl(state.assetId, option.thumbnail)}
                  alt={option.name}
                  className="max-h-full max-w-full object-contain"
                  draggable={false}
                />
              ) : (
                <span className="text-[9px] text-muted">无图</span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ink" data-testid={`pose-option-name-${option.poseId}`}>
                {option.name}
              </span>
              <span className="block truncate text-[10px] text-muted">
                {option.categoryName} · {option.poseId}
                {option.isDefault ? ' · 默认' : ''}
              </span>
              {option.reason && (
                <span
                  className="block truncate text-[10px] text-warning"
                  data-testid={`pose-option-reason-${option.poseId}`}
                >
                  {option.reason}
                </span>
              )}
            </span>
            <span
              className={`shrink-0 rounded px-1 py-0.5 text-[10px] ${
                option.status === 'available' ? 'text-success' : 'text-warning'
              }`}
              data-testid={`pose-option-status-${option.poseId}`}
            >
              {POSE_SELECTOR_STATUS_LABELS[option.status]}
            </span>
          </button>
        );
      })}
      <p className="text-[10px] leading-4 text-muted">
        事件与实例保存 poseId；更改姿态显示名称不会破坏既有引用。
      </p>
    </div>
  );
}

/** 紧凑下拉：用于实例编辑弹窗与时间轴对白编辑条。 */
export function PoseSelect({
  state,
  currentPoseId,
  onSelect,
  disabled = false,
  testId = 'pose-select',
}: PoseSelectorProps & { testId?: string }) {
  if (!state) return null;
  return (
    <select
      data-testid={testId}
      aria-label="姿态"
      className="field-input h-8 py-0 text-xs"
      value={currentPoseId ?? ''}
      disabled={disabled}
      onChange={(event) => {
        const poseId = event.target.value;
        const option = state.options.find((item) => item.poseId === poseId);
        if (option && option.status === 'available') onSelect(poseId, option);
      }}
    >
      {state.options.map((option) => (
        <option
          key={option.poseId}
          value={option.poseId}
          disabled={option.status !== 'available'}
          data-status={option.status}
        >
          {option.name}（{POSE_SELECTOR_STATUS_LABELS[option.status]}）
          {option.reason ? ` · ${option.reason}` : ''}
        </option>
      ))}
    </select>
  );
}
