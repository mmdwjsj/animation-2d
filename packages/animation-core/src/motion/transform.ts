import { applyEasing } from './motion';
import type { EasingLike, TransformClipLike, TransformKeyframeLike } from '../timeline/types';

/**
 * 实例级变换关键帧采样（2.5D 前后移动 / 路径位移）：
 * - 通道按 property 分组（x / y / scale / rotation / depth），每组独立插值；
 * - 首个关键帧之前保持首值，末个关键帧之后保持末值；
 * - 段间缓动取「起始关键帧」的 easing（缺省 linear）；
 * - 返回的属性值为绝对目标值，未出现的属性表示沿用实例基础值。
 */

export const TRANSFORM_PROPERTY_KEYS = ['x', 'y', 'scale', 'rotation', 'depth'] as const;
export type TransformPropertyKey = (typeof TRANSFORM_PROPERTY_KEYS)[number];
export type TransformValues = Partial<Record<TransformPropertyKey, number>>;

const PROPERTY_SET: ReadonlySet<string> = new Set(TRANSFORM_PROPERTY_KEYS);

interface TrackPoint {
  frame: number;
  value: number;
  easing: EasingLike | string;
  index: number;
}

export function sampleTransformClip(
  clip: Pick<TransformClipLike, 'startFrame' | 'keyframes'>,
  frame: number,
): TransformValues {
  const localFrame = frame - clip.startFrame;
  if (!Number.isFinite(localFrame) || localFrame < 0) return {};
  const tracks = new Map<TransformPropertyKey, TrackPoint[]>();
  clip.keyframes.forEach((keyframe: TransformKeyframeLike, index: number) => {
    if (!PROPERTY_SET.has(keyframe.property)) return;
    if (typeof keyframe.value !== 'number' || !Number.isFinite(keyframe.value)) return;
    const property = keyframe.property as TransformPropertyKey;
    const list = tracks.get(property) ?? [];
    list.push({ frame: keyframe.frame, value: keyframe.value, easing: keyframe.easing ?? 'linear', index });
    tracks.set(property, list);
  });

  const values: TransformValues = {};
  for (const [property, points] of tracks) {
    points.sort((a, b) => (a.frame !== b.frame ? a.frame - b.frame : a.index - b.index));
    const first = points[0] as TrackPoint;
    const last = points[points.length - 1] as TrackPoint;
    if (localFrame <= first.frame) {
      values[property] = first.value;
      continue;
    }
    if (localFrame >= last.frame) {
      values[property] = last.value;
      continue;
    }
    let value = last.value;
    for (let index = 0; index < points.length - 1; index += 1) {
      const start = points[index] as TrackPoint;
      const end = points[index + 1] as TrackPoint;
      if (localFrame >= start.frame && localFrame < end.frame) {
        const span = end.frame - start.frame;
        const ratio = span <= 0 ? 1 : (localFrame - start.frame) / span;
        const eased = applyEasing(ratio, start.easing);
        value = start.value + (end.value - start.value) * eased;
        break;
      }
    }
    values[property] = value;
  }
  return values;
}
