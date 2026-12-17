import { z } from 'zod';
import { poseIdSchema, type CharacterPose } from './characterPose';

/**
 * V1.2.1 阶段五：姿态锚点与运行时切换（PRD 6.5.5 / 专项验收 7）。
 *
 * 核心约定：人物实例在场景中的「逻辑锚点位置」与姿态素材的像素尺寸解耦。
 * 每个姿态保存自己局部坐标系的锚点；切换姿态时以同一个逻辑位置为基准，
 * 重新计算素材显示偏移，保证人物不会无故跳动。
 *
 * 本文件只提供契约与纯函数，服务端节点计算、前端预览画布与工作台共用同一套换算，
 * 避免预览与导出使用不一致的锚点数据。
 */

/** 未校准姿态的锚点说明标记；命中时使用明确的默认锚点并显示待校准状态。 */
export const POSE_ANCHOR_AWAITING_CALIBRATION = '待校准';
/** 默认锚点语义：素材底部中心（脚底中心 / 座面接触点的通用基准）。 */
export const DEFAULT_POSE_ANCHOR_LABEL = '脚底中心';
/** 无尺寸信息时的技术兜底尺寸，与 V1.2 createEmptyLayeredPosture 一致。 */
export const DEFAULT_POSE_SIZE = { width: 360, height: 600 } as const;
/** 人物实例默认逻辑锚点位置，与工作台 INITIAL_POSITION.character 一致。 */
export const DEFAULT_LOGICAL_ANCHOR = { x: 540, y: 1600 } as const;

export const posePointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type PosePoint = z.infer<typeof posePointSchema>;

export const poseSizeSchema = z.object({
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
});
export type PoseSize = z.infer<typeof poseSizeSchema>;

export const poseDisplayRectSchema = poseSizeSchema.extend({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type PoseDisplayRect = z.infer<typeof poseDisplayRectSchema>;

/**
 * 姿态运行时换算结果：真实素材尺寸、生效锚点、默认锚点、逻辑位置、显示偏移与显示矩形。
 * 全部由服务端按真实描述符计算后返回，前端不得自己编造尺寸。
 */
export const posePlacementSchema = z.object({
  poseId: poseIdSchema,
  /** false 表示使用默认锚点且界面需显示「待校准」。 */
  calibrated: z.boolean(),
  anchorLabel: z.string(),
  anchor: posePointSchema,
  defaultAnchor: posePointSchema,
  naturalSize: poseSizeSchema,
  logical: posePointSchema,
  displaySize: poseSizeSchema,
  /** 锚点相对素材左上角的显示偏移（已按显示尺寸缩放）。 */
  offset: posePointSchema,
  /** 以逻辑锚点为基准反算出的素材显示矩形。 */
  displayRect: poseDisplayRectSchema,
});
export type PosePlacement = z.infer<typeof posePlacementSchema>;

/** 设置锚点：可视化校准与数值编辑共用；label 省略时按「自定义锚点」处理。 */
export const poseAnchorSetSchema = z.object({
  anchor: posePointSchema,
  anchorLabel: z.string().min(1).max(40).optional(),
});
export type PoseAnchorSetRequest = z.infer<typeof poseAnchorSetSchema>;

/** 恢复待校准：不删除姿态，只把锚点状态改回待校准并继续使用明确默认锚点。 */
export const poseAnchorResetSchema = z.object({ reset: z.literal(true) });
export type PoseAnchorResetRequest = z.infer<typeof poseAnchorResetSchema>;

export const poseAnchorUpdateSchema = z.union([poseAnchorSetSchema, poseAnchorResetSchema]);
export type PoseAnchorUpdateRequest = z.infer<typeof poseAnchorUpdateSchema>;

/** 默认锚点：素材底部中心。基于该姿态自己的真实尺寸，不假设不同姿态天然对齐。 */
export function defaultPoseAnchor(size: PoseSize): PosePoint {
  return { x: size.width / 2, y: size.height };
}

/**
 * 姿态素材的自然尺寸（锚点所在的局部坐标系）。
 * 完整图片模式优先用上传时记录的真实图片尺寸；分层模式用姿态默认尺寸。
 */
export function poseNaturalSize(
  pose: CharacterPose,
  mode: 'full_image' | 'layered',
): PoseSize {
  const size =
    mode === 'full_image'
      ? (pose.assets.fullImageSize ?? pose.defaultSize)
      : pose.defaultSize;
  return size
    ? { width: size.width, height: size.height }
    : { width: DEFAULT_POSE_SIZE.width, height: DEFAULT_POSE_SIZE.height };
}

export interface PoseAnchorState {
  anchorLabel: string;
  anchor: PosePoint;
  defaultAnchor: PosePoint;
  calibrated: boolean;
  naturalSize: PoseSize;
}

/**
 * 读取某姿态生效的锚点状态：
 * - 已校准（anchorLabel 不是「待校准」）→ 使用姿态自己保存的 anchor；
 * - 未配置 / 待校准 → 使用该姿态真实尺寸的明确默认锚点，calibrated=false，
 *   界面必须显示待校准，不得假设不同姿态天然对齐。
 */
export function poseAnchorState(
  pose: CharacterPose,
  mode: 'full_image' | 'layered',
): PoseAnchorState {
  const naturalSize = poseNaturalSize(pose, mode);
  const defaultAnchor = defaultPoseAnchor(naturalSize);
  const calibrated = Boolean(pose.anchor) && pose.anchorLabel !== POSE_ANCHOR_AWAITING_CALIBRATION;
  return {
    anchorLabel: calibrated ? pose.anchorLabel : POSE_ANCHOR_AWAITING_CALIBRATION,
    anchor: calibrated ? { ...pose.anchor } : defaultAnchor,
    defaultAnchor,
    calibrated,
    naturalSize,
  };
}

/** 锚点相对素材左上角的显示偏移：局部锚点按显示尺寸与自然尺寸的比例缩放。 */
export function poseDisplayOffset(state: PoseAnchorState, displaySize: PoseSize): PosePoint {
  return {
    x: (state.anchor.x * displaySize.width) / state.naturalSize.width,
    y: (state.anchor.y * displaySize.height) / state.naturalSize.height,
  };
}

/** 生成运行时换算结果；displaySize 由调用方（实例尺寸或预览尺寸）给出。 */
export function posePlacementOf(
  pose: CharacterPose,
  mode: 'full_image' | 'layered',
  logical: PosePoint,
  displaySize: PoseSize,
): PosePlacement {
  const state = poseAnchorState(pose, mode);
  const offset = poseDisplayOffset(state, displaySize);
  return posePlacementSchema.parse({
    poseId: pose.id,
    calibrated: state.calibrated,
    anchorLabel: state.anchorLabel,
    anchor: state.anchor,
    defaultAnchor: state.defaultAnchor,
    naturalSize: state.naturalSize,
    logical,
    displaySize,
    offset,
    displayRect: {
      x: logical.x - offset.x,
      y: logical.y - offset.y,
      width: displaySize.width,
      height: displaySize.height,
    },
  });
}

export const poseSwitchPlacementSchema = z.object({
  from: posePlacementSchema,
  to: posePlacementSchema,
  /** 逻辑锚点位置不随姿态切换变化，恒为 true（用于显式校验与界面提示）。 */
  logicalStable: z.boolean(),
  /** 切换后相对切换前的显示位置补偿量；锚点一致或逻辑一致时为 0。 */
  displayDelta: posePointSchema,
});
export interface PoseSwitchPlacement extends z.infer<typeof poseSwitchPlacementSchema> {}

/** 项目实例层的姿态切换换算：额外带上实例固定版本信息，便于工作台核对。 */
export const instancePosePlacementSchema = poseSwitchPlacementSchema.extend({
  instanceId: z.string().min(1).max(120),
  assetId: z.string().min(1).max(80),
  assetVersion: z.number().int().nonnegative(),
  logical: posePointSchema,
  displaySize: poseSizeSchema,
});
export type InstancePosePlacement = z.infer<typeof instancePosePlacementSchema>;

/**
 * 姿态切换换算：只替换姿态定义，逻辑锚点位置保持不变。
 * 返回切换前后的显示矩形与补偿量，供预览画布验证「人物逻辑位置保持稳定」。
 */
export function poseSwitchPlacement(
  fromPose: CharacterPose,
  toPose: CharacterPose,
  mode: 'full_image' | 'layered',
  logical: PosePoint,
  displaySize: PoseSize,
): PoseSwitchPlacement {
  const from = posePlacementOf(fromPose, mode, logical, displaySize);
  const to = posePlacementOf(toPose, mode, logical, displaySize);
  return {
    from,
    to,
    logicalStable:
      from.logical.x === to.logical.x && from.logical.y === to.logical.y,
    displayDelta: {
      x: to.displayRect.x - from.displayRect.x,
      y: to.displayRect.y - from.displayRect.y,
    },
  };
}

/** 把画布上的点击坐标换算成姿态局部坐标系锚点（可视化校准用）。 */
export function anchorFromCanvasPoint(
  point: PosePoint,
  displayRect: PoseDisplayRect,
  naturalSize: PoseSize,
): PosePoint {
  const ratioX = displayRect.width > 0 ? naturalSize.width / displayRect.width : 1;
  const ratioY = displayRect.height > 0 ? naturalSize.height / displayRect.height : 1;
  return {
    x: (point.x - displayRect.x) * ratioX,
    y: (point.y - displayRect.y) * ratioY,
  };
}
