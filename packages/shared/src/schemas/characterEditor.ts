import { z } from 'zod';
import { CHARACTER_LAYER_ROLES, EYE_VALUES, MOUTH_VALUES } from './character';
import { POSTURE_VALUES, type Posture } from '../constants';
import { assetRecordSchema } from './assetLibrary';
import { poseAnchorState } from './poseAnchor';
import {
  BUILTIN_POSE_CATEGORY_IDS,
  DEFAULT_POSE_CATEGORIES,
  DEFAULT_LAYERED_SLOTS,
  SHARED_CAPABLE_SLOTS,
  characterPoseConfigSchema,
  characterPoseSchema,
  createDefaultPoseConfig,
  defaultPoseLayerGeometry,
  layerSlotLabel,
  poseIdSchema,
  poseCategorySchema,
  poseLayerSlotSchema,
  sortedPoses,
  type CharacterPose,
  type CharacterPoseConfig,
  type PoseCategory,
  type PoseLayerGeometry,
} from './characterPose';

/**
 * V1.2 阶段二：人物素材编辑器的数据契约（PRD 6.3 / 6.4 / 6.7 / 6.5）。
 *
 * 两份数据并存：fullImage（完整图片模式）与 layered（分层素材模式），
 * mode 只决定当前生效模式；切换模式不删除、不覆盖另一份数据。
 * 落盘为 <global-assets>/character/<assetId>/character.json。
 */

export const CHARACTER_EDITOR_MODES = ['full_image', 'layered'] as const;
export const characterEditorModeSchema = z.enum(CHARACTER_EDITOR_MODES);
export type CharacterEditorMode = z.infer<typeof characterEditorModeSchema>;

export const CHARACTER_EDITOR_MODE_LABELS: Record<CharacterEditorMode, string> = {
  full_image: '完整图片模式',
  layered: '分层素材模式',
};

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'svg'] as const;
export type ImageExtension = (typeof IMAGE_EXTENSIONS)[number];

const boxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
});
export type CharacterEditorBox = z.infer<typeof boxSchema>;

const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });

/** 相对人物目录的 POSIX 路径；空串表示节点尚未上传素材。 */
const nodeFileSchema = z.string().max(300).default('');

export const characterEditorLayerSchema = z.object({
  role: z.enum(CHARACTER_LAYER_ROLES),
  variant: z.string().min(1).max(24).optional(),
  file: nodeFileSchema,
  box: boxSchema,
  zIndex: z.number().int().nonnegative().max(1000),
  visible: z.boolean().default(true),
  scale: z.number().positive().max(10).default(1),
});
export type CharacterEditorLayer = z.infer<typeof characterEditorLayerSchema>;

export const characterEditorPostureSchema = z.object({
  size: z.object({
    width: z.number().positive().max(10000),
    height: z.number().positive().max(10000),
  }),
  anchor: pointSchema,
  anchorLabel: z.string().min(1).max(40).default('脚底中心'),
  layers: z.array(characterEditorLayerSchema),
});
export type CharacterEditorPosture = z.infer<typeof characterEditorPostureSchema>;

export const characterFullImagePostureSchema = z.object({
  file: nodeFileSchema,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
});
export type CharacterFullImagePosture = z.infer<typeof characterFullImagePostureSchema>;

export const characterEditorDescriptorSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  mode: characterEditorModeSchema,
  version: z.number().int().nonnegative().default(0),
  /** 人物整体缩放（PRD 6.3 / 6.4）。 */
  scale: z.number().positive().max(10).default(1),
  description: z.string().max(500).default(''),
  /** 人物整体锚点（归一化 0..1），站立建议脚底中心、坐姿用接触点。 */
  anchor: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  fullImage: z.object({
    standing: characterFullImagePostureSchema.nullable().default(null),
    sitting: characterFullImagePostureSchema.nullable().default(null),
  }),
  layered: z.object({
    standing: characterEditorPostureSchema,
    sitting: characterEditorPostureSchema,
  }),
  /**
   * V1.2.1 姿态体系（PRD 6.5.7）：动态数组，不是 standing/sitting 封闭联合类型。
   * 阶段一以 fullImage/layered 兼容视图为真源，poses 为其真实投影；
   * 旧描述符读取时由 withSyncedPoses 自动派生 standing/sitting 两个姿态。
   */
  /**
   * 阶段四：人物级共享分层素材（PRD 6.4）。键为分层槽位，值为相对人物目录的路径，
   * 通常落在 shared/ 目录；只有 eyes/mouth 等可共享槽位允许被姿态回退使用。
   */
  sharedLayers: z.record(poseLayerSlotSchema, nodeFileSchema).default({}),
  /** 阶段四：按相对路径记录的图片真实尺寸，供「查看尺寸」与预览使用。 */
  imageSizes: z
    .record(
      z.string().max(300),
      z.object({ width: z.number().positive().max(10000), height: z.number().positive().max(10000) }),
    )
    .default({}),
  poses: z.array(characterPoseSchema).default(() => []),
  /** 姿态类别：六大默认类别 + 用户自定义类别，自定义不得破坏默认类别。 */
  poseCategories: z.array(poseCategorySchema).default(() => DEFAULT_POSE_CATEGORIES.map((item) => ({ ...item }))),
  /** 剧本中角色首次出现且未指定姿态时的默认姿态。 */
  defaultPoseId: poseIdSchema.nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CharacterEditorDescriptor = z.infer<typeof characterEditorDescriptorSchema>;

/** 默认空分层结构：节点齐全但 file 为空，缺失状态可以精确定位到节点。 */
export function createEmptyLayeredPosture(): CharacterEditorPosture {
  const size = { width: 360, height: 600 };
  const box = { x: 0, y: 0, width: 360, height: 600 };
  const layers: CharacterEditorLayer[] = [
    { role: 'body', file: '', box, zIndex: 0, visible: true, scale: 1 },
    { role: 'head', file: '', box, zIndex: 1, visible: true, scale: 1 },
    ...EYE_VALUES.map((variant, index) => ({
      role: 'eyes' as const,
      variant,
      file: '',
      box,
      zIndex: 2 + index,
      visible: true,
      scale: 1,
    })),
    ...MOUTH_VALUES.map((variant, index) => ({
      role: 'mouth' as const,
      variant,
      file: '',
      box,
      zIndex: 4 + index,
      visible: true,
      scale: 1,
    })),
  ];
  return {
    size,
    anchor: { x: 180, y: 600 },
    anchorLabel: '脚底中心',
    layers,
  };
}

/** 节点标识：完整图片为 standing/sitting；分层为 posture/role[:variant]。 */
export const characterNodeSchema = z
  .string()
  .regex(/^(?:standing|sitting)(?:\/(?:body|head|eyes|mouth)(?::(?:open|closed|open_small|open_large))?)?$/);
export type CharacterNode = z.infer<typeof characterNodeSchema>;

export const characterEditorUploadRequestSchema = z.object({
  node: characterNodeSchema,
  /** 原始文件名仅用于校验与提示；落盘文件名由服务端按节点生成。 */
  filename: z.string().min(1).max(120),
  base64: z.string().min(1),
});
export type CharacterEditorUploadRequest = z.infer<typeof characterEditorUploadRequestSchema>;

export const characterEditorDeleteNodeRequestSchema = z.object({ node: characterNodeSchema });
export const characterEditorModeRequestSchema = z.object({ mode: characterEditorModeSchema });

/** 节点级缺失状态（PRD 6.5）：缺失素材必须定位到对应节点。 */
export const characterNodeStatusSchema = z.object({
  node: z.string(),
  label: z.string(),
  configured: z.boolean(),
  exists: z.boolean(),
  /** 阶段三：完整图片模式节点对应姿态，供前端绑定多姿态素材操作。 */
  poseId: z.string().optional(),
  enabled: z.boolean().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  /** 阶段四：分层节点所属的槽位与素材来源（专属覆盖 / 人物共享 / 缺失）。 */
  slot: z.string().optional(),
  scope: z.enum(['pose', 'shared', 'missing']).optional(),
});
export type CharacterNodeStatus = z.infer<typeof characterNodeStatusSchema>;

export const characterEditorStateSchema = z.object({
  descriptor: characterEditorDescriptorSchema,
  /** 资产库记录（含版本、来源、更新时间）。 */
  asset: assetRecordSchema,
  nodes: z.array(characterNodeStatusSchema),
  health: z.enum(['complete', 'partial', 'unconfigured', 'file_error']),
});
export type CharacterEditorState = z.infer<typeof characterEditorStateSchema>;

/** 分层节点 → 姿态 assets.layers（键与 characterNodeSchema 的节点标识一致）。 */
function slotOf(layer: CharacterEditorLayer): string {
  return layer.variant ? `${layer.role}:${layer.variant}` : layer.role;
}

function layeredAssets(posture: CharacterEditorPosture): Record<string, string> {
  const layers: Record<string, string> = {};
  for (const layer of posture.layers) layers[slotOf(layer)] = layer.file;
  return layers;
}

/** V1.2 兼容视图 → 姿态分层几何主数据源（阶段四）。 */
function layeredGeometry(posture: CharacterEditorPosture): Record<string, PoseLayerGeometry> {
  const geometry: Record<string, PoseLayerGeometry> = {};
  for (const layer of posture.layers) {
    geometry[slotOf(layer)] = {
      box: { ...layer.box },
      zIndex: layer.zIndex,
      visible: layer.visible,
      scale: layer.scale,
    };
  }
  return geometry;
}

/** 必要槽位在前，用户额外槽位按键名排序，保证 UI 与落盘顺序稳定。 */
function orderedSlots(descriptor: CharacterEditorDescriptor, pose: CharacterPose): string[] {
  const extra = new Set([
    ...Object.keys(pose.assets.layers),
    ...Object.keys(descriptor.sharedLayers),
    ...Object.keys(pose.assets.layerGeometry ?? {}),
  ]);
  return [
    ...DEFAULT_LAYERED_SLOTS,
    ...[...extra].filter((slot) => !(DEFAULT_LAYERED_SLOTS as readonly string[]).includes(slot)).sort(),
  ];
}

export interface ResolvedPoseLayer {
  slot: string;
  label: string;
  /** '' 表示该槽位当前没有任何可用素材。 */
  file: string;
  /** 姿态专属 > 人物共享 > 缺失（PRD 6.4 素材解析优先级）。 */
  source: 'pose' | 'shared' | 'missing';
  geometry: PoseLayerGeometry;
  width?: number;
  height?: number;
}

/**
 * 阶段四：解析某姿态最终使用的分层素材（PRD 6.4 / 6.5.4）。
 * body/head 等姿态相关层只允许姿态专属；eyes/mouth 等可共享槽位在无专属覆盖时
 * 回退到人物级 sharedLayers。不得在缺少 body 时拿别的姿态图片冒充。
 * 服务端节点计算与前端预览共用本函数，保证预览与导出数据一致。
 */
export function resolvePoseLayers(
  descriptor: CharacterEditorDescriptor,
  poseId: string,
): ResolvedPoseLayer[] {
  const pose = descriptor.poses.find((item) => item.id === poseId);
  if (!pose) return [];
  return orderedSlots(descriptor, pose).map((slot) => {
    const poseFile = pose.assets.layers[slot] ?? '';
    const sharedFile = SHARED_CAPABLE_SLOTS.has(slot) ? (descriptor.sharedLayers[slot] ?? '') : '';
    const file = poseFile || sharedFile;
    const size = file ? descriptor.imageSizes[file] : undefined;
    return {
      slot,
      label: layerSlotLabel(slot),
      file,
      source: poseFile ? ('pose' as const) : sharedFile ? ('shared' as const) : ('missing' as const),
      geometry: pose.assets.layerGeometry?.[slot] ?? defaultPoseLayerGeometry(slot),
      ...(size ? { width: size.width, height: size.height } : {}),
    };
  });
}

/** 把解析后的分层素材反投影到 V1.2 layered 兼容视图，供旧预览/封面链路读取。 */
function projectLayered(posture: CharacterEditorPosture, resolved: ResolvedPoseLayer[]): void {
  const layers: CharacterEditorLayer[] = [];
  for (const item of resolved) {
    const [role, variant] = item.slot.split(':');
    if (!CHARACTER_LAYER_ROLES.includes(role as CharacterEditorLayer['role'])) continue;
    layers.push({
      role: role as CharacterEditorLayer['role'],
      ...(variant ? { variant } : {}),
      file: item.file,
      box: { ...item.geometry.box },
      zIndex: item.geometry.zIndex,
      visible: item.geometry.visible,
      scale: item.geometry.scale,
    });
  }
  posture.layers = layers;
}

/** 补齐六大默认类别，保留用户自定义类别及其顺序（自定义类别不得破坏默认类别）。 */
function mergePoseCategories(categories: PoseCategory[]): PoseCategory[] {
  const result: PoseCategory[] = [];
  for (const id of BUILTIN_POSE_CATEGORY_IDS) {
    const found = categories.find((item) => item.id === id);
    const fallback = DEFAULT_POSE_CATEGORIES.find((item) => item.id === id);
    if (fallback) result.push(found ? { ...found, builtin: true } : { ...fallback });
  }
  for (const item of categories) {
    if (!BUILTIN_POSE_CATEGORY_IDS.includes(item.id)) result.push({ ...item, builtin: false });
  }
  return result;
}

/**
 * V1.2.1 姿态双向同步：poses 是姿态定义的主数据源，fullImage / layered 是
 * standing / sitting 两个兼容保留姿态的图片与几何存储。
 *
 * - 旧描述符（没有 poses）自动派生 standing / sitting 两个姿态，旧文件不丢失、不覆盖。
 * - standing / sitting 恒为合法姿态；用户新增的姿态（阶段二起）定义与素材引用原样保留。
 * - 姿态定义字段（名称/类别/锚点/默认尺寸/启用/排序）以 poses 为准，反向投影到兼容视图，
 *   这样阶段二的「编辑姿态锚点」不会被旧 layered 数据覆盖，且同步幂等。
 * - 阶段三：poses.assets.fullImage 是完整图片素材的主数据源，反向投影到
 *   fullImage.standing / fullImage.sitting 兼容视图；非保留姿态的图片引用原样保留。
 * - 阶段四：poses.assets.layers / layerGeometry 是分层素材与几何的主数据源，
 *   sharedLayers 是人物级共享槽位；按「姿态专属 > 人物共享」解析后反向投影到
 *   layered.standing / layered.sitting 兼容视图，供 V1.0/V1.2 预览链路读取。
 * - fullImage 的 width/height 取自上传时记录的 fullImageSize（图片真实尺寸），
 *   分层图片尺寸取自 imageSizes，均不被姿态默认尺寸覆盖。
 */
export function withSyncedPoses(descriptor: CharacterEditorDescriptor): CharacterEditorDescriptor {
  const next = structuredClone(descriptor);
  const defaults = createDefaultPoseConfig().poses;
  /** 旧描述符（无 poses）才由兼容视图初始化尺寸；已迁移数据以 poses 为准。 */
  const derivedFromLegacy = next.poses.length === 0;
  const poses: CharacterPose[] =
    next.poses.length > 0
      ? structuredClone(next.poses)
      : defaults.map((item) => structuredClone(item));
  for (const required of defaults) {
    if (!poses.some((pose) => pose.id === required.id)) poses.push(structuredClone(required));
  }
  next.poses = poses;
  // 阶段四：所有姿态（含自定义与停用）补齐分层几何默认值，保证同步幂等与 UI 可读。
  for (const pose of poses) {
    if (!pose.assets.layerGeometry) pose.assets.layerGeometry = {};
    for (const slot of orderedSlots(next, pose)) {
      if (!pose.assets.layerGeometry[slot]) pose.assets.layerGeometry[slot] = defaultPoseLayerGeometry(slot);
    }
  }
  for (const pose of poses) {
    // 非保留姿态：素材引用由多姿态素材通道管理，兼容视图无处投影，原样保留。
    if (!POSTURE_VALUES.includes(pose.id as Posture)) continue;
    const key = pose.id as Posture;
    const full = next.fullImage[key];
    const layered = next.layered[key];
    if (derivedFromLegacy) {
      // 旧描述符：由 standing.png / sitting.png 与旧分层目录派生，旧图片不丢失、不覆盖。
      pose.assets = {
        fullImage: full?.file ?? '',
        ...(full ? { fullImageSize: { width: full.width, height: full.height } } : {}),
        layers: layeredAssets(layered),
        layerGeometry: layeredGeometry(layered),
      };
      pose.defaultSize = full ? { width: full.width, height: full.height } : { ...layered.size };
      // 阶段五：旧描述符已有的分层锚点原样承接到姿态定义，不丢失用户校准结果。
      pose.anchor = { ...layered.anchor };
      pose.anchorLabel = layered.anchorLabel;
    } else {
      // poses 为主：完整图片反向投影兼容视图，供 V1.0/V1.2 链路与封面读取。
      const size = pose.assets.fullImageSize ?? pose.defaultSize;
      next.fullImage[key] = pose.assets.fullImage
        ? {
            file: pose.assets.fullImage,
            width: size?.width ?? full?.width ?? layered.size.width,
            height: size?.height ?? full?.height ?? layered.size.height,
          }
        : null;
      // 阶段二遗留数据可能只引用了图片而没记录尺寸，落盘时补齐一次。
      if (pose.assets.fullImage && !pose.assets.fullImageSize && size) {
        pose.assets.fullImageSize = { width: size.width, height: size.height };
      }
      // 阶段四：分层兼容视图由 poses 主数据源 + 人物共享层解析结果反投影。
      projectLayered(layered, resolvePoseLayers(next, pose.id));
    }
    // 反向同步：让 V1.0/V1.2 编辑器与预览读取到与姿态定义一致的数据。
    // 阶段五：待校准姿态不假设对齐，兼容视图也按该姿态真实尺寸的明确默认锚点投影。
    layered.size = { ...(pose.defaultSize ?? layered.size) };
    layered.anchor = { ...poseAnchorState(pose, next.mode).anchor };
    layered.anchorLabel = pose.anchorLabel;
  }
  const defaultPoseId =
    next.defaultPoseId && poses.some((pose) => pose.id === next.defaultPoseId)
      ? next.defaultPoseId
      : (sortedPoses({ categories: [], poses, defaultPoseId: null }).find((pose) => pose.enabled)?.id ?? null);
  return {
    ...next,
    poses,
    poseCategories: mergePoseCategories(next.poseCategories),
    defaultPoseId,
  };
}

/**
 * 兼容 V1.2 整包保存：旧编辑器会把分层几何写进 layered 兼容视图。
 * 当调用方没有改动 poses.layerGeometry（与落盘值一致）却改动了兼容视图几何时，
 * 以兼容视图为准回填姿态几何主数据源，避免 withSyncedPoses 反投影吃掉用户编辑。
 * 阶段四前端已直接编辑 poses.layerGeometry，此函数只用于旧数据通路。
 */
export function syncLegacyLayerGeometry(
  current: CharacterEditorDescriptor,
  next: CharacterEditorDescriptor,
): CharacterEditorDescriptor {
  const result = structuredClone(next);
  for (const posture of POSTURE_VALUES) {
    const pose = result.poses.find((item) => item.id === posture);
    const currentPose = current.poses.find((item) => item.id === posture);
    if (!pose || !pose.assets.layerGeometry) continue;
    for (const layer of result.layered[posture].layers) {
      const slot = slotOf(layer);
      const currentGeometry = currentPose?.assets.layerGeometry?.[slot];
      const nextGeometry = pose.assets.layerGeometry[slot];
      if (!currentGeometry || !nextGeometry) continue;
      const fromLegacy = {
        box: { ...layer.box },
        zIndex: layer.zIndex,
        visible: layer.visible,
        scale: layer.scale,
      };
      if (
        JSON.stringify(nextGeometry) === JSON.stringify(currentGeometry)
        && JSON.stringify(fromLegacy) !== JSON.stringify(currentGeometry)
      ) {
        pose.assets.layerGeometry[slot] = fromLegacy;
      }
    }
  }
  return result;
}

/** 人物描述符 → 姿态配置，供剧本解析、姿态选择器与缺失检查复用。 */
export function poseConfigOf(descriptor: CharacterEditorDescriptor): CharacterPoseConfig {  const synced = withSyncedPoses(descriptor);
  return characterPoseConfigSchema.parse({
    categories: synced.poseCategories,
    poses: synced.poses,
    defaultPoseId: synced.defaultPoseId,
  });
}
