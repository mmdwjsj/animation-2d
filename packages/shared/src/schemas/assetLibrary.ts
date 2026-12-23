import { z } from 'zod';
import { assetFileRefPathSchema, stableIdSchema } from './characterAsset';

/**
 * 项目素材清单（PRD 10.1）：只是索引，不是素材副本。
 * - idempotent 同步：由素材组链接/组内新增资源自动补齐；
 * - disabledByUser：用户手动停用后，自动同步不得重新启用；
 * - 组内移除但项目仍在引用的资源 → status = missing，保留原引用；
 * - 新加入但尚未发布的资源 → status = needs_review。
 */
export const MATERIAL_KINDS = ['character', 'scene', 'prop'] as const;
export const materialKindSchema = z.enum(MATERIAL_KINDS);
export type MaterialKind = z.infer<typeof materialKindSchema>;

export const MATERIAL_STATUSES = ['ok', 'needs_review', 'missing'] as const;
export const materialStatusSchema = z.enum(MATERIAL_STATUSES);
export type MaterialStatus = z.infer<typeof materialStatusSchema>;
export const MATERIAL_STATUS_LABELS: Record<MaterialStatus, string> = {
  ok: '可用',
  needs_review: '待发布/待确认',
  missing: '缺失',
};

export const materialItemSchema = z.object({
  assetId: stableIdSchema,
  kind: materialKindSchema,
  name: z.string().trim().min(1).max(80),
  groupId: stableIdSchema.nullable().default(null),
  enabled: z.boolean().default(true),
  /** 手动停用标记：为 true 时自动同步永远不会重新启用该素材。 */
  disabledByUser: z.boolean().default(false),
  status: materialStatusSchema.default('ok'),
  note: z.string().max(300).default(''),
  addedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type MaterialItem = z.infer<typeof materialItemSchema>;

export const materialsManifestSchema = z.object({
  version: z.literal(1),
  projectId: z.string().uuid(),
  syncedAt: z.string().datetime(),
  items: z.array(materialItemSchema).max(2000),
});
export type MaterialsManifest = z.infer<typeof materialsManifestSchema>;

export const setMaterialEnabledRequestSchema = z.object({
  enabled: z.boolean(),
});
export type SetMaterialEnabledRequest = z.infer<typeof setMaterialEnabledRequestSchema>;

/** 统一可用性问题（PRD 12.5）。 */
export const AVAILABILITY_ISSUE_CODES = [
  'profile_missing',
  'image_missing',
  'pose_missing',
  'pose_disabled',
  'sequence_missing',
  'sequence_frame_missing',
  'rig_bone_missing',
  'rig_bone_cycle',
  'rig_layer_binding_invalid',
  'rig_pose_bone_missing',
  'rig_motion_target_missing',
  'interaction_object_missing',
  'interaction_anchor_missing',
  'interaction_adaptation_missing',
  'interaction_pose_missing',
  'clip_resource_missing',
  'clip_mode_mismatch',
  'clip_pose_overlap',
  'motion_overlap',
  'motion_channel_conflict',
  'interaction_overlap',
  'enter_pose_incompatible',
  'exit_pose_incompatible',
  'occlusion_layer_missing',
  'material_missing',
  'material_unpublished',
  'version_missing',
  'snapshot_incomplete',
] as const;
export const availabilityIssueCodeSchema = z.enum(AVAILABILITY_ISSUE_CODES);
export type AvailabilityIssueCode = z.infer<typeof availabilityIssueCodeSchema>;

export const availabilityIssueSchema = z.object({
  code: availabilityIssueCodeSchema,
  severity: z.enum(['error', 'warning']),
  message: z.string(),
  assetId: z.string().optional(),
  sceneId: z.string().optional(),
  clipId: z.string().optional(),
  clipIds: z.array(z.string()).optional(),
  characterInstanceId: z.string().optional(),
  interactionId: z.string().optional(),
  frame: z.number().int().optional(),
});
export type AvailabilityIssue = z.infer<typeof availabilityIssueSchema>;

/** 素材库（已发布版本索引，PRD 9.1）。 */
export const assetKindSchema = z.enum(['character', 'scene', 'prop']);
export type AssetKind = z.infer<typeof assetKindSchema>;
export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  character: '人物',
  scene: '场景',
  prop: '道具',
};

export const assetVersionRefSchema = z.object({
  versionNumber: z.number().int().positive(),
  versionId: z.string().min(1).max(80),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string().datetime(),
  note: z.string().max(300).default(''),
});
export type AssetVersionRef = z.infer<typeof assetVersionRefSchema>;

export const assetRecordSchema = z.object({
  assetId: stableIdSchema,
  kind: assetKindSchema,
  groupId: stableIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  tags: z.array(z.string().max(40)).max(20).default([]),
  /** 最新已发布版本号；0 表示尚未发布（仅工作副本）。 */
  currentVersion: z.number().int().min(0).default(0),
  publishedHash: z.string().regex(/^[0-9a-f]{64}$/).nullable().default(null),
  draftUpdatedAt: z.string().datetime().nullable().default(null),
  versions: z.array(assetVersionRefSchema).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AssetRecord = z.infer<typeof assetRecordSchema>;

export const assetLibraryIndexSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().datetime(),
  assets: z.array(assetRecordSchema),
});

export const assetFileEntrySchema = z.object({
  path: assetFileRefPathSchema,
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  mime: z.string().min(1).max(80),
  width: z.number().int().positive().max(20000).optional(),
  height: z.number().int().positive().max(20000).optional(),
});
export type AssetFileEntry = z.infer<typeof assetFileEntrySchema>;

/** 已发布版本清单：不可变快照，引用内容哈希（PRD 9.1 / 9.2）。 */
export const assetVersionManifestSchema = z.object({
  assetId: stableIdSchema,
  kind: assetKindSchema,
  groupId: stableIdSchema,
  versionNumber: z.number().int().positive(),
  versionId: z.string().min(1).max(80),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string().datetime(),
  note: z.string().max(300).default(''),
  descriptor: z.unknown(),
  files: z.array(assetFileEntrySchema).min(1),
});
export type AssetVersionManifestBase = {
  assetId: string;
  kind: AssetKind;
  groupId: string;
  versionNumber: number;
  versionId: string;
  contentHash: string;
  createdAt: string;
  note: string;
  descriptor: unknown;
  files: AssetFileEntry[];
};

/** 工作区中资源的可编辑状态（工作副本）。 */
export const assetDetailSchema = z.object({
  record: assetRecordSchema,
  descriptor: z.unknown(),
  draftFiles: z.array(
    z.object({
      path: assetFileRefPathSchema,
      size: z.number().int().nonnegative(),
      mime: z.string(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
    }),
  ),
  /** working 表示草稿有未发布修改；published 表示与最新发布版本一致。 */
  published: z.boolean(),
  groupName: z.string(),
});
export type AssetDetail = z.infer<typeof assetDetailSchema>;

export const createAssetRequestSchema = z.object({
  kind: assetKindSchema,
  name: z.string().trim().min(1).max(80),
  groupId: stableIdSchema,
  description: z.string().max(500).optional(),
});
export type CreateAssetRequest = z.infer<typeof createAssetRequestSchema>;

export const saveAssetRequestSchema = z.object({
  descriptor: z.unknown(),
});
export type SaveAssetRequest = z.infer<typeof saveAssetRequestSchema>;

export const publishAssetRequestSchema = z.object({
  note: z.string().max(300).optional(),
});
export type PublishAssetRequest = z.infer<typeof publishAssetRequestSchema>;

export const uploadAssetFileRequestSchema = z.object({
  filename: z.string().min(1).max(200),
  base64: z.string().min(1),
});
export type UploadAssetFileRequest = z.infer<typeof uploadAssetFileRequestSchema>;

export const uploadedAssetFileSchema = z.object({
  path: assetFileRefPathSchema,
  size: z.number().int().nonnegative(),
  mime: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type UploadedAssetFile = z.infer<typeof uploadedAssetFileSchema>;

export const libraryAssetListResponseSchema = z.object({
  assets: z.array(assetRecordSchema),
});

export const publishAssetResponseSchema = z.object({
  record: assetRecordSchema,
  unchanged: z.boolean(),
});

/** 版本解析结果（工作区加载用，不含文件内容）。 */
export const resolvedAssetSchema = z.object({
  assetId: stableIdSchema,
  kind: z.enum(['character', 'scene', 'prop']),
  versionNumber: z.number().int().positive(),
  versionId: z.string(),
  contentHash: z.string(),
  descriptor: z.unknown(),
});
export type ResolvedAsset = z.infer<typeof resolvedAssetSchema>;
