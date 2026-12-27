import {
  MOTION_EASINGS,
  MOTION_EASING_LABELS,
  TRANSFORM_PROPERTIES,
  TRANSFORM_PROPERTY_LABELS,
  type MotionEasing,
  type TransformKeyframe,
  type TransformProperty,
} from '@animation/shared';
import { NumberField, SelectField } from '../../components/fields';
import { TRANSFORM_PRESETS, transformPresetKeyframes } from './transformPresets';

const PROPERTY_OPTIONS = TRANSFORM_PROPERTIES.map((value) => ({
  value,
  label: TRANSFORM_PROPERTY_LABELS[value],
}));
const EASING_OPTIONS = MOTION_EASINGS.map((value) => ({
  value,
  label: MOTION_EASING_LABELS[value],
}));

export interface TransformKeyframeEditorProps {
  keyframes: readonly TransformKeyframe[];
  defaults: Readonly<Record<TransformProperty, number>>;
  /** 新关键帧的默认帧建议值（通常为 Clip 时长 − 1）。 */
  maxFrameHint?: number;
  onChange: (keyframes: TransformKeyframe[]) => void;
}

/**
 * 实例级变换关键帧编辑器：按帧号编辑 x / y / scale / rotation / depth 的绝对目标值。
 * 帧号相对 Clip 起点；属性值为绝对目标值，未出现关键帧的属性沿用实例基础值。
 */
export default function TransformKeyframeEditor({
  keyframes,
  defaults,
  maxFrameHint,
  onChange,
}: TransformKeyframeEditorProps) {
  const patch = (index: number, updater: (item: TransformKeyframe) => TransformKeyframe): void => {
    onChange(keyframes.map((item, itemIndex) => (itemIndex === index ? updater(item) : item)));
  };
  const remove = (index: number): void => {
    onChange(keyframes.filter((_, itemIndex) => itemIndex !== index));
  };
  const add = (): void => {
    const frame = Math.min(100000, Math.max(0, Math.round(maxFrameHint ?? 0)));
    onChange([...keyframes, { frame, property: 'depth', value: defaults.depth, easing: 'linear' }]);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="field-label">变换关键帧（{keyframes.length}）</span>
        <button
          type="button"
          className="h-6 shrink-0 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
          onClick={add}
        >
          + 添加关键帧
        </button>
      </div>
      <p className="text-[11px] leading-4 text-muted">
        帧号相对 Clip 起点；属性值为绝对目标值，未设关键帧的属性沿用实例基础值。深度为正表示靠近镜头（变大、靠下、靠前），Clip 结束后恢复实例基础值。
      </p>
      <div className="space-y-1">
        <span className="field-label">快速预设（覆盖当前关键帧）</span>
        <div className="flex flex-wrap gap-1.5">
          {TRANSFORM_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.hint}
              className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
              onClick={() => onChange(transformPresetKeyframes(preset.id, maxFrameHint ?? 0, defaults))}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>
      {keyframes.length === 0 && <p className="text-[11px] text-muted">还没有关键帧，该 Clip 不会改变目标变换。</p>}
      {keyframes.map((keyframe, index) => {
        const isScale = keyframe.property === 'scale';
        return (
          <div key={index} className="space-y-1.5 rounded border border-line bg-panel p-2">
            <div className="grid grid-cols-2 gap-2">
              <SelectField
                label="属性"
                value={keyframe.property}
                onChange={(value) => {
                  const property = value as TransformProperty;
                  patch(index, (item) => ({
                    ...item,
                    property,
                    value: property === 'scale' && !(item.value > 0) ? 1 : item.value,
                  }));
                }}
                options={PROPERTY_OPTIONS}
              />
              <SelectField
                label="缓动（到下一关键帧）"
                value={keyframe.easing}
                onChange={(value) => patch(index, (item) => ({ ...item, easing: value as MotionEasing }))}
                options={EASING_OPTIONS}
              />
              <NumberField
                label="帧（相对 Clip 起点）"
                value={keyframe.frame}
                min={0}
                max={100000}
                step={1}
                onChange={(value) => patch(index, (item) => ({ ...item, frame: Math.round(value) }))}
              />
              <NumberField
                label={isScale ? `值（基础 ${defaults.scale}）` : `值（基础 ${defaults[keyframe.property]}）`}
                value={keyframe.value}
                {...(isScale ? { min: 0.01, step: 0.05 } : keyframe.property === 'rotation' ? { step: 5 } : { step: 10 })}
                onChange={(value) => patch(index, (item) => ({ ...item, value }))}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                className="h-6 rounded border border-line px-2 text-[11px] text-danger hover:border-danger"
                onClick={() => remove(index)}
              >
                删除关键帧
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
