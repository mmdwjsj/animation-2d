import type { EasingLike, RigMotionKeyframeLike, RigMotionLike, RigProfileLike } from '../timeline/types';

/**
 * 骨骼动作关键帧（PRD 6）：属性级关键帧 + 线性/基础缓动，按绝对时间采样。
 *
 * - 通道键：`<targetType>:<targetId>:<property>`（bone:x / layer:opacity ...）；
 * - 每个通道独立插值：首帧前保持首帧值，末帧后保持末帧值；
 * - 段间缓动取「起始关键帧」的 easing；
 * - loop 模式对源帧取模，once 模式在动作时长后停在末帧并标记 finished；
 * - 冲突检测：同一角色重叠的动作 Clip 直接报 motion_overlap；
 *   两动作声明了相同通道（同一骨骼/图层同一属性）时额外报 motion_channel_conflict，
 *   定位到具体 Clip 与通道，绝不静默覆盖。
 */

export type MotionTargetTypeLike = 'bone' | 'layer';

export function motionChannelKey(targetType: MotionTargetTypeLike | string, targetId: string, property: string): string {
  return `${targetType}:${targetId}:${property}`;
}

export function applyEasing(t: number, easing: EasingLike | string): number {
  const clamped = Math.min(1, Math.max(0, t));
  switch (easing) {
    case 'easeIn':
      return clamped * clamped;
    case 'easeOut':
      return 1 - (1 - clamped) * (1 - clamped);
    case 'easeInOut':
      return clamped < 0.5 ? 2 * clamped * clamped : 1 - ((-2 * clamped + 2) ** 2) / 2;
    case 'linear':
    default:
      return clamped;
  }
}

export interface SampleMotionOptions {
  /** Clip 内局部帧（当前帧 − Clip 开始帧）。 */
  localFrame: number;
  /** 播放速度倍率（默认 1），对源帧时间轴线性缩放。 */
  speed?: number;
  /** 覆盖动作自身的 loop 设置（Clip 可显式指定）。 */
  loop?: boolean;
}

export interface MotionSample {
  /** 采样使用的源帧（浮点，用于诊断）。 */
  sourceFrame: number;
  /** once 模式：已播完（停在末帧值）。 */
  finished: boolean;
  /** loop 模式已循环次数。 */
  loops: number;
  /** 本帧所有激活通道的值。 */
  values: Record<string, number>;
}

interface Track {
  key: string;
  points: Array<{ frame: number; value: number; easing: EasingLike | string; index: number }>;
}

function buildTracks(keyframes: readonly RigMotionKeyframeLike[]): Track[] {
  const map = new Map<string, Track>();
  keyframes.forEach((keyframe, index) => {
    const key = motionChannelKey(keyframe.targetType, keyframe.targetId, keyframe.property);
    let track = map.get(key);
    if (!track) {
      track = { key, points: [] };
      map.set(key, track);
    }
    track.points.push({ frame: keyframe.frame, value: keyframe.value, easing: keyframe.easing, index });
  });
  const tracks = [...map.values()];
  for (const track of tracks) {
    track.points.sort((a, b) => (a.frame !== b.frame ? a.frame - b.frame : a.index - b.index));
  }
  return tracks;
}

/** 动作声明的全部通道（静态集合，用于冲突检测）。 */
export function motionChannels(motion: Pick<RigMotionLike, 'keyframes'>): Set<string> {
  const set = new Set<string>();
  for (const keyframe of motion.keyframes) {
    set.add(motionChannelKey(keyframe.targetType, keyframe.targetId, keyframe.property));
  }
  return set;
}

export function sampleMotion(motion: RigMotionLike, options: SampleMotionOptions): MotionSample {
  const duration = Math.max(1, motion.durationFrames);
  const speed = typeof options.speed === 'number' && options.speed > 0 ? options.speed : 1;
  const rawFrame = Math.max(0, options.localFrame) * speed;
  const loop = options.loop ?? motion.loop;
  let sourceFrame = rawFrame;
  let loops = 0;
  let finished = false;

  if (rawFrame >= duration) {
    if (loop) {
      loops = Math.floor(rawFrame / duration);
      sourceFrame = rawFrame - loops * duration;
      if (sourceFrame >= duration) sourceFrame = 0;
    } else {
      finished = true;
      sourceFrame = duration;
    }
  }

  const tracks = buildTracks(motion.keyframes);
  const values: Record<string, number> = {};
  for (const track of tracks) {
    const points = track.points;
    if (points.length === 0) continue;
    const first = points[0];
    const last = points[points.length - 1];
    if (sourceFrame <= first.frame) {
      values[track.key] = first.value;
      continue;
    }
    if (sourceFrame >= last.frame) {
      values[track.key] = last.value;
      continue;
    }
    let value = last.value;
    for (let index = 0; index < points.length - 1; index += 1) {
      const start = points[index];
      const end = points[index + 1];
      if (sourceFrame >= start.frame && sourceFrame < end.frame) {
        const span = end.frame - start.frame;
        const ratio = span <= 0 ? 1 : (sourceFrame - start.frame) / span;
        const eased = applyEasing(ratio, start.easing);
        value = start.value + (end.value - start.value) * eased;
        break;
      }
    }
    values[track.key] = value;
  }

  return { sourceFrame, finished, loops, values };
}

export interface MotionClipLike {
  clipId: string;
  characterInstanceId: string;
  motionId: string;
  startFrame: number;
  durationFrames: number;
  speed?: number;
  loop?: boolean;
}

export interface MotionConflict {
  code: 'motion_overlap' | 'motion_channel_conflict' | 'clip_resource_missing';
  severity: 'error' | 'warning';
  message: string;
  clipIds: string[];
  characterInstanceId: string;
  startFrame: number;
  endFrame: number;
  channels?: string[];
}

/** 同一角色上重叠的骨骼动作 Clip：先报重叠区间，再报被重复驱动的通道。 */
export function detectMotionConflicts(
  clips: readonly MotionClipLike[],
  motionsById: Readonly<Record<string, RigMotionLike | undefined>>,
): MotionConflict[] {
  const conflicts: MotionConflict[] = [];
  const byCharacter = new Map<string, MotionClipLike[]>();
  for (const clip of clips) {
    const list = byCharacter.get(clip.characterInstanceId) ?? [];
    list.push(clip);
    byCharacter.set(clip.characterInstanceId, list);
  }
  for (const [characterInstanceId, list] of byCharacter) {
    const sorted = list.slice().sort((a, b) => (a.startFrame !== b.startFrame ? a.startFrame - b.startFrame : a.clipId.localeCompare(b.clipId)));
    for (const clip of sorted) {
      const motion = motionsById[clip.motionId];
      if (!motion) {
        conflicts.push({
          code: 'clip_resource_missing',
          severity: 'error',
          message: `动作 Clip「${clip.clipId}」引用的骨骼动作不存在：${clip.motionId}`,
          clipIds: [clip.clipId],
          characterInstanceId,
          startFrame: clip.startFrame,
          endFrame: clip.startFrame + clip.durationFrames,
        });
      }
    }
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i];
        const b = sorted[j];
        const start = Math.max(a.startFrame, b.startFrame);
        const end = Math.min(a.startFrame + a.durationFrames, b.startFrame + b.durationFrames);
        if (end <= start) continue;
        conflicts.push({
          code: 'motion_overlap',
          severity: 'error',
          message: `同一人物在帧 ${start}–${end} 同时运行两个骨骼动作（${a.motionId} / ${b.motionId}），一个角色同一时刻只能有一个主动作。`,
          clipIds: [a.clipId, b.clipId],
          characterInstanceId,
          startFrame: start,
          endFrame: end,
        });
        const motionA = motionsById[a.motionId];
        const motionB = motionsById[b.motionId];
        if (motionA && motionB) {
          const channelsA = motionChannels(motionA);
          const channelsB = motionChannels(motionB);
          const shared = [...channelsA].filter((key) => channelsB.has(key)).sort();
          if (shared.length > 0) {
            conflicts.push({
              code: 'motion_channel_conflict',
              severity: 'error',
              message: `动作「${a.motionId}」与「${b.motionId}」在帧 ${start}–${end} 同时驱动相同通道：${shared.join('、')}。`,
              clipIds: [a.clipId, b.clipId],
              characterInstanceId,
              startFrame: start,
              endFrame: end,
              channels: shared,
            });
          }
        }
      }
    }
  }
  return conflicts;
}

/** 动作是否能在 rig 上使用（能力检查）：所有关键帧目标都存在。 */
export function motionCompatibleWithRig(
  motion: Pick<RigMotionLike, 'keyframes'>,
  rig: Pick<RigProfileLike, 'bones' | 'layers'>,
): { ok: boolean; missingTargets: string[] } {
  const boneIds = new Set(rig.bones.map((bone) => bone.boneId));
  const layerIds = new Set(rig.layers.map((layer) => layer.layerId));
  const missing = new Set<string>();
  for (const keyframe of motion.keyframes) {
    const exists = keyframe.targetType === 'bone' ? boneIds.has(keyframe.targetId) : layerIds.has(keyframe.targetId);
    if (!exists) missing.add(`${keyframe.targetType}:${keyframe.targetId}`);
  }
  return { ok: missing.size === 0, missingTargets: [...missing].sort() };
}
