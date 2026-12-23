import { z } from 'zod';
import { assetKindSchema } from './assetLibrary';
import { stableIdSchema } from './characterAsset';

/**
 * 素材组（PRD 10 / 13）：素材组织与迁移单位，不是项目副本。
 * 组内包含人物/场景/道具素材；复制素材组时所有内部稳定 ID 必须重建。
 */
export const groupIdSchema = stableIdSchema;

export const assetGroupSchema = z.object({
  groupId: groupIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  cover: z.string().max(300).default(''),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AssetGroup = z.infer<typeof assetGroupSchema>;

export const assetGroupIndexSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().datetime(),
  groups: z.array(assetGroupSchema),
});
export type AssetGroupIndex = z.infer<typeof assetGroupIndexSchema>;

export const assetGroupSummarySchema = assetGroupSchema.extend({
  assetCount: z.number().int().nonnegative(),
  characterCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  propCount: z.number().int().nonnegative(),
  projectIds: z.array(z.string().uuid()),
  projectNames: z.array(z.string()),
});
export type AssetGroupSummary = z.infer<typeof assetGroupSummarySchema>;

export const createAssetGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).optional(),
});
export type CreateAssetGroupRequest = z.infer<typeof createAssetGroupRequestSchema>;

export const updateAssetGroupRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(500).optional(),
    cover: z.string().max(300).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段。' });
export type UpdateAssetGroupRequest = z.infer<typeof updateAssetGroupRequestSchema>;

export const copyAssetGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
});
export type CopyAssetGroupRequest = z.infer<typeof copyAssetGroupRequestSchema>;

export const groupZipTransferSchema = z.object({
  filename: z.string().min(1).max(200),
  base64: z.string().min(1),
  summary: z.object({
    formatVersion: z.string(),
    groupName: z.string(),
    assetCount: z.number().int().nonnegative(),
    fileCount: z.number().int().nonnegative(),
    kinds: z.record(assetKindSchema, z.number().int().nonnegative()),
  }),
});
export type GroupZipTransfer = z.infer<typeof groupZipTransferSchema>;

export const assetGroupImportRequestSchema = z.object({
  filename: z.string().min(1).max(200),
  base64: z.string().min(1),
});
export type AssetGroupImportRequest = z.infer<typeof assetGroupImportRequestSchema>;

export const assetGroupImportResultSchema = z.object({
  group: assetGroupSummarySchema,
  assets: z.array(z.object({ assetId: stableIdSchema, kind: assetKindSchema, name: z.string() })),
});
export type AssetGroupImportResult = z.infer<typeof assetGroupImportResultSchema>;

export const assetGroupListResponseSchema = z.object({
  groups: z.array(assetGroupSummarySchema),
});
