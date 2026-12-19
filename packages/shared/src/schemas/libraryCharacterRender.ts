import { z } from 'zod';
import { poseIdSchema, poseMouthVariantSchema, type PoseMouthVariant } from './characterPose';

/**
 * V1.2.2：素材库人物在主画布 / Remotion 导出链路中的最小渲染投影。
 *
 * V1.0 主画布的人数、层几何、命中测试与导出编译原本都只认
 * `CharacterDescriptor.postures.standing|sitting`（分层 SVG）。V1.2.1 起人物素材
 * 改为动态 `poses` + 完整图片，这里把「姿态 ID → 图片文件 + 尺寸 + 锚点」投影出来，
 * 供 Web 预览（生成图片 URL）与服务端导出（内联 data URI）共用，避免两端各写一份。
 *
 * 只收录完整图片模式、已启用且已配置图片的姿态；分层模式人物仍走 V1.0 兼容视图。
 */

export const libraryCharacterPoseRenderSchema = z.object({
  poseId: poseIdSchema,
  /** 相对人物素材目录的图片路径，例如 poses/standing/full.png。 */
  file: z.string().min(1).max(300),
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
  /** 归一化锚点（0..1），与 characterFrame 的 anchorX / anchorY 语义一致。 */
  anchorX: z.number().min(0).max(1),
  anchorY: z.number().min(0).max(1),
  /**
   * 嘴型变体图路径（与主图同画布尺寸、共用本姿态的 width/height/anchor）。
   * 只记录 file，不记录独立几何：切换嘴型时绘制矩形必须完全不变。
   */
  mouthImages: z.record(poseMouthVariantSchema, z.string().min(1).max(300)).optional(),
});
export type LibraryCharacterPoseRender = z.infer<typeof libraryCharacterPoseRenderSchema>;

export const libraryCharacterRenderSchema = z.object({
  assetId: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  defaultPoseId: poseIdSchema.nullable(),
  poses: z.array(libraryCharacterPoseRenderSchema).default([]),
});
export type LibraryCharacterRender = z.infer<typeof libraryCharacterRenderSchema>;

export const libraryCharacterRenderListSchema = z.array(libraryCharacterRenderSchema);

/**
 * 按稳定姿态 ID 取图片；未指定或 ID 已失效时回退到默认姿态 / 第一个可用姿态。
 * 不做猜测、不静默改名：目录外的姿态一律返回 null，由调用方显示占位。
 */
export function libraryPoseOf(
  render: LibraryCharacterRender,
  poseId?: string | null,
): LibraryCharacterPoseRender | null {
  const byId = poseId ? render.poses.find((pose) => pose.poseId === poseId) : undefined;
  if (byId) return byId;
  const byDefault = render.defaultPoseId
    ? render.poses.find((pose) => pose.poseId === render.defaultPoseId)
    : undefined;
  return byDefault ?? render.poses[0] ?? null;
}

export function libraryCharacterOf(
  list: readonly LibraryCharacterRender[],
  assetId: string,
): LibraryCharacterRender | null {
  return list.find((item) => item.assetId === assetId) ?? null;
}

/**
 * 按逐帧 mouthState 选该姿态的嘴型变体图；未配置该变体时回退到主图。
 *
 * 预览与导出必须共用本函数，保证两端同一帧选到同一张图。
 * 返回的只是图片路径：几何一律由 libraryCharacterFrame(instance, pose) 计算，
 * 调用方不得因嘴型变化改动 x/y/width/height/anchor，这正是避免「嘴型对歪」的约束。
 */
export function libraryMouthFileOf(
  pose: LibraryCharacterPoseRender,
  mouthState?: PoseMouthVariant | string | null,
): string {
  if (!mouthState) return pose.file;
  return pose.mouthImages?.[mouthState as PoseMouthVariant] ?? pose.file;
}

/** 与 animation-core 的 characterFrame 同构：按实例宽度缩放并返回锚点校准后的帧几何。 */
export function libraryCharacterFrame(
  instance: { x: number; y: number; width: number },
  pose: LibraryCharacterPoseRender,
): {
  originX: number;
  originY: number;
  scale: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
} {
  const scale = instance.width / pose.width;
  return {
    originX: instance.x - pose.anchorX * pose.width * scale,
    originY: instance.y - pose.anchorY * pose.height * scale,
    scale,
    width: pose.width * scale,
    height: pose.height * scale,
    anchorX: pose.anchorX,
    anchorY: pose.anchorY,
  };
}
