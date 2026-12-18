import { z } from 'zod';
import { assetHealthSchema, assetRecordSchema } from './assetLibrary';

/**
 * V1.2 阶段三：场景素材编辑器的数据契约（PRD 7.1 - 7.4 / 15.2）。
 *
 * 场景描述符落盘为 <global-assets>/scene/<assetId>/scene.json，
 * 背景与道具图片同目录真实存放；画布上的一切坐标、尺寸、图层都是可保存的真实数据。
 *
 * 与工作台 V1.0 StageData 完全分离：本文件只描述「全局场景素材」，
 * 项目内引用场景后另存实例布局（PRD 7.4），阶段六接入，不改动旧动画数据。
 */

/** 背景适配方式（PRD 7.3）。stretch 必须经用户确认，禁止静默拉伸变形。 */
export const SCENE_FIT_MODES = ['contain', 'cover', 'stretch'] as const;
export const sceneFitModeSchema = z.enum(SCENE_FIT_MODES);
export type SceneFitMode = z.infer<typeof sceneFitModeSchema>;

export const SCENE_FIT_LABELS: Record<SceneFitMode, string> = {
  contain: '完整显示（contain）',
  cover: '填满裁切（cover）',
  stretch: '拉伸填满（stretch）',
};

export const SCENE_FIT_HINTS: Record<SceneFitMode, string> = {
  contain: '完整显示背景，不裁切，画布可能留白。',
  cover: '填满画布，允许裁切，默认模式。',
  stretch: '强制拉伸填满画布，可能造成明显变形，需确认后生效。',
};

const coordinateSchema = z.number().finite().min(-100000).max(100000);
const sizeSchema = z.number().positive().max(10000);

/** 相对场景目录的 POSIX 路径；空串表示尚未上传。 */
const sceneFileSchema = z.string().max(300).default('');

export const sceneBackgroundSchema = z.object({
  file: sceneFileSchema,
  /** 上传图片解析出的原始像素尺寸，用于适配计算与属性展示。 */
  naturalWidth: z.number().int().nonnegative().max(100000).default(0),
  naturalHeight: z.number().int().nonnegative().max(100000).default(0),
  x: coordinateSchema.default(0),
  y: coordinateSchema.default(0),
  width: sizeSchema.default(1080),
  height: sizeSchema.default(1920),
  scale: z.number().positive().max(10).default(1),
  fit: sceneFitModeSchema.default('cover'),
  stretchConfirmed: z.boolean().default(false),
});
export type SceneBackground = z.infer<typeof sceneBackgroundSchema>;

/** 场景内道具实例：从全局素材库添加或直接上传都会复制一份真实图片到场景目录。 */
export const scenePropSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  /** 来源全局素材 ID；直接上传的道具为空串。 */
  assetId: sceneFileSchema,
  /** 场景固定引用的全局道具版本（PRD 9.3）；阶段四主动同步新版本时更新。 */
  assetVersion: z.number().int().nonnegative().default(0),
  file: sceneFileSchema,
  x: coordinateSchema,
  y: coordinateSchema,
  width: sizeSchema,
  height: sizeSchema,
  rotation: z.number().finite().min(-360).max(360).default(0),
  zIndex: z.number().int().nonnegative().max(1000).default(0),
  visible: z.boolean().default(true),
});
export type SceneProp = z.infer<typeof scenePropSchema>;

/** 人物摆放辅助锚点：仅作画布参考，不参与导出。 */
export const sceneAnchorSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  x: coordinateSchema,
  y: coordinateSchema,
});
export type SceneAnchor = z.infer<typeof sceneAnchorSchema>;

export const sceneCanvasSchema = z.object({
  width: sizeSchema.default(1080),
  height: sizeSchema.default(1920),
});
export type SceneCanvas = z.infer<typeof sceneCanvasSchema>;

export const sceneEditorDescriptorSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  version: z.number().int().nonnegative().default(0),
  aspectRatio: z.string().min(1).max(20).default('9:16'),
  canvas: sceneCanvasSchema,
  background: sceneBackgroundSchema,
  props: z.array(scenePropSchema).default([]),
  anchors: z.array(sceneAnchorSchema).default([]),
  /** 封面文件（相对场景目录），空串时列表回退显示背景缩略图。 */
  cover: sceneFileSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SceneEditorDescriptor = z.infer<typeof sceneEditorDescriptorSchema>;

export const sceneEditorStateSchema = z.object({
  descriptor: sceneEditorDescriptorSchema,
  asset: assetRecordSchema,
  health: assetHealthSchema,
  missingFiles: z.array(z.string()),
});
export type SceneEditorState = z.infer<typeof sceneEditorStateSchema>;

export const sceneCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).optional(),
  category: z.string().min(1).max(40).optional(),
  width: sizeSchema.optional(),
  height: sizeSchema.optional(),
  aspectRatio: z.string().min(1).max(20).optional(),
  groupId: z.string().min(1).max(80).optional(),
});
export type SceneCreateRequest = z.infer<typeof sceneCreateRequestSchema>;

/** 上传 / 替换背景，或新增 / 替换某个道具的图片。 */
export const sceneEditorUploadRequestSchema = z.object({
  target: z.enum(['background', 'prop']),
  propId: z.string().min(1).max(80).optional(),
  filename: z.string().min(1).max(120),
  base64: z.string().min(1),
});
export type SceneEditorUploadRequest = z.infer<typeof sceneEditorUploadRequestSchema>;

/** 从全局素材库添加道具：服务端复制真实文件，不引用外部路径。 */
export const sceneAddPropRequestSchema = z.object({
  assetId: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80).optional(),
});
export type SceneAddPropRequest = z.infer<typeof sceneAddPropRequestSchema>;

export const sceneDeleteFileRequestSchema = z.object({
  target: z.enum(['background', 'prop']),
  propId: z.string().min(1).max(80).optional(),
});
export type SceneDeleteFileRequest = z.infer<typeof sceneDeleteFileRequestSchema>;

export function createEmptySceneDescriptor(input: {
  id: string;
  name: string;
  description?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  createdAt: string;
}): SceneEditorDescriptor {
  const width = input.width ?? 1080;
  const height = input.height ?? 1920;
  return sceneEditorDescriptorSchema.parse({
    id: input.id,
    name: input.name,
    description: input.description ?? '',
    version: 0,
    aspectRatio: input.aspectRatio ?? '9:16',
    canvas: { width, height },
    background: {
      file: '',
      naturalWidth: 0,
      naturalHeight: 0,
      x: 0,
      y: 0,
      width,
      height,
      scale: 1,
      fit: 'cover',
      stretchConfirmed: false,
    },
    props: [],
    anchors: [],
    cover: '',
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  });
}
