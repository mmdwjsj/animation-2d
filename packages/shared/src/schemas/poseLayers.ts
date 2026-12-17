import { z } from 'zod';
import {
  SHARED_CAPABLE_SLOTS,
  poseIdSchema,
  poseLayerGeometrySchema,
  poseLayerSlotSchema,
} from './characterPose';

/**
 * V1.2.1 阶段四：分层素材模式的多姿态素材契约（PRD 6.4 / 6.5.4、专项验收 6）。
 *
 * 分层素材按「姿态 → 图层」组织；眼睛与嘴巴默认允许放在人物共享目录，
 * 需要特殊表情时可在姿态目录中单独覆盖。素材解析优先级固定为
 * 姿态专属 > 人物共享 > 缺失，body/head 等姿态相关层不允许共享回退。
 */

export const POSE_LAYER_SCOPES = ['pose', 'shared'] as const;
export const poseLayerScopeSchema = z.enum(POSE_LAYER_SCOPES);
export type PoseLayerScope = z.infer<typeof poseLayerScopeSchema>;

export const POSE_LAYER_SCOPE_LABELS: Record<PoseLayerScope, string> = {
  pose: '姿态专属覆盖',
  shared: '人物共享素材',
};

/** 上传 / 替换某姿态某槽位的分层图片；scope 决定落在 poses/<id>/ 还是 shared/。 */
export const poseLayerUploadSchema = z
  .object({
    slot: poseLayerSlotSchema,
    scope: poseLayerScopeSchema.default('pose'),
    /** 原始文件名仅用于校验与提示；落盘文件名由服务端按槽位生成。 */
    filename: z.string().min(1).max(120),
    base64: z.string().min(1),
  })
  .superRefine((value, ctx) => {
    if (value.scope === 'shared' && !SHARED_CAPABLE_SLOTS.has(value.slot)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `槽位「${value.slot}」是姿态相关图层，只能作为姿态专属素材上传，不能使用共享素材。`,
      });
    }
  });
export type PoseLayerUploadRequest = z.infer<typeof poseLayerUploadSchema>;

/**
 * 从其他姿态复制某个槽位的真实图片作为当前姿态的专属素材。
 * 目标已配置专属覆盖时必须显式确认覆盖，禁止静默替换用户素材。
 */
export const poseLayerCopySchema = z.object({
  fromPoseId: poseIdSchema,
  slot: poseLayerSlotSchema,
  fromSlot: poseLayerSlotSchema.optional(),
  overwrite: z.boolean().default(false),
});
export type PoseLayerCopyRequest = z.infer<typeof poseLayerCopySchema>;

/** 修改某姿态某槽位的显示几何：位置、尺寸、图层顺序、显示状态与缩放。 */
export const poseLayerGeometryUpdateSchema = poseLayerGeometrySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的分层几何字段。' });
export type PoseLayerGeometryUpdateRequest = z.infer<typeof poseLayerGeometryUpdateSchema>;
