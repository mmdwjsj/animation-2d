import { z } from 'zod';
import { assetKindSchema } from './assetLibrary';
import { stableIdSchema } from './characterAsset';

/**
 * 素材组 ZIP 迁移格式（PRD 13）：导出当前可用内容，用于导入为新的素材组；
 * 不包含项目剧本、时间轴、人物实例位置、TTS 任务或项目缓存。
 */
export const ZIP_FORMAT_VERSION = 'animation-group/1' as const;

export const zipFileEntrySchema = z.object({
  /** 素材内相对路径（files/...）。 */
  path: z.string().min(1).max(300),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  mime: z.string().min(1).max(80),
  width: z.number().int().positive().max(20000).optional(),
  height: z.number().int().positive().max(20000).optional(),
});
export type ZipFileEntry = z.infer<typeof zipFileEntrySchema>;

export const zipAssetEntrySchema = z.object({
  assetId: stableIdSchema,
  kind: assetKindSchema,
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(''),
  tags: z.array(z.string().max(40)).max(20).default([]),
  /** 素材描述符（CharacterAsset / SceneAsset / PropAsset 的 JSON 内容）。 */
  descriptor: z.record(z.unknown()),
  files: z.array(zipFileEntrySchema),
});
export type ZipAssetEntry = z.infer<typeof zipAssetEntrySchema>;

export const groupZipManifestSchema = z.object({
  formatVersion: z.literal(ZIP_FORMAT_VERSION),
  exportedAt: z.string().datetime(),
  app: z.literal('animation-video'),
  appVersion: z.string(),
  group: z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    cover: z.string().max(300).default(''),
  }),
  assets: z.array(zipAssetEntrySchema).max(2000),
});
export type GroupZipManifest = z.infer<typeof groupZipManifestSchema>;

export const ZIP_MANIFEST_FILE = 'manifest.json';
export const ZIP_ASSETS_DIR = 'assets';
