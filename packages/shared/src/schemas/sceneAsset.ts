import { z } from 'zod';
import { stableIdSchema } from './characterAsset';

export const sceneBackgroundFileSchema = z.object({
  file: z.string().min(1).max(300),
  width: z.number().int().positive().max(20000),
  height: z.number().int().positive().max(20000),
});
export type SceneBackgroundFile = z.infer<typeof sceneBackgroundFileSchema>;

/** 场景素材（kind = scene）：背景图。 */
export const sceneAssetSchema = z.object({
  assetId: stableIdSchema,
  kind: z.literal('scene'),
  groupId: stableIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  tags: z.array(z.string().max(40)).max(20).default([]),
  background: sceneBackgroundFileSchema.nullable().default(null),
  cover: z.string().max(300).default(''),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SceneAsset = z.infer<typeof sceneAssetSchema>;
