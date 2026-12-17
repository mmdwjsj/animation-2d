import { z } from 'zod';
import { poseIdSchema } from './characterPose';

/**
 * V1.2.1 阶段三：完整图片模式的多姿态素材契约（PRD 6.3 / 专项验收 5、8）。
 *
 * 每个姿态对应一张完整人物图片；姿态 ID → 图片路径的映射保存在
 * descriptor.poses[].assets.fullImage，而不是写死 standing.png / sitting.png。
 * 上传、替换、删除、复制都是显式操作，服务端返回结果复用 poseMutationResponseSchema
 * （编辑器状态 + 姿态管理状态），避免前端多次往返。
 */

/** 上传 / 替换某姿态的完整人物图片。 */
export const poseFullImageUploadSchema = z.object({
  /** 原始文件名仅用于校验与提示；落盘文件名由服务端按姿态 ID 生成。 */
  filename: z.string().min(1).max(120),
  base64: z.string().min(1),
});
export type PoseFullImageUploadRequest = z.infer<typeof poseFullImageUploadSchema>;

/**
 * 把来源姿态的图片复制为目标姿态的初始素材（真实复制文件，复制后两者独立编辑）。
 * 目标已配置图片时必须显式确认覆盖，禁止静默替换用户素材。
 */
export const poseFullImageCopySchema = z.object({
  fromPoseId: poseIdSchema,
  overwrite: z.boolean().default(false),
});
export type PoseFullImageCopyRequest = z.infer<typeof poseFullImageCopySchema>;
