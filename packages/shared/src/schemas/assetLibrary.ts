import { z } from 'zod';
import { assetKindSchema } from './asset';

/**
 * V1.2 阶段一：素材数据基础（PRD 9 / 12 / 13 节）。
 *
 * 与 V1.0 只读素材索引（schemas/asset.ts）并存：
 * - assetSchema / assetIndexSchema 继续服务旧 /api/assets 与 AssetService，不改不删。
 * - 本文件定义可写的「全局素材库 / 项目素材库」记录、版本、引用关系和迁移结果。
 *
 * 关键约定：素材记录只保存元数据与相对路径，图片文件一律落在文件系统；
 * 状态（缺失 / 损坏）由文件系统实时检查得出，不落盘为静态假状态。
 */

export const ASSET_SOURCE_TYPES = ['global', 'project'] as const;
export const assetSourceTypeSchema = z.enum(ASSET_SOURCE_TYPES);
export type AssetSourceType = z.infer<typeof assetSourceTypeSchema>;

export const ASSET_SOURCE_TYPE_LABELS: Record<AssetSourceType, string> = {
  global: '全局',
  project: '项目',
};

/** V1.0 静态 SVG 素材、完整图片模式、分层素材模式。后两种由 V1.2 阶段二实现编辑器。 */
export const ASSET_MODES = ['svg', 'full_image', 'layered'] as const;
export const assetModeSchema = z.enum(ASSET_MODES);
export type AssetMode = z.infer<typeof assetModeSchema>;

export const ASSET_MODE_LABELS: Record<AssetMode, string> = {
  svg: '静态图片',
  full_image: '完整图片',
  layered: '分层素材',
};

/** 素材健康状态（PRD 6.5），由真实文件检查结果计算，不写入索引文件。 */
export const ASSET_HEALTH_VALUES = ['complete', 'partial', 'unconfigured', 'file_error'] as const;
export const assetHealthSchema = z.enum(ASSET_HEALTH_VALUES);
export type AssetHealth = z.infer<typeof assetHealthSchema>;

export const ASSET_HEALTH_LABELS: Record<AssetHealth, string> = {
  complete: '完整',
  partial: '部分缺失',
  unconfigured: '未配置',
  file_error: '文件错误',
};

const assetNameSchema = z.string().trim().min(1).max(80);
const descriptionSchema = z.string().max(500).default('');

/**
 * file 为相对素材库根（global-assets/ 或 <project>/assets/）的 POSIX 路径。
 * 允许空串表示「已创建草稿但尚未上传素材」；非空时的路径安全校验集中在服务端
 * assertSafeRelativePath，避免正则与运行时规则漂移。
 */
const assetFileSchema = z.string().max(300).default('');

/** 每次更新全局素材都会留下一个版本条目，项目引用固定版本（PRD 9.3 / 12）。 */
export const assetVersionEntrySchema = z.object({
  version: z.number().int().nonnegative(),
  file: assetFileSchema,
  updatedAt: z.string().datetime(),
  note: z.string().max(200).optional(),
});
export type AssetVersionEntry = z.infer<typeof assetVersionEntrySchema>;

/** 素材记录：assetId、version、sourceType、assetType(kind)、时间戳一应俱全。 */
export const assetRecordSchema = z.object({
  /** 稳定素材 ID，跨项目引用唯一键；复制素材会生成新的 assetId。 */
  id: z.string().min(1).max(80),
  name: assetNameSchema,
  kind: assetKindSchema,
  sourceType: assetSourceTypeSchema,
  /** 项目素材归属的项目 ID；全局素材不填。 */
  projectId: z.string().uuid().optional(),
  /** V1.2.2：逻辑素材组 ID；旧数据缺省由迁移补全，物理存储位置不变。 */
  groupId: z.string().min(1).max(80).optional(),
  /** 当前版本号，从 0 开始；全局素材更新时 +1。 */
  version: z.number().int().nonnegative().default(0),
  file: assetFileSchema,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  category: z.string().min(1).max(40).default('未分类'),
  anchorX: z.number().min(0).max(1).default(0.5),
  anchorY: z.number().min(0).max(1).default(1),
  mode: assetModeSchema.default('svg'),
  description: descriptionSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** 历史版本条目（不含当前版本），按 version 升序。 */
  versions: z.array(assetVersionEntrySchema).default([]),
});
export type AssetRecord = z.infer<typeof assetRecordSchema>;

export const assetLibraryIndexSchema = z
  .object({
    version: z.number().int().nonnegative().default(1),
    updatedAt: z.string().datetime(),
    assets: z.array(assetRecordSchema),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const asset of value.assets) {
      if (seen.has(asset.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `素材 ID 重复：${asset.id}`,
        });
      }
      seen.add(asset.id);
    }
  });
export type AssetLibraryIndex = z.infer<typeof assetLibraryIndexSchema>;

export function createEmptyLibraryIndex(now: string = new Date().toISOString()): AssetLibraryIndex {
  return assetLibraryIndexSchema.parse({ version: 1, updatedAt: now, assets: [] });
}

/**
 * 项目对素材的引用关系（PRD 9.3 / 11.3）。
 * 记录全局素材 ID、被固定的版本与项目内实例 ID；全局素材更新不得自动改变它。
 */
export const assetReferenceSchema = z.object({
  assetId: z.string().min(1).max(80),
  version: z.number().int().nonnegative(),
  sourceType: assetSourceTypeSchema,
  instances: z.array(z.string().min(1).max(120)).default([]),
});
export type AssetReference = z.infer<typeof assetReferenceSchema>;

/**
 * 与 V1.0 references.json { version, assets } 结构兼容：
 * 旧文件 assets: [] 可直接通过校验；无法识别的条目由服务层标记「待检查」而非丢弃。
 */
export const assetReferencesFileSchema = z.object({
  version: z.number().int().nonnegative().default(1),
  assets: z.array(z.unknown()),
});
export type AssetReferencesFile = z.infer<typeof assetReferencesFileSchema>;

export const assetHealthResultSchema = z.object({
  assetId: z.string().min(1).max(80),
  sourceType: assetSourceTypeSchema,
  health: assetHealthSchema,
  missingFiles: z.array(z.string()),
});
export type AssetHealthResult = z.infer<typeof assetHealthResultSchema>;

export const assetLibraryStatusSchema = z.object({
  total: z.number().int().nonnegative(),
  global: z.number().int().nonnegative(),
  project: z.number().int().nonnegative(),
  byKind: z.record(z.number().int().nonnegative()),
  health: z.array(assetHealthResultSchema),
});
export type AssetLibraryStatus = z.infer<typeof assetLibraryStatusSchema>;

export const assetCreateRequestSchema = z.object({
  name: assetNameSchema,
  kind: assetKindSchema,
  category: z.string().min(1).max(40).optional(),
  mode: assetModeSchema.optional(),
  description: descriptionSchema.optional(),
  width: z.number().int().positive().max(10000).optional(),
  height: z.number().int().positive().max(10000).optional(),
  anchorX: z.number().min(0).max(1).optional(),
  anchorY: z.number().min(0).max(1).optional(),
  /** V1.2.2：新建素材直接归属指定组；省略时由服务端的组解析器补全。 */
  groupId: z.string().min(1).max(80).optional(),
});
export type AssetCreateRequest = z.infer<typeof assetCreateRequestSchema>;

export const assetUpdateRequestSchema = z
  .object({
    name: assetNameSchema.optional(),
    category: z.string().min(1).max(40).optional(),
    description: descriptionSchema.optional(),
    mode: assetModeSchema.optional(),
    width: z.number().int().positive().max(10000).optional(),
    height: z.number().int().positive().max(10000).optional(),
    anchorX: z.number().min(0).max(1).optional(),
    anchorY: z.number().min(0).max(1).optional(),
    /** 由上传流程写入，不经普通编辑接口随意指定。 */
    file: assetFileSchema.optional(),
    /** 仅由「复制素材到另一个素材组」流程写入。 */
    groupId: z.string().min(1).max(80).optional(),
    note: z.string().max(200).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段。' });
export type AssetUpdateRequest = z.infer<typeof assetUpdateRequestSchema>;

export const assetCopyRequestSchema = z.object({
  target: assetSourceTypeSchema,
  projectId: z.string().uuid().optional(),
  name: assetNameSchema.optional(),
  /** V1.2.2：复制到另一个素材组，副本获得独立 assetId 与新组归属。 */
  groupId: z.string().min(1).max(80).optional(),
});
export type AssetCopyRequest = z.infer<typeof assetCopyRequestSchema>;

/** 引用查询返回：哪些项目用了该素材、固定了哪个版本。 */
export const assetUsageSchema = z.object({
  projectId: z.string().uuid(),
  projectName: z.string(),
  version: z.number().int().nonnegative(),
  instances: z.array(z.string()),
});
export type AssetUsage = z.infer<typeof assetUsageSchema>;

/** V1.0 数据迁移结果（PRD 13.3），落盘为 global-assets/migration.json。 */
export const assetMigrationReportSchema = z.object({
  version: z.literal(1),
  createdAt: z.string().datetime(),
  backupDir: z.string(),
  migratedAssets: z.number().int().nonnegative(),
  migratedProjects: z.number().int().nonnegative(),
  referencesWritten: z.number().int().nonnegative(),
  skipped: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type AssetMigrationReport = z.infer<typeof assetMigrationReportSchema>;

export const assetLibraryListResponseSchema = z.object({ data: z.array(assetRecordSchema) });
