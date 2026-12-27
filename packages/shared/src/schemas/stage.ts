import { z } from 'zod';
import { MAX_CHARACTERS_PER_SCENE, MAX_CLIPS_PER_SCENE, MAX_INTERACTIONS_PER_SCENE, MAX_SCENES_PER_STAGE, MAX_SCENE_TRANSITION_FRAMES, MAX_STAGE_OBJECTS } from '../constants';
import { characterModeSchema, interactionZRelationSchema, motionEasingSchema, poseIdSchema, sequenceIdSchema, stableIdSchema } from './characterAsset';
import { projectLanguageSchema } from './language';

/**
 * V1.2.3 PRD 8 节：统一时间轴 / 运行时模型。
 *
 * 场景内的对象实例、人物实例、Clip、Interaction 全部引用稳定 ID；
 * Clip 是时间轴上的统一单元：pose / sequence / rig_motion / interaction /
 * dialogue / subtitle / audio。渲染状态完全由 animation-core 按绝对帧计算。
 */

export const objectInstanceSchema = z.object({
  objectInstanceId: stableIdSchema,
  assetId: stableIdSchema,
  name: z.string().trim().min(1).max(80),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
  rotation: z.number().finite().default(0),
  /** 2.5D 伪深度（逻辑像素，正=靠近镜头/变大靠下/靠前，负=远离镜头）；由求值器确定性折算。 */
  depth: z.number().finite().default(0),
  /** 水平翻转（左右转身），围绕实例锚点镜像。 */
  flipX: z.boolean().default(false),
  zIndex: z.number().int().min(0).max(10000).default(10),
  visible: z.boolean().default(true),
});
export type ObjectInstance = z.infer<typeof objectInstanceSchema>;

export const characterInstanceSchema = z.object({
  characterInstanceId: stableIdSchema,
  characterId: stableIdSchema,
  name: z.string().trim().min(1).max(80),
  defaultAnimationMode: characterModeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  scale: z.number().positive().max(50).default(1),
  rotation: z.number().finite().default(0),
  /** 2.5D 伪深度（逻辑像素，正=靠近镜头/变大靠下/靠前，负=远离镜头）；由求值器确定性折算。 */
  depth: z.number().finite().default(0),
  /** 水平翻转（左右转身），围绕实例锚点镜像。 */
  flipX: z.boolean().default(false),
  zIndex: z.number().int().min(0).max(10000).default(20),
  visible: z.boolean().default(true),
  /** 角色级 TTS 默认引擎；未设置时按语言自动路由。 */
  providerId: z.string().max(80).optional(),
  voiceId: z.string().max(120).optional(),
  voiceByLanguage: z
    .object({
      zh: z.string().max(120).optional(),
      th: z.string().max(120).optional(),
      en: z.string().max(120).optional(),
    })
    .optional(),
  speed: z.number().min(0.5).max(2).optional(),
});
export type CharacterInstance = z.infer<typeof characterInstanceSchema>;

const clipBase = {
  clipId: stableIdSchema,
  startFrame: z.number().int().min(0).max(1000000),
  durationFrames: z.number().int().min(1).max(1000000),
};

/** 主姿态 Clip（基础状态）：图片模式 → ImagePose；骨骼模式 → RigPose（同名 poseId 空间）。 */
export const poseClipSchema = z.object({
  ...clipBase,
  type: z.literal('pose'),
  characterInstanceId: stableIdSchema,
  poseId: poseIdSchema,
  /** 姿态所在模式；省略时按角色实例默认模式解析。 */
  mode: characterModeSchema.optional(),
});
export type PoseClip = z.infer<typeof poseClipSchema>;

export const sequenceClipSchema = z.object({
  ...clipBase,
  type: z.literal('sequence'),
  characterInstanceId: stableIdSchema,
  sequenceId: sequenceIdSchema,
  speed: z.number().positive().max(8).default(1),
});
export type SequenceClip = z.infer<typeof sequenceClipSchema>;

export const rigMotionClipSchema = z.object({
  ...clipBase,
  type: z.literal('rig_motion'),
  characterInstanceId: stableIdSchema,
  motionId: stableIdSchema,
  speed: z.number().positive().max(8).default(1),
  loop: z.boolean().optional(),
});
export type RigMotionClip = z.infer<typeof rigMotionClipSchema>;

export const TRANSFORM_TARGET_KINDS = ['character', 'object'] as const;
export const transformTargetKindSchema = z.enum(TRANSFORM_TARGET_KINDS);
export type TransformTargetKind = z.infer<typeof transformTargetKindSchema>;
export const TRANSFORM_TARGET_KIND_LABELS: Record<TransformTargetKind, string> = {
  character: '人物实例',
  object: '对象实例',
};

export const TRANSFORM_PROPERTIES = ['x', 'y', 'scale', 'rotation', 'depth'] as const;
export const transformPropertySchema = z.enum(TRANSFORM_PROPERTIES);
export type TransformProperty = z.infer<typeof transformPropertySchema>;
export const TRANSFORM_PROPERTY_LABELS: Record<TransformProperty, string> = {
  x: 'X 位移',
  y: 'Y 位移',
  scale: '缩放',
  rotation: '旋转',
  depth: '深度（正=近）',
};

/** 实例级变换关键帧：值为该属性的绝对目标值，未出现的属性沿用实例基础值。 */
export const transformKeyframeSchema = z
  .object({
    frame: z.number().int().min(0).max(100000),
    property: transformPropertySchema,
    value: z.number().finite(),
    easing: motionEasingSchema.default('linear'),
  })
  .superRefine((value, ctx) => {
    if (value.property === 'scale' && !(value.value > 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: '缩放关键帧的值必须大于 0。' });
    }
  });
export type TransformKeyframe = z.infer<typeof transformKeyframeSchema>;

/**
 * 变换 Clip：在 Clip 活跃区间内按关键帧覆盖人物实例或对象实例的 x / y / scale / rotation / depth。
 * depth 轨道经求值器 2.5D 深度折算后实现「由远到近 / 由近到远」的连续前后移动；Clip 结束后恢复实例基础值。
 */
export const transformClipSchema = z.object({
  ...clipBase,
  type: z.literal('transform'),
  targetKind: transformTargetKindSchema.default('character'),
  targetId: stableIdSchema,
  keyframes: z.array(transformKeyframeSchema).max(600).default([]),
});
export type TransformClip = z.infer<typeof transformClipSchema>;

export const interactionClipSchema = z.object({
  ...clipBase,
  type: z.literal('interaction'),
  characterInstanceId: stableIdSchema,
  interactionId: stableIdSchema,
});
export type InteractionClip = z.infer<typeof interactionClipSchema>;

export const dialogueClipSchema = z.object({
  ...clipBase,
  type: z.literal('dialogue'),
  /** null 表示旁白（不对应场景人物实例）。 */
  characterInstanceId: stableIdSchema.nullable().default(null),
  speakerName: z.string().max(80).default(''),
  text: z.string().min(1).max(2000),
  language: projectLanguageSchema.optional(),
  audioAssetId: z.string().max(120).optional(),
  /** 说话时的基础姿态（由剧本匹配或用户显式指定）。 */
  poseId: poseIdSchema.nullable().optional(),
  providerId: z.string().max(80).optional(),
  voiceId: z.string().max(120).optional(),
  manuallyTimed: z.boolean().default(false),
});
export type DialogueClip = z.infer<typeof dialogueClipSchema>;

export const subtitleClipSchema = z.object({
  ...clipBase,
  type: z.literal('subtitle'),
  text: z.string().min(1).max(2000),
});
export type SubtitleClip = z.infer<typeof subtitleClipSchema>;

export const audioClipSchema = z.object({
  ...clipBase,
  type: z.literal('audio'),
  audioAssetId: z.string().min(1).max(120),
  name: z.string().max(80).default(''),
  volume: z.number().min(0).max(2).default(1),
});
export type AudioClip = z.infer<typeof audioClipSchema>;

export const clipSchema = z.discriminatedUnion('type', [
  poseClipSchema,
  sequenceClipSchema,
  rigMotionClipSchema,
  transformClipSchema,
  interactionClipSchema,
  dialogueClipSchema,
  subtitleClipSchema,
  audioClipSchema,
]);
export type StageClip = z.infer<typeof clipSchema>;
export type ClipType = StageClip['type'];
export const CLIP_TYPE_LABELS: Record<ClipType, string> = {
  pose: '姿态',
  sequence: '图片序列',
  rig_motion: '骨骼动作',
  transform: '变换',
  interaction: '交互',
  dialogue: '对白',
  subtitle: '字幕',
  audio: '音频',
};

/**
 * 场景级 Interaction 实例（PRD 7 / 8）：绑定 characterInstanceId 与 objectInstanceId，
 * 锚点通过稳定 anchorId 指向对象素材的锚点；contact/offset 等可在项目内调整。
 */
export const interactionInstanceSchema = z.object({
  interactionId: stableIdSchema,
  characterInstanceId: stableIdSchema,
  objectInstanceId: stableIdSchema,
  mode: characterModeSchema,
  objectAnchorId: stableIdSchema.nullable().default(null),
  anchorRole: z
    .enum(['seat_center', 'seat_front', 'backrest_contact', 'desk_surface', 'pillow_center', 'bed_surface', 'hand_contact', 'custom'])
    .default('custom'),
  holdPoseId: poseIdSchema,
  holdSequenceId: sequenceIdSchema.nullable().default(null),
  contactX: z.number().min(0).max(1),
  contactY: z.number().min(0).max(1),
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
  rotation: z.number().finite().default(0),
  scaleMultiplier: z.number().positive().max(10).default(1),
  zRelation: interactionZRelationSchema.default('front'),
});
export type InteractionInstance = z.infer<typeof interactionInstanceSchema>;

export const sceneTransitionSchema = z.object({
  type: z.literal('fade'),
  durationFrames: z.number().int().min(1).max(MAX_SCENE_TRANSITION_FRAMES),
});
export type SceneTransition = z.infer<typeof sceneTransitionSchema>;

export const stageSceneSchema = z.object({
  sceneId: stableIdSchema,
  name: z.string().trim().min(1).max(80),
  backgroundAssetId: stableIdSchema.nullable().default(null),
  objects: z.array(objectInstanceSchema).max(MAX_STAGE_OBJECTS).default([]),
  characters: z.array(characterInstanceSchema).max(MAX_CHARACTERS_PER_SCENE).default([]),
  clips: z.array(clipSchema).max(MAX_CLIPS_PER_SCENE).default([]),
  interactions: z.array(interactionInstanceSchema).max(MAX_INTERACTIONS_PER_SCENE).default([]),
  transition: sceneTransitionSchema.nullable().default(null),
});
export type StageScene = z.infer<typeof stageSceneSchema>;

export const projectStageSchema = z
  .object({
    version: z.literal(1),
    activeSceneId: z.string().nullable().default(null),
    scenes: z.array(stageSceneSchema).max(MAX_SCENES_PER_STAGE).default([]),
  })
  .superRefine((value, ctx) => {
    const sceneIds = new Set<string>();
    for (const scene of value.scenes) {
      if (sceneIds.has(scene.sceneId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scenes'], message: `场景 ID 重复：${scene.sceneId}` });
      }
      sceneIds.add(scene.sceneId);
      const ids = new Set<string>();
      const add = (id: string, kind: string): void => {
        if (ids.has(id)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scenes'], message: `场景「${scene.name}」内${kind} ID 重复：${id}` });
        }
        ids.add(id);
      };
      for (const object of scene.objects) add(object.objectInstanceId, '对象实例');
      for (const character of scene.characters) add(character.characterInstanceId, '人物实例');
      for (const clip of scene.clips) add(clip.clipId, 'Clip');
      for (const interaction of scene.interactions) add(interaction.interactionId, '交互');
    }
  });
export type ProjectStage = z.infer<typeof projectStageSchema>;

export function createEmptyStage(): ProjectStage {
  return { version: 1, activeSceneId: null, scenes: [] };
}

export function createEmptyScene(sceneId: string, name: string): StageScene {
  return {
    sceneId,
    name,
    backgroundAssetId: null,
    objects: [],
    characters: [],
    clips: [],
    interactions: [],
    transition: null,
  };
}
