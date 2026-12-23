import { z } from 'zod';

/**
 * V1.2.3 PRD 3–8 节：统一人物资源模型。
 *
 * 一个 CharacterAsset 可同时拥有「图片模式 ImageProfile」与「骨骼模式 RigProfile」，
 * 两者都被完整保存、互不覆盖、可分别编辑发布；运行时由 CharacterInstance 的
 * defaultAnimationMode 或时间轴上的动画 Clip 明确决定使用哪种模式，不做任何猜测。
 */

export const CHARACTER_MODES = ['image', 'rig'] as const;
export const characterModeSchema = z.enum(CHARACTER_MODES);
export type CharacterMode = z.infer<typeof characterModeSchema>;
export const CHARACTER_MODE_LABELS: Record<CharacterMode, string> = {
  image: '图片模式',
  rig: '骨骼模式',
};

/** 稳定主键：字母/数字（含中文、泰文组合标记）/下划线/连字符。 */
export const stableIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}\p{M}_-]+$/u, 'ID 只能包含字母、数字、组合标记、下划线和连字符。');
export const poseIdSchema = stableIdSchema;
export const sequenceIdSchema = stableIdSchema;
export const boneIdSchema = stableIdSchema;
export const layerIdSchema = stableIdSchema;
export const motionIdSchema = stableIdSchema;
export const adaptationIdSchema = stableIdSchema;

/** 素材工作副本/版本内相对路径，统一以 files/ 开头，禁止遍历。 */
export const assetFileRefPathSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^files\/[A-Za-z0-9_\-./]+$/, '素材文件路径必须以 files/ 开头。')
  .refine((value) => !value.split('/').includes('..') && !value.endsWith('/'), '素材文件路径不合法。');

export const POSE_MOUTH_VARIANTS = ['closed', 'open_small', 'open_large'] as const;
export const poseMouthVariantSchema = z.enum(POSE_MOUTH_VARIANTS);
export type PoseMouthVariant = z.infer<typeof poseMouthVariantSchema>;
export const POSE_MOUTH_VARIANT_LABELS: Record<PoseMouthVariant, string> = {
  closed: '闭嘴',
  open_small: '小张嘴',
  open_large: '大张嘴',
};

export const POSE_CATEGORIES = [
  { id: 'standing', label: '站立' },
  { id: 'sitting', label: '坐姿' },
  { id: 'crouching', label: '蹲姿' },
  { id: 'kneeling', label: '跪姿' },
  { id: 'lying', label: '躺姿' },
  { id: 'bending_leaning', label: '弯腰/倾斜' },
] as const;
export const DEFAULT_POSE_CATEGORIES = POSE_CATEGORIES.map((item) => ({ ...item }));
export type PoseCategory = { id: string; label: string };
export const poseCategorySchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(40),
});

/** 旧剧本姿态别名（站着/坐着 等），供剧本解析器映射到语义姿态 ID。 */
export const LEGACY_POSE_ALIASES: Record<string, string> = {
  standing: 'standing',
  sitting: 'sitting',
  站着: 'standing',
  站立: 'standing',
  ยืน: 'standing',
  坐着: 'sitting',
  坐姿: 'sitting',
  นั่ง: 'sitting',
};

/** 语义动作入口（PRD 6.3）：图片模式需绑定 ImageSequence，骨骼模式需绑定 RigMotion。 */
export const ACTION_SEMANTIC_IDS = [
  'idle',
  'walk',
  'run',
  'wave',
  'jump',
  'sit_down',
  'stand_up',
  'typing',
] as const;
export const semanticActionSchema = z.enum(ACTION_SEMANTIC_IDS);
export type SemanticAction = z.infer<typeof semanticActionSchema>;
export const ACTION_SEMANTICS: ReadonlyArray<{ id: SemanticAction; label: string }> = [
  { id: 'idle', label: 'Idle 待机' },
  { id: 'walk', label: 'Walk 行走' },
  { id: 'run', label: 'Run 奔跑' },
  { id: 'wave', label: 'Wave 挥手' },
  { id: 'jump', label: 'Jump 跳跃' },
  { id: 'sit_down', label: 'Sit Down 坐下' },
  { id: 'stand_up', label: 'Stand Up 站起' },
  { id: 'typing', label: 'Typing 打字' },
];
export const ACTION_SEMANTIC_LABELS: Record<SemanticAction, string> = Object.fromEntries(
  ACTION_SEMANTICS.map((item) => [item.id, item.label]),
) as Record<SemanticAction, string>;

export const IMAGE_MOUTH_TYPES = ['overlay', 'baked', 'none'] as const;
export const imageMouthTypeSchema = z.enum(IMAGE_MOUTH_TYPES);
export type ImageMouthType = z.infer<typeof imageMouthTypeSchema>;
export const IMAGE_MOUTH_TYPE_LABELS: Record<ImageMouthType, string> = {
  overlay: '分层嘴型叠加（有嘴型图时）',
  baked: '嘴型已画入整图，不做叠加',
  none: '无嘴型变化',
};

/** 图片模式姿态：稳定 poseId、名称、类别、整图、锚点、可选分层嘴型图（与整图同画布）。 */
export const imagePoseSchema = z.object({
  poseId: poseIdSchema,
  name: z.string().trim().min(1).max(80),
  categoryId: z.string().min(1).max(40).default('standing'),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  image: assetFileRefPathSchema,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  /** 锚点（画布像素）：人物逻辑位置对应的姿态内参考点。 */
  anchorX: z.number().min(0),
  anchorY: z.number().min(0),
  /** 锚点是否已人工校准；"待校准" 时界面提示。 */
  anchorLabel: z.string().trim().min(1).max(40).default('待校准'),
  mouthImages: z
    .object({
      closed: assetFileRefPathSchema.optional(),
      open_small: assetFileRefPathSchema.optional(),
      open_large: assetFileRefPathSchema.optional(),
    })
    .default({}),
  semantics: z.array(semanticActionSchema).max(8).default([]),
});
export type ImagePose = z.infer<typeof imagePoseSchema>;

export const sequenceFrameSchema = z.object({
  image: assetFileRefPathSchema,
  /** 帧持续毫秒；省略时使用序列 fps（再缺省用项目帧率）。 */
  duration: z.number().positive().max(60000).optional(),
});
export type SequenceFrame = z.infer<typeof sequenceFrameSchema>;

export const IMAGE_SEQUENCE_LOOP_MODES = ['once', 'loop'] as const;
export const imageSequenceLoopModeSchema = z.enum(IMAGE_SEQUENCE_LOOP_MODES);
export type ImageSequenceLoopMode = z.infer<typeof imageSequenceLoopModeSchema>;
export const IMAGE_SEQUENCE_LOOP_LABELS: Record<ImageSequenceLoopMode, string> = {
  once: '播放一次并保持',
  loop: '循环播放',
};

/**
 * 图片序列：多张帧图按绝对时间选帧。
 * 画布与锚点与 ImagePose 使用同一坐标系，保证姿态与序列切换时人物不跳位。
 */
export const imageSequenceSchema = z.object({
  sequenceId: sequenceIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  frames: z.array(sequenceFrameSchema).min(1).max(240),
  /** 序列帧率；与帧 duration 二选一，省略时用项目帧率。 */
  fps: z.number().positive().max(120).optional(),
  loopMode: imageSequenceLoopModeSchema.default('once'),
  /** 起止帧裁剪：起始帧索引（0 基，含该帧）。超出范围时运行时钳制到有效区间。 */
  trimStartFrame: z.number().int().min(0).max(10000).default(0),
  /** 起止帧裁剪：结束帧索引（0 基，含该帧）；null 表示到最后一帧。 */
  trimEndFrame: z.number().int().min(0).max(10000).nullable().default(null),
  /** 序列开始前的基准姿态（退出交互用：序列起始帧需等于交互保持姿态）。 */
  defaultPoseId: poseIdSchema.nullable().default(null),
  /** 播放一次结束后显式切换到的姿态；省略时保持最后一帧。 */
  endPoseId: poseIdSchema.nullable().default(null),
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  anchorX: z.number().min(0),
  anchorY: z.number().min(0),
  anchorLabel: z.string().trim().min(1).max(40).default('待校准'),
  semantics: z.array(semanticActionSchema).max(8).default([]),
});
export type ImageSequence = z.infer<typeof imageSequenceSchema>;

export const INTERACTION_Z_RELATIONS = ['front', 'behind', 'between'] as const;
export const interactionZRelationSchema = z.enum(INTERACTION_Z_RELATIONS);
export type InteractionZRelation = z.infer<typeof interactionZRelationSchema>;
export const INTERACTION_Z_RELATION_LABELS: Record<InteractionZRelation, string> = {
  front: '人物在对象前方',
  behind: '人物在对象后方',
  between: '夹在对象中层（需对象前景遮挡层）',
};

/**
 * 人物侧交互适配（PRD 7.2）：同一个对象锚点可分别由图片模式与骨骼模式适配。
 * contactX/contactY 为归一化接触点（图片模式：姿态画布；骨骼模式：rig.base 画布）。
 */
export const interactionAdaptationSchema = z.object({
  adaptationId: adaptationIdSchema,
  name: z.string().trim().min(1).max(80),
  anchorRole: z.enum([
    'seat_center',
    'seat_front',
    'backrest_contact',
    'desk_surface',
    'pillow_center',
    'bed_surface',
    'hand_contact',
    'custom',
  ]),
  mode: characterModeSchema,
  /** 图片模式为 ImagePose；骨骼模式为 RigPose。保持姿态。 */
  poseId: poseIdSchema,
  sequenceId: sequenceIdSchema.nullable().default(null),
  contactX: z.number().min(0).max(1),
  contactY: z.number().min(0).max(1),
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
  rotation: z.number().finite().default(0),
  scaleMultiplier: z.number().positive().max(10).default(1),
  zRelation: interactionZRelationSchema.default('front'),
  semantics: z.array(semanticActionSchema).max(8).default([]),
});
export type InteractionAdaptation = z.infer<typeof interactionAdaptationSchema>;

// ───────────────────────────── 骨骼模式 ─────────────────────────────

export const rigBoneSchema = z.object({
  boneId: boneIdSchema,
  name: z.string().trim().min(1).max(80),
  parentId: boneIdSchema.nullable().default(null),
  /** 相对父骨骼（无父则为 rig 空间）的局部变换。 */
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  rotation: z.number().finite().default(0),
  scaleX: z.number().finite().default(1),
  scaleY: z.number().finite().default(1),
});
export type RigBone = z.infer<typeof rigBoneSchema>;

export const rigLayerRoleSchema = z.enum(['body', 'head', 'face', 'arm', 'leg', 'mouth', 'other']);
export type RigLayerRole = z.infer<typeof rigLayerRoleSchema>;
export const RIG_LAYER_ROLE_LABELS: Record<RigLayerRole, string> = {
  body: '身体',
  head: '头部',
  face: '面部',
  arm: '手臂',
  leg: '腿部',
  mouth: '嘴型',
  other: '其他',
};

/** rig 图层：x/y 为图层中心点（rig 空间，rest 状态）；绑定到一根骨骼后随其运动。 */
export const rigLayerSchema = z.object({
  layerId: layerIdSchema,
  name: z.string().trim().min(1).max(80),
  file: assetFileRefPathSchema,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  x: z.number().finite(),
  y: z.number().finite(),
  rotation: z.number().finite().default(0),
  scaleX: z.number().finite().default(1),
  scaleY: z.number().finite().default(1),
  boneId: boneIdSchema.nullable().default(null),
  zIndex: z.number().int().default(0),
  visible: z.boolean().default(true),
  role: rigLayerRoleSchema.default('body'),
  /** 嘴型层：按当前嘴型状态显示对应层；非嘴型层保持 null。 */
  mouthSlot: z.enum(['closed', 'open_small', 'open_large']).nullable().default(null),
});
export type RigLayer = z.infer<typeof rigLayerSchema>;

export const rigPoseOverrideSchema = z.object({
  boneId: boneIdSchema,
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  scaleX: z.number().finite().optional(),
  scaleY: z.number().finite().optional(),
});
export type RigPoseOverride = z.infer<typeof rigPoseOverrideSchema>;

/** RigPose：仅保存相对骨骼 rest 的局部变换覆盖与图层显隐，不是整套 rig。 */
export const rigPoseSchema = z.object({
  poseId: poseIdSchema,
  name: z.string().trim().min(1).max(80),
  categoryId: z.string().min(1).max(40).default('standing'),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  overrides: z.array(rigPoseOverrideSchema).max(400).default([]),
  layerVisibility: z.record(layerIdSchema, z.boolean()).default({}),
  semantics: z.array(semanticActionSchema).max(8).default([]),
});
export type RigPose = z.infer<typeof rigPoseSchema>;

export const MOTION_TARGET_TYPES = ['bone', 'layer'] as const;
export const motionTargetTypeSchema = z.enum(MOTION_TARGET_TYPES);
export type MotionTargetType = z.infer<typeof motionTargetTypeSchema>;

export const BONE_PROPERTIES = ['x', 'y', 'rotation', 'scaleX', 'scaleY'] as const;
export const LAYER_PROPERTIES = ['x', 'y', 'rotation', 'scaleX', 'scaleY', 'opacity'] as const;
export const MOTION_PROPERTIES = ['x', 'y', 'rotation', 'scaleX', 'scaleY', 'opacity'] as const;
export const motionPropertySchema = z.enum(MOTION_PROPERTIES);
export type MotionProperty = z.infer<typeof motionPropertySchema>;
export const MOTION_PROPERTY_LABELS: Record<MotionProperty, string> = {
  x: 'X 位移',
  y: 'Y 位移',
  rotation: '旋转',
  scaleX: 'X 缩放',
  scaleY: 'Y 缩放',
  opacity: '透明度',
};

export const MOTION_EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const;
export const motionEasingSchema = z.enum(MOTION_EASINGS);
export type MotionEasing = z.infer<typeof motionEasingSchema>;
export const MOTION_EASING_LABELS: Record<MotionEasing, string> = {
  linear: '线性',
  easeIn: '缓入',
  easeOut: '缓出',
  easeInOut: '缓入缓出',
};

export const rigMotionKeyframeSchema = z
  .object({
    frame: z.number().int().min(0).max(100000),
    targetType: motionTargetTypeSchema.default('bone'),
    targetId: stableIdSchema,
    property: motionPropertySchema,
    value: z.number().finite(),
    easing: motionEasingSchema.default('linear'),
  })
  .superRefine((value, ctx) => {
    if (value.targetType === 'bone' && value.property === 'opacity') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['property'], message: '骨骼没有 opacity 通道。' });
    }
  });
export type RigMotionKeyframe = z.infer<typeof rigMotionKeyframeSchema>;

/**
 * RigMotion：从 RigPose 出发，对骨骼/图层属性打关键帧。
 * startPoseId / endPoseId 声明动作开始与结束时的姿态，供交互进入/退出兼容性校验。
 */
export const rigMotionSchema = z.object({
  motionId: motionIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  durationFrames: z.number().int().min(1).max(10000),
  loop: z.boolean().default(false),
  startPoseId: poseIdSchema.nullable().default(null),
  endPoseId: poseIdSchema.nullable().default(null),
  keyframes: z.array(rigMotionKeyframeSchema).max(3000).default([]),
  semantics: z.array(semanticActionSchema).max(8).default([]),
});
export type RigMotion = z.infer<typeof rigMotionSchema>;

export const imageProfileSchema = z
  .object({
    mouthType: imageMouthTypeSchema.default('none'),
    categories: z.array(poseCategorySchema).max(40).default(DEFAULT_POSE_CATEGORIES),
    defaultPoseId: poseIdSchema.nullable().default(null),
    poses: z.array(imagePoseSchema).max(120).default([]),
    sequences: z.array(imageSequenceSchema).max(120).default([]),
    adaptations: z.array(interactionAdaptationSchema).max(60).default([]),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    const add = (id: string, kind: string): void => {
      if (seen.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message: `${kind} 稳定 ID 重复：${id}` });
      }
      seen.add(id);
    };
    for (const pose of value.poses) add(pose.poseId, '图片姿态');
    for (const seq of value.sequences) add(seq.sequenceId, '图片序列');
    for (const item of value.adaptations) add(item.adaptationId, '图片交互适配');
  });
export type ImageProfile = z.infer<typeof imageProfileSchema>;

/** 骨骼模式统一画布：contact 归一化与实例锚点都基于该逻辑框。 */
export const rigBaseSchema = z.object({
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
  anchorX: z.number().finite(),
  anchorY: z.number().finite(),
});
export type RigBase = z.infer<typeof rigBaseSchema>;

export const rigProfileSchema = z
  .object({
    base: rigBaseSchema,
    defaultPoseId: poseIdSchema.nullable().default(null),
    bones: z.array(rigBoneSchema).max(200).default([]),
    layers: z.array(rigLayerSchema).max(300).default([]),
    poses: z.array(rigPoseSchema).max(120).default([]),
    motions: z.array(rigMotionSchema).max(120).default([]),
    adaptations: z.array(interactionAdaptationSchema).max(60).default([]),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    const add = (id: string, kind: string): void => {
      if (seen.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message: `${kind} 稳定 ID 重复：${id}` });
      }
      seen.add(id);
    };
    for (const bone of value.bones) add(bone.boneId, '骨骼');
    for (const layer of value.layers) add(layer.layerId, '图层');
    for (const pose of value.poses) add(pose.poseId, '骨骼姿态');
    for (const motion of value.motions) add(motion.motionId, '骨骼动作');
    for (const item of value.adaptations) add(item.adaptationId, '骨骼交互适配');
  });
export type RigProfile = z.infer<typeof rigProfileSchema>;

export const characterAssetSchema = z
  .object({
    assetId: stableIdSchema,
    kind: z.literal('character'),
    groupId: stableIdSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    tags: z.array(z.string().max(40)).max(20).default([]),
    defaultAnimationMode: characterModeSchema.default('image'),
    cover: z.union([z.literal(''), assetFileRefPathSchema]).default(''),
    image: imageProfileSchema.optional(),
    rig: rigProfileSchema.optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .superRefine((value, ctx) => {
    const check = (profile: ImageProfile | RigProfile | undefined, label: string): void => {
      if (!profile) return;
      const ids = new Set<string>();
      for (const item of profile.adaptations) {
        if (ids.has(item.adaptationId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [],
            message: `${label}交互适配 ID 重复：${item.adaptationId}`,
          });
        }
        ids.add(item.adaptationId);
      }
    };
    check(value.image, '图片模式');
    check(value.rig, '骨骼模式');
  });
export type CharacterAsset = z.infer<typeof characterAssetSchema>;

/** 新建人物素材时的默认图片模式配置（空白但合法）。 */
export function createDefaultImageProfile(): ImageProfile {
  return imageProfileSchema.parse({});
}

/** 新建骨骼模式配置的默认画布：1080×1920 逻辑画布中的常见人物站姿占位。 */
export function createDefaultRigProfile(): RigProfile {
  return rigProfileSchema.parse({
    base: { width: 600, height: 1000, anchorX: 300, anchorY: 1000 },
    bones: [
      { boneId: 'root', name: '根骨骼', parentId: null, x: 300, y: 1000 },
      { boneId: 'torso', name: '躯干', parentId: 'root', x: 0, y: -260 },
      { boneId: 'head', name: '头部', parentId: 'torso', x: 0, y: -280 },
    ],
  });
}

export function findImagePose(profile: ImageProfile | undefined, poseId: string | null | undefined): ImagePose | null {
  if (!profile || !poseId) return null;
  return profile.poses.find((pose) => pose.poseId === poseId) ?? null;
}

export function findImageSequence(profile: ImageProfile | undefined, sequenceId: string | null | undefined): ImageSequence | null {
  if (!profile || !sequenceId) return null;
  return profile.sequences.find((seq) => seq.sequenceId === sequenceId) ?? null;
}

export function findRigPose(profile: RigProfile | undefined, poseId: string | null | undefined): RigPose | null {
  if (!profile || !poseId) return null;
  return profile.poses.find((pose) => pose.poseId === poseId) ?? null;
}

export function findRigMotion(profile: RigProfile | undefined, motionId: string | null | undefined): RigMotion | null {
  if (!profile || !motionId) return null;
  return profile.motions.find((motion) => motion.motionId === motionId) ?? null;
}
