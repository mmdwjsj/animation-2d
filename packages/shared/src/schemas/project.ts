import { z } from 'zod';
import { DEFAULT_PROJECT_LANGUAGE, PROJECT_DEFAULTS } from '../constants';
import { stableIdSchema } from './characterAsset';
import { projectLanguageSchema } from './language';

export const ASSET_VERSION_POLICIES = ['latest', 'fixed'] as const;
export const assetVersionPolicySchema = z.enum(ASSET_VERSION_POLICIES);
export type AssetVersionPolicy = z.infer<typeof assetVersionPolicySchema>;
export const ASSET_VERSION_POLICY_LABELS: Record<AssetVersionPolicy, string> = {
  latest: '跟随最新版本',
  fixed: '固定版本',
};

/**
 * 项目（PRD 9.3）：项目只保存素材版本策略。
 * - fixed：fixedVersions 记录每个素材固定的已发布版本号，资产再发布不影响项目；
 * - latest：运行时解析各素材最新已发布版本。
 */
export const projectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  version: z.number().int().positive().default(PROJECT_DEFAULTS.version),
  fps: z.literal(PROJECT_DEFAULTS.fps).default(PROJECT_DEFAULTS.fps),
  width: z.literal(PROJECT_DEFAULTS.width).default(PROJECT_DEFAULTS.width),
  height: z.literal(PROJECT_DEFAULTS.height).default(PROJECT_DEFAULTS.height),
  aspectRatio: z.literal(PROJECT_DEFAULTS.aspectRatio).default(PROJECT_DEFAULTS.aspectRatio),
  language: projectLanguageSchema.default(DEFAULT_PROJECT_LANGUAGE),
  assetVersionPolicy: assetVersionPolicySchema.default('fixed'),
  fixedVersions: z.record(stableIdSchema, z.number().int().positive()).default({}),
  linkedGroupIds: z.array(stableIdSchema).max(200).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Project = z.infer<typeof projectSchema>;

export const createProjectRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  language: projectLanguageSchema.optional(),
  assetVersionPolicy: assetVersionPolicySchema.optional(),
});
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    language: projectLanguageSchema.optional(),
    assetVersionPolicy: assetVersionPolicySchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段。' });
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

export const projectListResponseSchema = z.object({ projects: z.array(projectSchema) });
export const projectResponseSchema = z.object({ project: projectSchema });
