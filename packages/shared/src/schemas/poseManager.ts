import { z } from 'zod';
import { characterEditorStateSchema } from './characterEditor';
import { POSE_CATEGORY_TECHNICAL_LIMIT, POSE_TECHNICAL_LIMIT } from './characterPose';
import {
  characterPoseConfigSchema,
  poseCategorySchema,
  poseIdSchema,
} from './characterPose';

/**
 * V1.2.1 阶段二：人物姿态管理器的数据契约（PRD 6.5.3 / 6.5.8 / 18.3）。
 *
 * 姿态配置以描述符的 poses 为主数据源；这里的请求契约只描述「用户对姿态定义的操作」，
 * 素材上传/替换仍然走人物编辑器既有的节点通道（阶段三/四扩展为多姿态）。
 */

/** 姿态被引用的位置；删除姿态前必须逐项检查，避免产生悬空 poseId。 */
export const POSE_USAGE_SOURCES = ['instance', 'timeline', 'script'] as const;
export const poseUsageSourceSchema = z.enum(POSE_USAGE_SOURCES);
export type PoseUsageSource = z.infer<typeof poseUsageSourceSchema>;

export const POSE_USAGE_SOURCE_LABELS: Record<PoseUsageSource, string> = {
  instance: '项目实例',
  timeline: '时间轴 / 舞台事件',
  script: '剧本草稿事件',
};

export const poseUsageSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  source: poseUsageSourceSchema,
  detail: z.string(),
});
export type PoseUsage = z.infer<typeof poseUsageSchema>;

export const poseUsagesResponseSchema = z.object({
  usages: z.array(poseUsageSchema),
  /** timeline / script 引用无法通过确认删除自动替换，必须先由用户处理引用关系。 */
  blocking: z.boolean(),
});
export type PoseUsagesResponse = z.infer<typeof poseUsagesResponseSchema>;

/** 姿态管理器状态：真实配置 + 逐项缺失检查 + 技术安全上限提示。 */
export const poseManagerStateSchema = z.object({
  config: characterPoseConfigSchema,
  mode: z.enum(['full_image', 'layered']),
  missing: z.array(
    z.object({ poseId: z.string(), node: z.string(), label: z.string() }),
  ),
  poseLimit: z.number().int().positive().default(POSE_TECHNICAL_LIMIT),
  categoryLimit: z.number().int().positive().default(POSE_CATEGORY_TECHNICAL_LIMIT),
  /** standing / sitting 是兼容 V1.0/V1.2 的保留姿态，可停用但不可删除。 */
  protectedPoseIds: z.array(z.string()).default(['standing', 'sitting']),
});
export type PoseManagerState = z.infer<typeof poseManagerStateSchema>;

const anchorSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
const sizeSchema = z.object({
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
});

/** 新增姿态：可从六大类别模板选择，也可复制某个已有姿态的素材引用作为起点。 */
export const poseCreateSchema = z.object({
  /** 不填时由服务端生成稳定 ID（pose_<随机>）。 */
  id: poseIdSchema.optional(),
  name: z.string().trim().min(1).max(80),
  categoryId: poseIdSchema,
  description: z.string().max(500).optional(),
  anchor: anchorSchema.optional(),
  anchorLabel: z.string().min(1).max(40).optional(),
  defaultSize: sizeSchema.optional(),
  /** 复制素材引用：明确指定源姿态 ID 才复制，绝不自动拿其他姿态图片冒充。 */
  copyFrom: poseIdSchema.optional(),
});
export type PoseCreateRequest = z.infer<typeof poseCreateSchema>;

export const poseUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    categoryId: poseIdSchema.optional(),
    description: z.string().max(500).optional(),
    enabled: z.boolean().optional(),
    anchor: anchorSchema.optional(),
    anchorLabel: z.string().min(1).max(40).optional(),
    defaultSize: sizeSchema.optional(),
    sortOrder: z.number().int().nonnegative().max(10000).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的姿态字段。' });
export type PoseUpdateRequest = z.infer<typeof poseUpdateSchema>;

export const poseCopySchema = z.object({
  /** 复制后的显示名称；默认「<源名称> 副本」。 */
  name: z.string().trim().min(1).max(80).optional(),
  /** 复制后的稳定 ID；不填时自动生成。 */
  id: poseIdSchema.optional(),
  /** 是否同时复制素材引用（默认 true），复制后两者独立编辑。 */
  copyAssets: z.boolean().default(true),
});
export type PoseCopyRequest = z.infer<typeof poseCopySchema>;

/** 全量排序：必须包含当前所有姿态 ID，避免静默丢弃姿态。 */
export const poseReorderSchema = z.object({
  orderedIds: z.array(poseIdSchema).min(1),
});
export type PoseReorderRequest = z.infer<typeof poseReorderSchema>;

export const poseCategoryCreateSchema = poseCategorySchema.pick({
  id: true,
  name: true,
  description: true,
}).extend({ description: z.string().max(500).optional() });
export type PoseCategoryCreateRequest = z.infer<typeof poseCategoryCreateSchema>;

export const poseDefaultSchema = z.object({
  /** null 表示「使用第一个可用姿态」，由解析规则决定。 */
  poseId: poseIdSchema.nullable(),
});
export type PoseDefaultRequest = z.infer<typeof poseDefaultSchema>;

export const poseRemoveResultSchema = z.object({
  removedPoseId: z.string(),
  /** 确认删除后自动替换实例引用的记录；剧本/时间轴引用不允许强制删除。 */
  replacedInstances: z.array(poseUsageSchema),
  replacementPoseId: z.string().nullable(),
  /** 删除后的编辑器与姿态管理状态，供前端一次刷新。 */
  editor: characterEditorStateSchema,
  manager: poseManagerStateSchema,
});
export type PoseRemoveResult = z.infer<typeof poseRemoveResultSchema>;

/** 姿态写操作统一返回编辑器状态 + 姿态管理状态，避免前端多次往返。 */
export const poseMutationResponseSchema = z.object({
  editor: characterEditorStateSchema,
  manager: poseManagerStateSchema,
});
export type PoseMutationResponse = z.infer<typeof poseMutationResponseSchema>;
