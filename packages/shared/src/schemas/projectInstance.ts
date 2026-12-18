import { z } from 'zod';
import { POSTURE_VALUES } from '../constants';
import { assetKindSchema } from './asset';
import { assetHealthSchema, assetSourceTypeSchema } from './assetLibrary';
import { poseIdSchema } from './characterPose';

/**
 * V1.2 阶段六：工作台项目实例与资源选择器（PRD 9.2 - 9.5 / 11 / 15.3）。
 *
 * 关键边界：本文件只描述 V1.2 新增的「项目实例层」，落盘为
 * <project>/instances.json，与 V1.0 的 animation/animation.json 完全分离，
 * 因此旧项目的舞台布局、时间轴、TTS 与导出链路零改动（PRD 17 不推翻架构）。
 *
 * 项目实例固定引用全局素材的某个版本：全局素材更新创建新版本时，
 * instances.json 与 references.json 中的 assetVersion 不变，已有项目不受影响；
 * 只有用户主动执行「更新版本」才会把版本推进到当前版本。
 */

/** 工作台添加资源时的四种来源（PRD 9.2 / 11.2）。 */
export const PROJECT_RESOURCE_SOURCES = ['global', 'project', 'new', 'import'] as const;
export const projectResourceSourceSchema = z.enum(PROJECT_RESOURCE_SOURCES);
export type ProjectResourceSource = z.infer<typeof projectResourceSourceSchema>;

export const PROJECT_RESOURCE_SOURCE_LABELS: Record<ProjectResourceSource, string> = {
  global: '全局素材库',
  project: '项目素材库',
  new: '新建项目素材',
  import: '导入 ZIP 素材',
};

/** 场景实例内的道具副本：坐标 / 尺寸 / 图层 / 显示状态全部独立于原始素材。 */
export const projectScenePropSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  /** 相对场景目录的图片文件，创建实例时从全局场景描述符真实复制。 */
  file: z.string().max(300).default(''),
  assetId: z.string().max(80).default(''),
  assetVersion: z.number().int().nonnegative().default(0),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
  rotation: z.number().finite().min(-360).max(360).default(0),
  zIndex: z.number().int().nonnegative().max(1000).default(0),
  visible: z.boolean().default(true),
});
export type ProjectSceneProp = z.infer<typeof projectScenePropSchema>;

/** 场景实例独立布局（PRD 11.4）：背景、道具位置、人物摆放锚点与场景时间轴。 */
export const projectSceneLayoutSchema = z.object({
  backgroundAssetId: z.string().nullable().default(null),
  /** 背景适配方式，来自全局场景描述符，实例独立保存。 */
  backgroundFit: z.enum(['contain', 'cover', 'stretch']).default('cover'),
  props: z.array(projectScenePropSchema).default([]),
  anchors: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        name: z.string().trim().min(1).max(80),
        x: z.number().finite(),
        y: z.number().finite(),
      }),
    )
    .default([]),
  /** 场景时间轴：新实例为空，之后由工作台编辑写入，绝不伪造对白。 */
  timeline: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        text: z.string(),
        startFrame: z.number().int().nonnegative(),
        durationFrames: z.number().int().positive(),
      }),
    )
    .default([]),
});
export type ProjectSceneLayout = z.infer<typeof projectSceneLayoutSchema>;

export function createEmptySceneLayout(): ProjectSceneLayout {
  return projectSceneLayoutSchema.parse({});
}

/**
 * 项目实例：记录稳定 assetId、被固定的版本与项目内实例 ID（PRD 9.3 / 11.3）。
 * 坐标、姿态、缩放、图层、显示状态都是实例自己的数据，删除实例不触碰素材库。
 */
export const projectInstanceSchema = z.object({
  instanceId: z.string().min(1).max(120),
  assetId: z.string().min(1).max(80),
  assetVersion: z.number().int().nonnegative(),
  /** 素材来源：global 为跨项目复用的全局库，project 为项目内新建 / 导入的素材。 */
  sourceType: assetSourceTypeSchema,
  kind: assetKindSchema,
  name: z.string().trim().min(1).max(80),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
  rotation: z.number().finite().min(-360).max(360).default(0),
  /** V1.2 兼容字段：旧数据只有 standing / sitting。新数据以 poseId 为准。 */
  posture: z.enum(POSTURE_VALUES).default('standing'),
  /** V1.2.1：稳定姿态 ID，可指向人物姿态配置中的任意姿态（PRD 11.3）。 */
  poseId: poseIdSchema.optional(),
  zIndex: z.number().int().nonnegative().max(10000).default(0),
  visible: z.boolean().default(true),
  scale: z.number().positive().max(10).default(1),
  /** 仅场景实例：独立的背景布局、道具摆放、人物锚点与时间轴（PRD 11.4）。 */
  sceneLayout: projectSceneLayoutSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ProjectInstance = z.infer<typeof projectInstanceSchema>;

export const projectInstancesFileSchema = z
  .object({
    version: z.number().int().nonnegative().default(1),
    updatedAt: z.string().datetime(),
    instances: z.array(projectInstanceSchema).default([]),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const instance of value.instances) {
      if (seen.has(instance.instanceId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `项目实例 ID 重复：${instance.instanceId}`,
        });
      }
      seen.add(instance.instanceId);
    }
  });
export type ProjectInstancesFile = z.infer<typeof projectInstancesFileSchema>;

export function createEmptyInstancesFile(
  now: string = new Date().toISOString(),
): ProjectInstancesFile {
  return projectInstancesFileSchema.parse({ version: 1, updatedAt: now, instances: [] });
}

/** 旧实例（仅 posture）与新实例（poseId）统一读取入口，旧 posture 映射为同名 poseId。 */
export function poseIdOf(instance: ProjectInstance): string {
  return instance.poseId ?? instance.posture;
}

/** 添加资源请求：global / project 需要 assetId，new 需要名称。 */
export const projectResourceAddSchema = z
  .object({
    source: z.enum(['global', 'project', 'new']),
    kind: assetKindSchema,
    assetId: z.string().min(1).max(80).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    category: z.string().min(1).max(40).optional(),
    description: z.string().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.source !== 'new' && !value.assetId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请选择要添加的素材。' });
    }
    if (value.source === 'new' && !value.name) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '新建项目素材需要名称。' });
    }
  });
export type ProjectResourceAddRequest = z.infer<typeof projectResourceAddSchema>;

/** 实例属性编辑：只允许改实例自己的字段，不允许偷偷改固定版本。 */
export const projectInstanceUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().positive().max(10000).optional(),
    height: z.number().positive().max(10000).optional(),
    rotation: z.number().finite().min(-360).max(360).optional(),
    posture: z.enum(POSTURE_VALUES).optional(),
    poseId: poseIdSchema.optional(),
    zIndex: z.number().int().nonnegative().max(10000).optional(),
    visible: z.boolean().optional(),
    scale: z.number().positive().max(10).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段。' });
export type ProjectInstanceUpdateRequest = z.infer<typeof projectInstanceUpdateSchema>;

/** 资源选择器列表项：数据全部来自真实索引、引用关系与文件系统检查。 */
export const projectResourceItemSchema = z.object({
  assetId: z.string().min(1).max(80),
  name: z.string(),
  kind: assetKindSchema,
  sourceType: assetSourceTypeSchema,
  /** 素材当前版本。 */
  latestVersion: z.number().int().nonnegative(),
  /** 项目已固定的版本；未添加到本项目时为 null。 */
  fixedVersion: z.number().int().nonnegative().nullable(),
  /** 本项目已有的实例数量。 */
  instanceCount: z.number().int().nonnegative(),
  /** 固定版本落后于当前版本，可主动更新。 */
  outdated: z.boolean(),
  health: assetHealthSchema,
  /** 按当前版本读取真实预览图的相对 URL；无图片时为空串。 */
  previewUrl: z.string(),
  category: z.string(),
  /** V1.2.2：素材所属素材组，供工作台按组筛选。 */
  groupId: z.string().min(1).max(80).default(''),
});
export type ProjectResourceItem = z.infer<typeof projectResourceItemSchema>;

export const projectResourcesResponseSchema = z.object({
  items: z.array(projectResourceItemSchema),
  instances: z.array(projectInstanceSchema),
  unknownReferences: z.number().int().nonnegative(),
});
export type ProjectResourcesResponse = z.infer<typeof projectResourcesResponseSchema>;
