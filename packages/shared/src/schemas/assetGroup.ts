import { z } from 'zod';
import { assetUsageSchema } from './assetLibrary';

/**
 * V1.2.2 素材组体系（PRD 9 / 13.1 / 23 / 24）。
 *
 * 用户层面只存在「素材组」：组独立于项目，一个组可含人物/场景/道具，
 * 一个项目通过稳定 groupId 关联多个组，同一组可被多个项目复用。
 * 底层仍复用 V1.2 的物理素材库（内部兼容层），因此素材记录用可选 groupId
 * 标记归属，不搬动任何图片、描述符、版本快照与姿态数据。
 */

export const groupIdSchema = z.string().min(1).max(80);
const groupNameSchema = z.string().trim().min(1).max(80);
const descriptionSchema = z.string().max(500).default('');

export const assetGroupSchema = z.object({
  /** 系统生成的稳定唯一 ID，改名/排序都不改变它。 */
  groupId: groupIdSchema,
  name: groupNameSchema,
  description: descriptionSchema,
  cover: z.string().max(300).default(''),
  sortOrder: z.number().int().nonnegative().default(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** 迁移产生的默认组：承载旧全局素材，不允许删除。 */
  isDefault: z.boolean().default(false),
  /** 旧项目独立素材迁移成的专属组，记录来源项目便于稳定复用。 */
  originProjectId: z.string().uuid().optional(),
});
export type AssetGroup = z.infer<typeof assetGroupSchema>;

export const assetGroupIndexSchema = z
  .object({
    version: z.literal(1),
    updatedAt: z.string().datetime(),
    groups: z.array(assetGroupSchema),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const group of value.groups) {
      if (seen.has(group.groupId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `素材组 ID 重复：${group.groupId}` });
      }
      seen.add(group.groupId);
    }
  });
export type AssetGroupIndex = z.infer<typeof assetGroupIndexSchema>;

/** <project>/group-references.json：项目只通过 groupId 建立引用，不复制素材。 */
export const projectGroupReferencesSchema = z.object({
  version: z.literal(1),
  groupIds: z.array(groupIdSchema),
});
export type ProjectGroupReferences = z.infer<typeof projectGroupReferencesSchema>;

/** 组内素材数量按真实记录统计；引用项目由 group-references.json 反查。 */
export const assetGroupSummarySchema = assetGroupSchema.extend({
  assetCount: z.number().int().nonnegative(),
  characterCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  propCount: z.number().int().nonnegative(),
  projectIds: z.array(z.string()),
  projectNames: z.array(z.string()),
});
export type AssetGroupSummary = z.infer<typeof assetGroupSummarySchema>;

export const assetGroupCreateRequestSchema = z.object({
  name: groupNameSchema,
  description: descriptionSchema.optional(),
  cover: z.string().max(300).optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});
export type AssetGroupCreateRequest = z.infer<typeof assetGroupCreateRequestSchema>;

export const assetGroupUpdateRequestSchema = z
  .object({
    name: groupNameSchema.optional(),
    description: descriptionSchema.optional(),
    cover: z.string().max(300).optional(),
    sortOrder: z.number().int().nonnegative().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段。' });
export type AssetGroupUpdateRequest = z.infer<typeof assetGroupUpdateRequestSchema>;

export const assetGroupCopyRequestSchema = z.object({
  name: groupNameSchema.optional(),
});
export type AssetGroupCopyRequest = z.infer<typeof assetGroupCopyRequestSchema>;

/** 项目关联/解除关联响应：已关联组与可关联组。 */
export const projectAssetGroupsResponseSchema = z.object({
  groups: z.array(assetGroupSummarySchema),
  available: z.array(assetGroupSummarySchema),
});
export type ProjectAssetGroupsResponse = z.infer<typeof projectAssetGroupsResponseSchema>;

/** 共享素材编辑前的影响范围（PRD 9.5）。 */
export const assetGroupImpactSchema = z.object({
  assetId: z.string().min(1).max(80),
  groupId: groupIdSchema.nullable(),
  groupName: z.string(),
  projectCount: z.number().int().nonnegative(),
  usages: z.array(assetUsageSchema),
});
export type AssetGroupImpact = z.infer<typeof assetGroupImpactSchema>;

/** 组删除/复制结果，含真实迁移或复制的素材数。 */
export const assetGroupMutationResultSchema = z.object({
  group: assetGroupSummarySchema,
  copiedAssets: z.number().int().nonnegative(),
  movedAssets: z.number().int().nonnegative(),
});
export type AssetGroupMutationResult = z.infer<typeof assetGroupMutationResultSchema>;

/** 幂等迁移报告（PRD 24：迁移失败可恢复）。 */
export const assetGroupMigrationReportSchema = z.object({
  version: z.literal(1),
  createdAt: z.string().datetime(),
  backupDir: z.string(),
  groupsCreated: z.number().int().nonnegative(),
  assetsTagged: z.number().int().nonnegative(),
  projectsLinked: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});
export type AssetGroupMigrationReport = z.infer<typeof assetGroupMigrationReportSchema>;
