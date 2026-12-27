import type { MotionEasing, TransformKeyframe, TransformProperty, TransformTargetKind } from '@animation/shared';

export interface TransformTargetRef {
  kind: TransformTargetKind;
  id: string;
}

export function transformDefaultsFor(
  target: { x: number; y: number; rotation: number; depth?: number; scale?: number } | null | undefined,
): Record<TransformProperty, number> {
  return {
    x: target?.x ?? 0,
    y: target?.y ?? 0,
    scale: target?.scale ?? 1,
    rotation: target?.rotation ?? 0,
    depth: target?.depth ?? 0,
  };
}

/** 预置深度首尾关键帧：末帧值与首帧相同，用户修改末帧值即可实现由远到近 / 由近到远。 */
export function starterDepthKeyframes(durationFrames: number, depth: number): TransformKeyframe[] {
  const lastFrame = Math.max(0, Math.round(durationFrames) - 1);
  if (lastFrame === 0) {
    return [{ frame: 0, property: 'depth', value: depth, easing: 'linear' }];
  }
  return [
    { frame: 0, property: 'depth', value: depth, easing: 'linear' },
    { frame: lastFrame, property: 'depth', value: depth, easing: 'linear' },
  ];
}

export type TransformPresetId = 'depth-in' | 'depth-out' | 'pan-right' | 'pan-left';

export interface TransformPresetDef {
  id: TransformPresetId;
  label: string;
  hint: string;
}

const PRESET_DEPTH_DISTANCE = 600;
const PRESET_PAN_DISTANCE = 240;

export const TRANSFORM_PRESETS: readonly TransformPresetDef[] = [
  { id: 'depth-in', label: '由远到近', hint: '深度 -600 → 600' },
  { id: 'depth-out', label: '由近到远', hint: '深度 600 → -600' },
  { id: 'pan-right', label: '从左到右', hint: 'X 位移 基础−240 → 基础+240' },
  { id: 'pan-left', label: '从右到左', hint: 'X 位移 基础+240 → 基础−240' },
];

/** 常用预设：按 Clip 末帧（相对帧号）生成一组首尾关键帧；左右平移相对目标基础 X 取值。 */
export function transformPresetKeyframes(
  presetId: TransformPresetId,
  lastFrame: number,
  defaults: Readonly<Record<TransformProperty, number>>,
): TransformKeyframe[] {
  const safeLastFrame = Math.max(0, Math.round(lastFrame));
  let property: TransformProperty;
  let from: number;
  let to: number;
  switch (presetId) {
    case 'depth-in':
      property = 'depth';
      from = -PRESET_DEPTH_DISTANCE;
      to = PRESET_DEPTH_DISTANCE;
      break;
    case 'depth-out':
      property = 'depth';
      from = PRESET_DEPTH_DISTANCE;
      to = -PRESET_DEPTH_DISTANCE;
      break;
    case 'pan-right':
      property = 'x';
      from = defaults.x - PRESET_PAN_DISTANCE;
      to = defaults.x + PRESET_PAN_DISTANCE;
      break;
    case 'pan-left':
      property = 'x';
      from = defaults.x + PRESET_PAN_DISTANCE;
      to = defaults.x - PRESET_PAN_DISTANCE;
      break;
  }
  const easing: MotionEasing = 'linear';
  if (safeLastFrame === 0) {
    return [{ frame: 0, property, value: from, easing }];
  }
  return [
    { frame: 0, property, value: from, easing },
    { frame: safeLastFrame, property, value: to, easing },
  ];
}
