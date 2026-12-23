import { z } from 'zod';
import { stableIdSchema } from './characterAsset';

/** 对象交互锚点语义角色（PRD 7.1）。 */
export const OBJECT_ANCHOR_ROLES = [
  'seat_center',
  'seat_front',
  'backrest_contact',
  'desk_surface',
  'pillow_center',
  'bed_surface',
  'hand_contact',
  'custom',
] as const;
export const objectAnchorRoleSchema = z.enum(OBJECT_ANCHOR_ROLES);
export type ObjectAnchorRole = z.infer<typeof objectAnchorRoleSchema>;

export const OBJECT_ANCHOR_ROLE_LABELS: Record<ObjectAnchorRole, string> = {
  seat_center: '座面中心',
  seat_front: '座面前沿',
  backrest_contact: '靠背接触点',
  desk_surface: '桌面接触点',
  pillow_center: '枕头中心',
  bed_surface: '床面接触点',
  hand_contact: '手部接触点',
  custom: '自定义锚点',
};

/** 锚点坐标以道具主图归一化（0..1）；旋转单位为度。 */
export const objectAnchorSchema = z.object({
  anchorId: stableIdSchema,
  role: objectAnchorRoleSchema,
  name: z.string().trim().max(80).default(''),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  rotation: z.number().finite().default(0),
});
export type ObjectAnchor = z.infer<typeof objectAnchorSchema>;

export const propImageFileSchema = z.object({
  file: z.string().min(1).max(300),
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
});
export type PropImageFile = z.infer<typeof propImageFileSchema>;

/** 道具素材（kind = prop）：主图、默认尺寸、交互锚点、可选前景/背景遮挡层。 */
export const propAssetSchema = z
  .object({
    assetId: stableIdSchema,
    kind: z.literal('prop'),
    groupId: stableIdSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    tags: z.array(z.string().max(40)).max(20).default([]),
    category: z.string().max(40).default(''),
    image: propImageFileSchema.nullable().default(null),
    cover: z.string().max(300).default(''),
    anchorX: z.number().min(0).max(1).default(0.5),
    anchorY: z.number().min(0).max(1).default(1),
    defaultWidth: z.number().positive().max(10000).default(320),
    defaultHeight: z.number().positive().max(10000).default(180),
    anchors: z.array(objectAnchorSchema).max(40).default([]),
    occlusion: z
      .object({
        back: z.string().max(300).nullable().default(null),
        front: z.string().max(300).nullable().default(null),
      })
      .default({ back: null, front: null }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const anchor of value.anchors) {
      if (seen.has(anchor.anchorId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['anchors'], message: `锚点 ID 重复：${anchor.anchorId}` });
      }
      seen.add(anchor.anchorId);
    }
  });
export type PropAsset = z.infer<typeof propAssetSchema>;
