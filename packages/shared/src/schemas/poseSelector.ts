import { z } from 'zod';
import {
  missingPoseAssets,
  poseIdSchema,
  sortedPoses,
  type CharacterPoseConfig,
} from './characterPose';
import { poseConfigOf, resolvePoseLayers, type CharacterEditorDescriptor } from './characterEditor';

/**
 * V1.2.1 阶段六：工作台姿态选择器契约（PRD 6.5.8 / 专项验收 9、12）。
 *
 * 选择器只依据「真实的人物描述符」计算选项：姿态定义来自 descriptor.poses，
 * 素材可用性来自缺失检查与分层解析结果，绝不凭显示名称猜测。
 * 工作台、时间轴与项目实例一律保存稳定 poseId；显示名称只用于展示，
 * 因此重命名姿态不会破坏既有事件引用。
 */

export const POSE_SELECTOR_STATUSES = ['available', 'disabled', 'missing'] as const;
export const poseSelectorStatusSchema = z.enum(POSE_SELECTOR_STATUSES);
export type PoseSelectorStatus = z.infer<typeof poseSelectorStatusSchema>;

export const POSE_SELECTOR_STATUS_LABELS: Record<PoseSelectorStatus, string> = {
  available: '可用',
  disabled: '已停用',
  missing: '素材缺失',
};

export const poseSelectorOptionSchema = z.object({
  poseId: poseIdSchema,
  name: z.string(),
  categoryId: z.string(),
  categoryName: z.string(),
  sortOrder: z.number().int().nonnegative(),
  /** 只有 available 允许选择；其余状态必须禁用并展示 reason。 */
  status: poseSelectorStatusSchema,
  reason: z.string().nullable(),
  /** 具体缺失的槽位，供「明确显示缺失原因」。 */
  missingNodes: z.array(z.string()),
  /** 相对人物素材目录的真实图片路径，空串表示暂无可用缩略图。 */
  thumbnail: z.string(),
  isDefault: z.boolean(),
});
export type PoseSelectorOption = z.infer<typeof poseSelectorOptionSchema>;

export const poseSelectorStateSchema = z.object({
  assetId: z.string(),
  /** 描述符所属版本：工作台实例固定版本时按该版本计算，不跟随全局更新。 */
  assetVersion: z.number().int().nonnegative(),
  mode: z.enum(['full_image', 'layered']),
  defaultPoseId: z.string().nullable(),
  options: z.array(poseSelectorOptionSchema),
  availableCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
});
export type PoseSelectorState = z.infer<typeof poseSelectorStateSchema>;

/** GET 姿态选择器时可选的固定版本，缺省读取素材当前版本。 */
export const poseSelectorQuerySchema = z.object({
  version: z.coerce.number().int().nonnegative().optional(),
});
export type PoseSelectorQuery = z.infer<typeof poseSelectorQuerySchema>;

/** 项目实例的选择器状态：按实例固定版本计算，并带回实例当前引用的 poseId。 */
export const instancePoseSelectorStateSchema = poseSelectorStateSchema.extend({
  instanceId: z.string(),
  currentPoseId: z.string(),
});
export type InstancePoseSelectorState = z.infer<typeof instancePoseSelectorStateSchema>;

/** 稳定 ID 优先、旧 posture 兼容回退：舞台人物、对白事件、项目实例共用。 */
export function poseRefOf(value: {
  poseId?: string | null;
  posture?: string | null;
} | null | undefined): string {
  return value?.poseId || value?.posture || 'standing';
}

/** 姿态定义 → 缩略图：完整图片取该姿态主图，分层取真实解析出的 body/head 层。 */
function thumbnailOf(descriptor: CharacterEditorDescriptor, poseId: string): string {
  if (descriptor.mode === 'full_image') {
    return descriptor.poses.find((pose) => pose.id === poseId)?.assets.fullImage ?? '';
  }
  const layers = resolvePoseLayers(descriptor, poseId).filter((item) => item.file !== '');
  const primary = layers.find((item) => item.slot === 'body') ?? layers.find((item) => item.slot === 'head');
  return (primary ?? layers[0])?.file ?? '';
}

/** 把缺失项格式化为可读原因，最多列出 3 个槽位，避免撑爆属性面板。 */
function missingReason(nodes: string[]): string {
  const shown = nodes.slice(0, 3).join('、');
  return `缺少素材：${shown}${nodes.length > 3 ? ` 等 ${nodes.length} 项` : ''}`;
}

/**
 * 从真实描述符计算选择器状态：纯函数，后端 API 与前端测试共用。
 * 停用姿态、素材缺失姿态都会列出并明确禁用，不允许静默回退到站立。
 */
export function poseSelectorStateOf(
  descriptor: CharacterEditorDescriptor,
  assetVersion: number = descriptor.version,
): PoseSelectorState {
  const config: CharacterPoseConfig = poseConfigOf(descriptor);
  const missing = missingPoseAssets(config, descriptor.mode, descriptor.sharedLayers);
  const options: PoseSelectorOption[] = sortedPoses(config).map((pose) => {
    const nodes = missing.filter((item) => item.poseId === pose.id).map((item) => item.node);
    const status: PoseSelectorStatus = !pose.enabled
      ? 'disabled'
      : nodes.length > 0
        ? 'missing'
        : 'available';
    const reason =
      status === 'disabled'
        ? '姿态已停用，可在人物姿态管理中重新启用'
        : status === 'missing'
          ? missingReason(nodes)
          : null;
    return {
      poseId: pose.id,
      name: pose.name,
      categoryId: pose.categoryId,
      categoryName: config.categories.find((item) => item.id === pose.categoryId)?.name ?? pose.categoryId,
      sortOrder: pose.sortOrder,
      status,
      reason,
      missingNodes: nodes,
      thumbnail: thumbnailOf(descriptor, pose.id),
      isDefault: config.defaultPoseId === pose.id,
    };
  });
  return poseSelectorStateSchema.parse({
    assetId: descriptor.id,
    assetVersion,
    mode: descriptor.mode,
    defaultPoseId: config.defaultPoseId,
    options,
    availableCount: options.filter((item) => item.status === 'available').length,
    totalCount: options.length,
  });
}
