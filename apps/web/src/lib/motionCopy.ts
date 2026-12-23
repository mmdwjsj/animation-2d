import type { RigBone, RigLayer, RigMotion, RigMotionKeyframe, RigPose } from '@animation/shared';

/** 目标人物中可用于映射校验的最小 rig 结构。 */
export interface MotionTargetRig {
  bones: ReadonlyArray<Pick<RigBone, 'boneId' | 'name'>>;
  layers: ReadonlyArray<Pick<RigLayer, 'layerId' | 'name'>>;
  poses?: ReadonlyArray<Pick<RigPose, 'poseId'>>;
}

export type MotionTargetType = RigMotionKeyframe['targetType'];

export interface MotionTargetSummary {
  key: string;
  targetType: MotionTargetType;
  targetId: string;
  keyframeCount: number;
  channels: string[];
  /** 目标 rig 中存在相同类型、相同 ID 的目标（仅此情况自动保留，不按名称猜测）。 */
  exactMatch: boolean;
}

/**
 * 显式映射表：key 为 `bone:<boneId>` / `layer:<layerId>`。
 * 值为目标 rig 中同类型目标的 ID；null 表示移除该目标的所有关键帧；未提供表示尚未处理。
 */
export type MotionTargetMapping = Readonly<Record<string, string | null>>;

export function motionTargetKey(targetType: MotionTargetType, targetId: string): string {
  return `${targetType}:${targetId}`;
}

export function targetExistsInRig(
  targetRig: Pick<MotionTargetRig, 'bones' | 'layers'>,
  targetType: MotionTargetType,
  targetId: string,
): boolean {
  return targetType === 'bone'
    ? targetRig.bones.some((bone) => bone.boneId === targetId)
    : targetRig.layers.some((layer) => layer.layerId === targetId);
}

/** 汇总动作驱动的全部目标轨道；不修改动作，也不做任何按名称的自动映射。 */
export function analyzeMotionTargets(
  motion: Pick<RigMotion, 'keyframes'>,
  targetRig: Pick<MotionTargetRig, 'bones' | 'layers'>,
): MotionTargetSummary[] {
  const map = new Map<string, MotionTargetSummary>();
  for (const keyframe of motion.keyframes) {
    const key = motionTargetKey(keyframe.targetType, keyframe.targetId);
    let item = map.get(key);
    if (!item) {
      item = {
        key,
        targetType: keyframe.targetType,
        targetId: keyframe.targetId,
        keyframeCount: 0,
        channels: [],
        exactMatch: targetExistsInRig(targetRig, keyframe.targetType, keyframe.targetId),
      };
      map.set(key, item);
    }
    item.keyframeCount += 1;
    if (!item.channels.includes(keyframe.property)) item.channels.push(keyframe.property);
  }
  return [...map.values()];
}

export interface RemapMotionInput {
  motion: RigMotion;
  targetRig: MotionTargetRig;
  mapping: MotionTargetMapping;
  newMotionId: string;
  name?: string;
  sortOrder: number;
}

export interface RemappedTargetDecision {
  key: string;
  targetType: MotionTargetType;
  targetId: string;
  keyframeCount: number;
  status: 'kept' | 'mapped' | 'removed' | 'unresolved';
  mappedTo?: string;
}

export interface RemapMotionConflict {
  targetType: MotionTargetType;
  targetId: string;
  channels: string[];
}

export interface RemapMotionResult {
  motion: RigMotion;
  targets: RemappedTargetDecision[];
  unresolvedTargets: Array<{
    key: string;
    targetType: MotionTargetType;
    targetId: string;
    keyframeCount: number;
  }>;
  conflicts: RemapMotionConflict[];
  clearedPoseRefs: Array<'startPoseId' | 'endPoseId'>;
}

/**
 * 按兼容性映射把动作复制到目标 rig（PRD 6.3 / 16.2#6）：
 * - 目标存在相同类型 + 相同 ID 的目标：直接保留；
 * - 否则必须由 mapping 明确指定目标（不能按名称自动映射）：指定同类型目标则改绑，null 则移除轨道，缺失/无效则保持未解决；
 * - 多个源轨道映射到同一目标的同一属性通道时报告冲突；
 * - 起始/结束姿态在目标 rig 中不存在时清空并记录。
 * 结果仅在 unresolvedTargets 与 conflicts 均为空时可保存。
 */
export function remapMotionForRig(input: RemapMotionInput): RemapMotionResult {
  const { motion, targetRig, mapping, newMotionId, sortOrder } = input;
  const summaries = analyzeMotionTargets(motion, targetRig);
  const decisions = new Map<string, RemappedTargetDecision>();
  const targets: RemappedTargetDecision[] = [];
  const unresolvedTargets: RemapMotionResult['unresolvedTargets'] = [];

  for (const summary of summaries) {
    let decision: RemappedTargetDecision;
    if (summary.exactMatch) {
      decision = {
        key: summary.key,
        targetType: summary.targetType,
        targetId: summary.targetId,
        keyframeCount: summary.keyframeCount,
        status: 'kept',
        mappedTo: summary.targetId,
      };
    } else if (!(summary.key in mapping)) {
      decision = {
        key: summary.key,
        targetType: summary.targetType,
        targetId: summary.targetId,
        keyframeCount: summary.keyframeCount,
        status: 'unresolved',
      };
    } else {
      const mapped = mapping[summary.key];
      if (mapped === null) {
        decision = {
          key: summary.key,
          targetType: summary.targetType,
          targetId: summary.targetId,
          keyframeCount: summary.keyframeCount,
          status: 'removed',
        };
      } else if (
        typeof mapped === 'string' &&
        mapped.length > 0 &&
        targetExistsInRig(targetRig, summary.targetType, mapped)
      ) {
        decision = {
          key: summary.key,
          targetType: summary.targetType,
          targetId: summary.targetId,
          keyframeCount: summary.keyframeCount,
          status: 'mapped',
          mappedTo: mapped,
        };
      } else {
        decision = {
          key: summary.key,
          targetType: summary.targetType,
          targetId: summary.targetId,
          keyframeCount: summary.keyframeCount,
          status: 'unresolved',
        };
      }
    }
    decisions.set(summary.key, decision);
    targets.push(decision);
    if (decision.status === 'unresolved') {
      unresolvedTargets.push({
        key: decision.key,
        targetType: decision.targetType,
        targetId: decision.targetId,
        keyframeCount: decision.keyframeCount,
      });
    }
  }

  // 冲突检测：同一目标通道的同一属性由多个源轨道驱动
  const channelSources = new Map<string, { targetType: MotionTargetType; targetId: string; property: string; sources: Set<string> }>();
  for (const keyframe of motion.keyframes) {
    const sourceKey = motionTargetKey(keyframe.targetType, keyframe.targetId);
    const decision = decisions.get(sourceKey);
    if (!decision || !decision.mappedTo) continue;
    if (decision.status !== 'kept' && decision.status !== 'mapped') continue;
    const channelId = `${decision.targetType}:${decision.mappedTo}:${keyframe.property}`;
    let entry = channelSources.get(channelId);
    if (!entry) {
      entry = {
        targetType: decision.targetType,
        targetId: decision.mappedTo,
        property: keyframe.property,
        sources: new Set<string>(),
      };
      channelSources.set(channelId, entry);
    }
    entry.sources.add(sourceKey);
  }
  const conflictMap = new Map<string, { targetType: MotionTargetType; targetId: string; channels: Set<string> }>();
  for (const entry of channelSources.values()) {
    if (entry.sources.size <= 1) continue;
    const conflictId = `${entry.targetType}:${entry.targetId}`;
    let conflict = conflictMap.get(conflictId);
    if (!conflict) {
      conflict = { targetType: entry.targetType, targetId: entry.targetId, channels: new Set<string>() };
      conflictMap.set(conflictId, conflict);
    }
    conflict.channels.add(entry.property);
  }
  const conflicts: RemapMotionConflict[] = [...conflictMap.values()].map((item) => ({
    targetType: item.targetType,
    targetId: item.targetId,
    channels: [...item.channels],
  }));

  const keyframes: RigMotionKeyframe[] = [];
  for (const keyframe of motion.keyframes) {
    const decision = decisions.get(motionTargetKey(keyframe.targetType, keyframe.targetId));
    if (!decision || !decision.mappedTo) continue;
    if (decision.status !== 'kept' && decision.status !== 'mapped') continue;
    keyframes.push({ ...keyframe, targetId: decision.mappedTo });
  }

  const poseIds = new Set((targetRig.poses ?? []).map((pose) => pose.poseId));
  const clearedPoseRefs: Array<'startPoseId' | 'endPoseId'> = [];
  let startPoseId = motion.startPoseId ?? null;
  let endPoseId = motion.endPoseId ?? null;
  if (startPoseId !== null && !poseIds.has(startPoseId)) {
    startPoseId = null;
    clearedPoseRefs.push('startPoseId');
  }
  if (endPoseId !== null && !poseIds.has(endPoseId)) {
    endPoseId = null;
    clearedPoseRefs.push('endPoseId');
  }

  const remapped: RigMotion = {
    ...motion,
    motionId: newMotionId,
    name: input.name ?? motion.name,
    sortOrder,
    startPoseId,
    endPoseId,
    keyframes,
  };

  return { motion: remapped, targets, unresolvedTargets, conflicts, clearedPoseRefs };
}
