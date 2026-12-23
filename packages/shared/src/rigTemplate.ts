import type { RigBone, RigProfile } from './schemas/characterAsset';

/**
 * 可选常用骨骼初始模板（PRD 5.3）：root / torso / neck / head / 左右四肢。
 * 这只是创建辅助：只补齐缺失的模板骨骼，不覆盖或删除用户已有骨骼，
 * 也不是所有人物必须具备的固定骨架。
 */
export const RIG_BONE_TEMPLATE_IDS = [
  'root',
  'torso',
  'neck',
  'head',
  'left_upper_arm',
  'left_forearm',
  'left_hand',
  'right_upper_arm',
  'right_forearm',
  'right_hand',
  'left_thigh',
  'left_lower_leg',
  'left_foot',
  'right_thigh',
  'right_lower_leg',
  'right_foot',
] as const;

interface TemplateEntry {
  boneId: (typeof RIG_BONE_TEMPLATE_IDS)[number];
  name: string;
  parentId: string | null;
  /** 相对基准宽度/高度的比例（root 为画布锚点附近，其余为相对父骨骼的局部偏移）。 */
  dx: number;
  dy: number;
}

const TEMPLATE: readonly TemplateEntry[] = [
  { boneId: 'root', name: '根骨骼', parentId: null, dx: 0, dy: 0 },
  { boneId: 'torso', name: '躯干', parentId: 'root', dx: 0, dy: -0.24 },
  { boneId: 'neck', name: '颈部', parentId: 'torso', dx: 0, dy: -0.2 },
  { boneId: 'head', name: '头部', parentId: 'neck', dx: 0, dy: -0.1 },
  { boneId: 'left_upper_arm', name: '左上臂', parentId: 'torso', dx: -0.12, dy: -0.17 },
  { boneId: 'left_forearm', name: '左前臂', parentId: 'left_upper_arm', dx: -0.05, dy: 0.16 },
  { boneId: 'left_hand', name: '左手', parentId: 'left_forearm', dx: -0.02, dy: 0.12 },
  { boneId: 'right_upper_arm', name: '右上臂', parentId: 'torso', dx: 0.12, dy: -0.17 },
  { boneId: 'right_forearm', name: '右前臂', parentId: 'right_upper_arm', dx: 0.05, dy: 0.16 },
  { boneId: 'right_hand', name: '右手', parentId: 'right_forearm', dx: 0.02, dy: 0.12 },
  { boneId: 'left_thigh', name: '左大腿', parentId: 'root', dx: -0.06, dy: -0.24 },
  { boneId: 'left_lower_leg', name: '左小腿', parentId: 'left_thigh', dx: 0, dy: 0.12 },
  { boneId: 'left_foot', name: '左脚', parentId: 'left_lower_leg', dx: 0, dy: 0.12 },
  { boneId: 'right_thigh', name: '右大腿', parentId: 'root', dx: 0.06, dy: -0.24 },
  { boneId: 'right_lower_leg', name: '右小腿', parentId: 'right_thigh', dx: 0, dy: 0.12 },
  { boneId: 'right_foot', name: '右脚', parentId: 'right_lower_leg', dx: 0, dy: 0.12 },
];

/** 计算需要补充的模板骨骼（按模板顺序；已存在的 boneId 跳过；缺失父骨骼时挂到现有父骨骼或置空）。 */
export function buildRigBoneTemplate(
  base: Pick<RigProfile['base'], 'width' | 'height' | 'anchorX' | 'anchorY'>,
  existingBones: readonly RigBone[],
): RigBone[] {
  const existingIds = new Set(existingBones.map((bone) => bone.boneId));

  const added: RigBone[] = [];
  for (const entry of TEMPLATE) {
    if (existingIds.has(entry.boneId)) continue;
    const parentId =
      entry.parentId === null
        ? null
        : existingIds.has(entry.parentId) || added.some((bone) => bone.boneId === entry.parentId)
          ? entry.parentId
          : null;
    const bone: RigBone = {
      boneId: entry.boneId,
      name: entry.name,
      parentId,
      x: entry.boneId === 'root' ? Math.round(base.anchorX) : Math.round(entry.dx * base.width),
      y: entry.boneId === 'root' ? Math.round(base.anchorY) : Math.round(entry.dy * base.height),
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    };
    added.push(bone);
  }
  return added;
}
