import type { MouthState } from '../character/transform';
import {
  IDENTITY_MATRIX,
  composeTRS,
  invertMatrix,
  multiply,
  translation,
  type AffineMatrix,
} from '../math/affine';
import type { RigBoneLike, RigLayerLike, RigMotionLike, RigPoseLike } from '../timeline/types';

/**
 * 骨骼运行时（PRD 5）：父子层级变换、RigPose 覆盖、图层绑定与遮挡顺序。
 *
 * 约定：
 * - 骨骼局部变换 = T(x,y) · R(rotation) · S(scaleX, scaleY)，相对父骨骼（根骨骼相对 rig 空间）；
 * - 世界矩阵 = 父世界矩阵 × 局部矩阵；
 * - 图层 rest 矩阵（rig 空间）= T(x,y) · R(rotation) · S(scaleX, scaleY) · T(-w/2, -h/2)，
 *   x/y 是图层中心点；
 * - 绑定骨骼的图层：world = 骨骼当前世界 × 骨骼 rest 世界⁻¹ × 图层局部矩阵，
 *   即 rest 状态下与直接摆放完全一致；骨骼运动后图层随骨骼刚性变换；
 * - 未绑定骨骼（boneId = null）的图层保持静态；
 * - 循环依赖、悬空父骨骼等无效绑定会被报告，不静默删除数据。
 */

export interface RigIssue {
  code: 'rig_bone_missing' | 'rig_bone_cycle' | 'rig_layer_binding_invalid' | 'rig_pose_bone_missing' | 'rig_motion_target_missing';
  severity: 'error' | 'warning';
  message: string;
  targetId?: string;
  clipId?: string;
}

export interface BoneLocal {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export interface MotionSampleLike {
  /** 通道键：`bone:<id>:<prop>` 或 `layer:<id>:<prop>`。 */
  values: Readonly<Record<string, number>>;
}

export interface ResolvedRigLayer {
  layerId: string;
  file: string;
  width: number;
  height: number;
  /** 图层左上角在 rig 空间的最终矩阵（未乘人物实例矩阵）。 */
  rigMatrix: AffineMatrix;
  zIndex: number;
  order: number;
  opacity: number;
  visible: boolean;
}

export interface ResolveRigLayersInput {
  bones: readonly RigBoneLike[];
  layers: readonly RigLayerLike[];
  pose?: RigPoseLike | null;
  motionValues?: Readonly<Record<string, number>> | null;
  mouthState?: MouthState;
}

export interface ResolveRigLayersResult {
  layers: ResolvedRigLayer[];
  /** 参与计算的骨骼世界矩阵（诊断用）。 */
  boneWorld: Map<string, AffineMatrix>;
  issues: RigIssue[];
}

export function boneLocalMatrix(local: BoneLocal): AffineMatrix {
  return composeTRS(local.x, local.y, local.rotation, local.scaleX, local.scaleY);
}

export function layerLocalMatrix(layer: Pick<RigLayerLike, 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY' | 'width' | 'height'>): AffineMatrix {
  return multiply(
    composeTRS(layer.x, layer.y, layer.rotation, layer.scaleX, layer.scaleY),
    translation(-layer.width / 2, -layer.height / 2),
  );
}

/** 检测重复 ID、缺失父骨骼、父子环（确定性：按输入顺序报告）。 */
export function validateBoneTree(bones: readonly RigBoneLike[]): RigIssue[] {
  const issues: RigIssue[] = [];
  const byId = new Map<string, RigBoneLike>();
  for (const bone of bones) {
    if (byId.has(bone.boneId)) {
      issues.push({
        code: 'rig_bone_missing',
        severity: 'error',
        message: `骨骼 ID 重复：${bone.boneId}`,
        targetId: bone.boneId,
      });
      continue;
    }
    byId.set(bone.boneId, bone);
  }
  for (const bone of bones) {
    if (bone.parentId !== null && !byId.has(bone.parentId)) {
      issues.push({
        code: 'rig_bone_missing',
        severity: 'error',
        message: `骨骼「${bone.name ?? bone.boneId}」的父骨骼不存在：${bone.parentId}`,
        targetId: bone.boneId,
      });
    }
  }
  // 环检测：沿 parent 链向上走，超过骨骼总数必存在环（或连到已报告缺失的父骨骼）。
  for (const bone of bones) {
    const visited = new Set<string>();
    let cursor: RigBoneLike | undefined = bone;
    while (cursor) {
      if (visited.has(cursor.boneId)) {
        issues.push({
          code: 'rig_bone_cycle',
          severity: 'error',
          message: `骨骼父子关系存在循环依赖：${bone.boneId}`,
          targetId: bone.boneId,
        });
        break;
      }
      visited.add(cursor.boneId);
      cursor = cursor.parentId !== null ? byId.get(cursor.parentId) : undefined;
    }
  }
  return issues;
}

/** rest 局部变换 + 姿态覆盖 → 有效局部变换。未命中的骨骼覆盖上报。 */
export function resolveBoneLocals(
  bones: readonly RigBoneLike[],
  pose?: RigPoseLike | null,
  motionValues?: Readonly<Record<string, number>> | null,
  issues?: RigIssue[],
): Map<string, BoneLocal> {
  const locals = new Map<string, BoneLocal>();
  for (const bone of bones) {
    locals.set(bone.boneId, {
      x: bone.x,
      y: bone.y,
      rotation: bone.rotation,
      scaleX: bone.scaleX,
      scaleY: bone.scaleY,
    });
  }
  if (pose) {
    for (const override of pose.overrides) {
      const local = locals.get(override.boneId);
      if (!local) {
        issues?.push({
          code: 'rig_pose_bone_missing',
          severity: 'error',
          message: `姿态「${pose.name ?? pose.poseId}」引用的骨骼不存在：${override.boneId}`,
          targetId: override.boneId,
        });
        continue;
      }
      if (override.x !== undefined) local.x = override.x;
      if (override.y !== undefined) local.y = override.y;
      if (override.rotation !== undefined) local.rotation = override.rotation;
      if (override.scaleX !== undefined) local.scaleX = override.scaleX;
      if (override.scaleY !== undefined) local.scaleY = override.scaleY;
    }
  }
  if (motionValues) {
    for (const [key, value] of Object.entries(motionValues)) {
      if (!key.startsWith('bone:')) continue;
      const parts = key.split(':');
      if (parts.length !== 3) continue;
      const [, boneId, property] = parts;
      const local = locals.get(boneId);
      if (!local) continue;
      if (property === 'x') local.x = value;
      else if (property === 'y') local.y = value;
      else if (property === 'rotation') local.rotation = value;
      else if (property === 'scaleX') local.scaleX = value;
      else if (property === 'scaleY') local.scaleY = value;
    }
  }
  return locals;
}

/** 局部变换 → 世界矩阵。父骨骼缺失或成环的骨骼被跳过（不产生 NaN / 死循环）。 */
export function computeBoneWorldMatrices(
  bones: readonly RigBoneLike[],
  locals: ReadonlyMap<string, BoneLocal>,
): Map<string, AffineMatrix> {
  const byId = new Map<string, RigBoneLike>();
  const world = new Map<string, AffineMatrix>();
  for (const bone of bones) if (!byId.has(bone.boneId)) byId.set(bone.boneId, bone);

  const resolve = (boneId: string, stack: Set<string>): AffineMatrix => {
    const cached = world.get(boneId);
    if (cached) return cached;
    const bone = byId.get(boneId);
    const local = locals.get(boneId);
    if (!bone || !local) return IDENTITY_MATRIX;
    if (stack.has(boneId)) return IDENTITY_MATRIX;
    stack.add(boneId);
    const own = boneLocalMatrix(local);
    let result = own;
    if (bone.parentId !== null && byId.has(bone.parentId)) {
      result = multiply(resolve(bone.parentId, stack), own);
    }
    stack.delete(boneId);
    world.set(boneId, result);
    return result;
  };

  for (const bone of bones) {
    if (!world.has(bone.boneId)) resolve(bone.boneId, new Set<string>());
  }
  return world;
}

/** rest 世界矩阵（无姿态、无动作），供计算「骨骼 delta = 当前世界 × rest 世界⁻¹」。 */
export function computeRestBoneWorldMatrices(bones: readonly RigBoneLike[]): Map<string, AffineMatrix> {
  return computeBoneWorldMatrices(bones, resolveBoneLocals(bones));
}

export function layerOpacityFromMotion(layerId: string, motionValues: Readonly<Record<string, number>> | null | undefined): number {
  if (!motionValues) return 1;
  const raw = motionValues[`layer:${layerId}:opacity`];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  return Math.min(1, Math.max(0, raw));
}

/** 计算该帧所有图层的 rig 空间矩阵与可见性（含嘴型层筛选）。 */
export function resolveRigLayers(input: ResolveRigLayersInput): ResolveRigLayersResult {
  const issues: RigIssue[] = [];
  const { bones, layers, pose } = input;
  issues.push(...validateBoneTree(bones));
  const locals = resolveBoneLocals(bones, pose, input.motionValues, issues);
  const boneWorld = computeBoneWorldMatrices(bones, locals);
  const restWorld = computeRestBoneWorldMatrices(bones);
  const boneDelta = new Map<string, AffineMatrix>();
  const boneExists = new Set(bones.map((bone) => bone.boneId));
  for (const boneId of boneExists) {
    const current = boneWorld.get(boneId) ?? IDENTITY_MATRIX;
    const rest = restWorld.get(boneId) ?? IDENTITY_MATRIX;
    boneDelta.set(boneId, multiply(current, invertMatrix(rest)));
  }

  const mouthState = input.mouthState ?? 'closed';
  const resolved: ResolvedRigLayer[] = [];
  layers.forEach((layer, order) => {
    const motionValues = input.motionValues ?? null;
    const pick = (property: 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY', fallback: number): number => {
      const raw = motionValues?.[`layer:${layer.layerId}:${property}`];
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
    };
    const effective = {
      x: pick('x', layer.x),
      y: pick('y', layer.y),
      rotation: pick('rotation', layer.rotation),
      scaleX: pick('scaleX', layer.scaleX),
      scaleY: pick('scaleY', layer.scaleY),
      width: layer.width,
      height: layer.height,
    };
    const local = layerLocalMatrix(effective);

    let rigMatrix = local;
    if (layer.boneId !== null) {
      if (!boneExists.has(layer.boneId)) {
        issues.push({
          code: 'rig_layer_binding_invalid',
          severity: 'error',
          message: `图层「${layer.name ?? layer.layerId}」绑定了不存在的骨骼：${layer.boneId}`,
          targetId: layer.layerId,
        });
      } else {
        rigMatrix = multiply(boneDelta.get(layer.boneId) ?? IDENTITY_MATRIX, local);
      }
    }

    const poseVisible = pose?.layerVisibility?.[layer.layerId] !== false;
    const mouthVisible = layer.mouthSlot === null || layer.mouthSlot === undefined || layer.mouthSlot === mouthState;
    const visible = layer.visible !== false && poseVisible && mouthVisible;
    resolved.push({
      layerId: layer.layerId,
      file: layer.file,
      width: layer.width,
      height: layer.height,
      rigMatrix,
      zIndex: layer.zIndex,
      order,
      opacity: layerOpacityFromMotion(layer.layerId, input.motionValues),
      visible,
    });
  });

  return { layers: resolved, boneWorld, issues };
}

export interface MotionTargetIssueInput {
  motion: Pick<RigMotionLike, 'motionId' | 'name' | 'keyframes'>;
  bones: readonly Pick<RigBoneLike, 'boneId'>[];
  layers: readonly Pick<RigLayerLike, 'layerId'>[];
  clipId?: string;
}

/** 校验 RigMotion 关键帧目标是否存在；缺失目标逐条上报（同一目标只报一次）。 */
export function validateMotionTargets(input: MotionTargetIssueInput): RigIssue[] {
  const issues: RigIssue[] = [];
  const seen = new Set<string>();
  const boneIds = new Set(input.bones.map((bone) => bone.boneId));
  const layerIds = new Set(input.layers.map((layer) => layer.layerId));
  for (const keyframe of input.motion.keyframes) {
    const exists = keyframe.targetType === 'bone' ? boneIds.has(keyframe.targetId) : layerIds.has(keyframe.targetId);
    if (exists) continue;
    const channelKey = `${keyframe.targetType}:${keyframe.targetId}`;
    if (seen.has(channelKey)) continue;
    seen.add(channelKey);
    issues.push({
      code: 'rig_motion_target_missing',
      severity: 'error',
      message: `动作「${input.motion.name ?? input.motion.motionId}」驱动了${keyframe.targetType === 'bone' ? '骨骼' : '图层'}「${keyframe.targetId}」，但当前人物 rig 中不存在该目标。`,
      targetId: keyframe.targetId,
      ...(input.clipId ? { clipId: input.clipId } : {}),
    });
  }
  return issues;
}

export interface ValidateRigProfileInput {
  bones: readonly RigBoneLike[];
  layers: readonly RigLayerLike[];
  poses: readonly RigPoseLike[];
  motions: readonly Pick<RigMotionLike, 'motionId' | 'name' | 'keyframes'>[];
}

/**
 * Rig 编辑器实时校验汇总：骨骼树（重复/缺失父级/循环）、图层绑定、
 * 姿态覆盖引用的骨骼、动作关键帧目标。只报告，不修改数据。
 */
export function validateRigProfile(profile: ValidateRigProfileInput): RigIssue[] {
  const issues: RigIssue[] = [];
  issues.push(...validateBoneTree(profile.bones));
  const boneIds = new Set(profile.bones.map((bone) => bone.boneId));
  const layerIds = new Set<string>();
  for (const layer of profile.layers) {
    if (layerIds.has(layer.layerId)) {
      issues.push({
        code: 'rig_layer_binding_invalid',
        severity: 'error',
        message: `图层 ID 重复：${layer.layerId}`,
        targetId: layer.layerId,
      });
    }
    layerIds.add(layer.layerId);
    if (layer.boneId !== null && !boneIds.has(layer.boneId)) {
      issues.push({
        code: 'rig_layer_binding_invalid',
        severity: 'error',
        message: `图层「${layer.name ?? layer.layerId}」绑定了不存在的骨骼：${layer.boneId}`,
        targetId: layer.layerId,
      });
    }
  }
  for (const pose of profile.poses) {
    resolveBoneLocals(profile.bones, pose, null, issues);
  }
  for (const motion of profile.motions) {
    issues.push(...validateMotionTargets({ motion, bones: profile.bones, layers: profile.layers }));
  }
  return issues;
}
