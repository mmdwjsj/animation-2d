import { z } from 'zod';
import { assetHealthSchema, assetRecordSchema } from './assetLibrary';

/**
 * V1.2 阶段四：道具素材编辑器的数据契约（PRD 8 / 10.1 / 13.2 / 15.2）。
 *
 * 道具使用完整图片模式，描述符落盘为 <global-assets>/prop/<assetId>/prop.json，
 * 主图与封面图同目录真实存放；名称、分类、默认宽高、锚点、默认图层都来自真实持久化数据。
 *
 * 跨场景复用：场景描述符内道具实例保留来源 assetId 与固定版本，
 * 同一全局道具可以加入任意多个场景；编辑全局道具不会自动覆盖已有场景，
 * 由用户主动执行「同步新版本」才更新场景内的图片副本（PRD 9.3 / 9.4 / 9.5）。
 */

export const PROP_FILE_TARGETS = ['image', 'cover'] as const;
export const propFileTargetSchema = z.enum(PROP_FILE_TARGETS);
export type PropFileTarget = z.infer<typeof propFileTargetSchema>;

export const PROP_FILE_TARGET_LABELS: Record<PropFileTarget, string> = {
  image: '道具图片',
  cover: '封面图片',
};

const nameSchema = z.string().trim().min(1).max(80);
const descriptionSchema = z.string().max(500).default('');
const filePathSchema = z.string().max(300).default('');
const sizeSchema = z.number().int().positive().max(10000);

export const propImageSchema = z.object({
  file: filePathSchema,
  /** 上传时由真实图片解析出的原始像素尺寸。 */
  naturalWidth: z.number().int().nonnegative().max(100000).default(0),
  naturalHeight: z.number().int().nonnegative().max(100000).default(0),
});
export type PropImage = z.infer<typeof propImageSchema>;

export const propEditorDescriptorSchema = z.object({
  id: z.string().min(1).max(80),
  name: nameSchema,
  description: descriptionSchema,
  category: z.string().min(1).max(40).default('未分类'),
  version: z.number().int().nonnegative().default(0),
  image: propImageSchema,
  /** 可选封面：未上传时列表回退显示道具主图。 */
  cover: propImageSchema,
  defaultWidth: sizeSchema.default(320),
  defaultHeight: sizeSchema.default(180),
  anchorX: z.number().min(0).max(1).default(0.5),
  anchorY: z.number().min(0).max(1).default(1),
  defaultZIndex: z.number().int().nonnegative().max(1000).default(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PropEditorDescriptor = z.infer<typeof propEditorDescriptorSchema>;

/** 该全局道具被哪些场景复用；outdated 表示场景固定版本落后于当前版本。 */
export const propSceneUsageSchema = z.object({
  sceneId: z.string().min(1).max(80),
  sceneName: z.string().min(1).max(80),
  /** 场景内的道具实例 ID 列表（同一场景可摆放多个同类道具）。 */
  instances: z.array(z.string().min(1).max(120)),
  /** 场景内实例固定的道具版本。 */
  version: z.number().int().nonnegative(),
  outdated: z.boolean(),
});
export type PropSceneUsage = z.infer<typeof propSceneUsageSchema>;

export const propEditorStateSchema = z.object({
  descriptor: propEditorDescriptorSchema,
  asset: assetRecordSchema,
  health: assetHealthSchema,
  missingFiles: z.array(z.string()),
  usages: z.array(propSceneUsageSchema),
});
export type PropEditorState = z.infer<typeof propEditorStateSchema>;

export const propCreateRequestSchema = z.object({
  name: nameSchema,
  description: descriptionSchema.optional(),
  category: z.string().min(1).max(40).optional(),
  width: sizeSchema.optional(),
  height: sizeSchema.optional(),
  anchorX: z.number().min(0).max(1).optional(),
  anchorY: z.number().min(0).max(1).optional(),
  defaultZIndex: z.number().int().nonnegative().max(1000).optional(),
  groupId: z.string().min(1).max(80).optional(),
});
export type PropCreateRequest = z.infer<typeof propCreateRequestSchema>;

export const propEditorUploadRequestSchema = z.object({
  target: propFileTargetSchema,
  filename: z.string().min(1).max(120),
  base64: z.string().min(1),
});
export type PropEditorUploadRequest = z.infer<typeof propEditorUploadRequestSchema>;

export const propDeleteFileRequestSchema = z.object({
  target: propFileTargetSchema,
});
export type PropDeleteFileRequest = z.infer<typeof propDeleteFileRequestSchema>;

/** 主动把当前版本应用到指定场景；不传 sceneIds 时应用到全部过时场景。 */
export const propSyncRequestSchema = z.object({
  sceneIds: z.array(z.string().min(1).max(80)).max(200).optional(),
});
export type PropSyncRequest = z.infer<typeof propSyncRequestSchema>;

export const propSyncResultSchema = z.object({
  syncedScenes: z.array(z.string()),
  skippedScenes: z.array(z.string()),
  version: z.number().int().nonnegative(),
});
export type PropSyncResult = z.infer<typeof propSyncResultSchema>;

export function createEmptyPropDescriptor(input: {
  id: string;
  name: string;
  description?: string;
  category?: string;
  width?: number;
  height?: number;
  anchorX?: number;
  anchorY?: number;
  defaultZIndex?: number;
  createdAt: string;
}): PropEditorDescriptor {
  return propEditorDescriptorSchema.parse({
    id: input.id,
    name: input.name,
    description: input.description ?? '',
    category: input.category ?? '未分类',
    version: 0,
    image: { file: '', naturalWidth: 0, naturalHeight: 0 },
    cover: { file: '', naturalWidth: 0, naturalHeight: 0 },
    defaultWidth: input.width ?? 320,
    defaultHeight: input.height ?? 180,
    anchorX: input.anchorX ?? 0.5,
    anchorY: input.anchorY ?? 1,
    defaultZIndex: input.defaultZIndex ?? 0,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  });
}
