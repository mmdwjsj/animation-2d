import { z } from 'zod';

/**
 * V1.2.1 人物姿态体系数据契约（PRD 6.5）。
 *
 * 姿态（Pose）是静态身体形态，不是连续动作（Action）。
 * 核心原则：数据驱动、可扩展——姿态数量与类别都不写死在程序枚举中，
 * 六大基础类别只是「默认模板数据」，用户可以新增自定义类别与任意数量的姿态。
 *
 * 与 V1.0/V1.2 的兼容边界：
 * - standing / sitting 永远是两个合法 poseId，旧 posture 字段可无损映射。
 * - 本文件只定义契约与纯函数工具，不改动 V1.0 运行时描述符与动画链路。
 */

/**
 * 完整图片模式下的嘴型变体（与 character.ts 的 MOUTH_VALUES / MouthState 同源）。
 * 不单独引入运行时循环依赖：character.ts 已依赖本文件的 poseIdSchema。
 */
export const POSE_MOUTH_VARIANTS = ['closed', 'open_small', 'open_large'] as const;
export const poseMouthVariantSchema = z.enum(POSE_MOUTH_VARIANTS);
export type PoseMouthVariant = (typeof POSE_MOUTH_VARIANTS)[number];
/** 目录 / 界面共用的可读名称。 */
export const POSE_MOUTH_VARIANT_LABELS: Record<PoseMouthVariant, string> = {
  closed: '闭嘴',
  open_small: '小张嘴',
  open_large: '大张嘴',
};

/** 技术安全上限：防止异常数据，不是产品姿态数量限制，界面需明确提示。 */
export const POSE_TECHNICAL_LIMIT = 100;
export const POSE_CATEGORY_TECHNICAL_LIMIT = 100;

/**
 * 稳定且唯一的姿态 / 类别 ID，例如 standing、sitting、custom_pose_001、ท่ายืน。
 * 允许各语言字母、数字与组合标记（泰文声调/元音），但不含路径分隔符、空格与冒号，
 * 保证 ID 可直接作为素材目录名且在剧本引用中稳定。
 */
export const poseIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}\p{M}_-]+$/u, '姿态 ID 只能包含各语言字母、数字、下划线和连字符。');
export type PoseId = z.infer<typeof poseIdSchema>;

const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
const sizeSchema = z.object({
  width: z.number().positive().max(10000),
  height: z.number().positive().max(10000),
});
/** 相对人物目录的 POSIX 路径；空串表示节点尚未配置素材。 */
const assetFileSchema = z.string().max(300).default('');

/** 分层槽位标识：role 或 role:variant，例如 body、eyes:open（PRD 6.4 / 6.5.7）。 */
export const poseLayerSlotSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)?$/, '分层槽位只能包含小写字母、数字、下划线和单个冒号分隔符。');
export type PoseLayerSlot = z.infer<typeof poseLayerSlotSchema>;

/** 姿态相关图层：必须由每个姿态自己配置，不允许用其他姿态的图片冒充（PRD 6.4）。 */
export const POSE_ONLY_LAYER_SLOTS = ['body', 'head'] as const;
/** 可共享图层：默认放在 shared/，允许姿态专属覆盖（PRD 6.4）。 */
export const SHARED_LAYER_SLOTS = [
  'eyes:open',
  'eyes:closed',
  'mouth:closed',
  'mouth:open_small',
  'mouth:open_large',
] as const;
export const SHARED_CAPABLE_SLOTS: ReadonlySet<string> = new Set(SHARED_LAYER_SLOTS);

export const LAYER_SLOT_LABELS: Record<string, string> = {
  body: '身体',
  head: '头部',
  'eyes:open': '眼睛 · 睁眼',
  'eyes:closed': '眼睛 · 闭眼',
  'mouth:closed': '嘴型 · 闭嘴',
  'mouth:open_small': '嘴型 · 小幅张嘴',
  'mouth:open_large': '嘴型 · 大幅张嘴',
};

export function layerSlotLabel(slot: string): string {
  return LAYER_SLOT_LABELS[slot] ?? slot;
}

/** 槽位 → 落盘文件名（不含扩展名），例如 eyes:open → eyes_open。 */
export function layerSlotFileName(slot: string): string {
  return slot.replace(':', '_');
}

/** 分层图片的节点几何：位置、尺寸、图层顺序、显示状态、缩放（PRD 6.4）。 */
export const poseLayerGeometrySchema = z.object({
  box: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().positive().max(10000),
    height: z.number().positive().max(10000),
  }),
  zIndex: z.number().int().nonnegative().max(1000),
  visible: z.boolean().default(true),
  scale: z.number().positive().max(10).default(1),
});
export type PoseLayerGeometry = z.infer<typeof poseLayerGeometrySchema>;

/** 与 V1.2 createEmptyLayeredPosture 一致的默认几何，保证旧链路预览行为不变。 */
export function defaultPoseLayerGeometry(slot: string): PoseLayerGeometry {
  const order = ['body', 'head', 'eyes:open', 'eyes:closed', 'mouth:closed', 'mouth:open_small', 'mouth:open_large'];
  const index = order.indexOf(slot);
  return {
    box: { x: 0, y: 0, width: 360, height: 600 },
    zIndex: index >= 0 ? index : 100,
    visible: true,
    scale: 1,
  };
}

/** 姿态类别：builtin 标记六大默认类别，自定义类别不得覆盖或破坏它们。 */
export const poseCategorySchema = z.object({
  id: poseIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  builtin: z.boolean().default(false),
  sortOrder: z.number().int().nonnegative().max(10000).default(0),
});
export type PoseCategory = z.infer<typeof poseCategorySchema>;

/** 六大基础姿态类别（默认模板数据，PRD 6.5.2）。 */
export const DEFAULT_POSE_CATEGORIES: PoseCategory[] = [
  { id: 'standing', name: '站立类', description: '自然站立、双手叉腰、指向等', builtin: true, sortOrder: 0 },
  { id: 'sitting', name: '坐姿类', description: '正常坐姿、靠椅背坐、身体前倾坐等', builtin: true, sortOrder: 1 },
  { id: 'crouching', name: '蹲姿类', description: '普通蹲姿、半蹲、蹲下观察', builtin: true, sortOrder: 2 },
  { id: 'kneeling', name: '跪姿类', description: '单膝跪地、双膝跪地、跪姿前倾', builtin: true, sortOrder: 3 },
  { id: 'lying', name: '躺姿类', description: '平躺、侧躺、趴着', builtin: true, sortOrder: 4 },
  { id: 'bending_leaning', name: '弯腰/倾斜类', description: '弯腰、向前倾、向后仰、侧身倾斜', builtin: true, sortOrder: 5 },
];

export const BUILTIN_POSE_CATEGORY_IDS = DEFAULT_POSE_CATEGORIES.map((item) => item.id);

/** 单个姿态定义（PRD 6.5.7 建议结构）。 */
export const characterPoseSchema = z.object({
  id: poseIdSchema,
  name: z.string().trim().min(1).max(80),
  categoryId: poseIdSchema,
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().nonnegative().max(10000).default(0),
  /** 姿态局部坐标系锚点（像素），切换姿态时用于保持人物逻辑位置稳定。 */
  anchor: pointSchema,
  anchorLabel: z.string().min(1).max(40).default('脚底中心'),
  defaultSize: sizeSchema.optional(),
  assets: z
    .object({
      /** 完整图片模式：该姿态的完整人物图片相对路径。 */
      fullImage: assetFileSchema.default(''),
      /** 阶段三：上传时记录的真实图片尺寸，供「查看尺寸」与兼容视图投影使用。 */
      fullImageSize: sizeSchema.optional(),
      /**
       * 嘴型变体完整人物图：键为嘴型，值为相对路径。
       * 硬性约定——变体图必须与 fullImage 同一画布尺寸、共用姿态 anchor，
       * 逐帧切换只换图片不换几何，避免嘴型与人物位置对歪。
       */
      mouthImages: z.record(poseMouthVariantSchema, assetFileSchema).optional(),
      /** 分层模式：姿态专属层槽位 → 相对路径，具体层由配置决定（PRD 6.5.7）。 */
      layers: z.record(poseLayerSlotSchema, assetFileSchema).default({}),
      /** 阶段四：每个槽位独立的显示几何，反投影到 V1.2 layered 兼容视图。 */
      layerGeometry: z.record(poseLayerSlotSchema, poseLayerGeometrySchema).default({}),
    })
    .default({}),
});
export type CharacterPose = z.infer<typeof characterPoseSchema>;

/**
 * 人物级姿态配置：poses 为动态数组，不得使用仅含 standing/sitting 的封闭联合类型。
 * 校验只保证内部一致性，不限制用户可创建的姿态数量上限之外的语义。
 */
export const characterPoseConfigSchema = z
  .object({
    categories: z.array(poseCategorySchema).default([]),
    poses: z.array(characterPoseSchema).default([]),
    /** 剧本中角色首次出现且未指定姿态时使用的姿态；null 表示使用第一个可用姿态。 */
    defaultPoseId: poseIdSchema.nullable().default(null),
  })
  .superRefine((config, ctx) => {
    if (config.poses.length > POSE_TECHNICAL_LIMIT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `姿态数量超过技术安全上限 ${POSE_TECHNICAL_LIMIT}，请检查数据。`,
      });
    }
    if (config.categories.length > POSE_CATEGORY_TECHNICAL_LIMIT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `姿态类别数量超过技术安全上限 ${POSE_CATEGORY_TECHNICAL_LIMIT}。`,
      });
    }
    const categoryIds = new Set<string>();
    for (const category of config.categories) {
      if (categoryIds.has(category.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `姿态类别 ID 重复：${category.id}` });
      }
      categoryIds.add(category.id);
    }
    for (const id of BUILTIN_POSE_CATEGORY_IDS) {
      if (!categoryIds.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `缺少六大默认姿态类别：${id}，自定义类别不得破坏默认类别。` });
      }
    }
    const poseIds = new Set<string>();
    for (const pose of config.poses) {
      if (poseIds.has(pose.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `姿态 ID 重复：${pose.id}` });
      }
      poseIds.add(pose.id);
      if (!categoryIds.has(pose.categoryId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `姿态「${pose.name}」引用了不存在的类别：${pose.categoryId}`,
        });
      }
    }
    if (config.defaultPoseId !== null && !poseIds.has(config.defaultPoseId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `默认姿态 ${config.defaultPoseId} 不存在。`,
      });
    }
  });
export type CharacterPoseConfig = z.infer<typeof characterPoseConfigSchema>;

export function createDefaultPoseCategories(): PoseCategory[] {
  return DEFAULT_POSE_CATEGORIES.map((item) => ({ ...item }));
}

/**
 * 默认姿态配置：只有 standing / sitting 两个姿态，正好对应 V1.2 的
 * standing.png / sitting.png 与 V1.0 的 postures.standing / postures.sitting，
 * 保证旧数据迁移时不丢失、不自动覆盖（PRD 6.3 / 6.5.9 / 变更记录）。
 */
export function createDefaultPoseConfig(): CharacterPoseConfig {
  return characterPoseConfigSchema.parse({
    categories: createDefaultPoseCategories(),
    poses: [
      {
        id: 'standing',
        name: '站着',
        categoryId: 'standing',
        enabled: true,
        sortOrder: 0,
        anchor: { x: 180, y: 600 },
        anchorLabel: '脚底中心',
        defaultSize: { width: 360, height: 600 },
        assets: { fullImage: '', layers: {} },
      },
      {
        id: 'sitting',
        name: '坐着',
        categoryId: 'sitting',
        enabled: true,
        sortOrder: 1,
        anchor: { x: 180, y: 600 },
        anchorLabel: '座面接触点',
        defaultSize: { width: 360, height: 600 },
        assets: { fullImage: '', layers: {} },
      },
    ],
    defaultPoseId: 'standing',
  });
}

/** 旧剧本 / 旧 posture 字段的兼容别名，中泰并列，确定性映射，不做猜测。 */
export const LEGACY_POSE_ALIASES: Record<string, string> = {
  站着: 'standing',
  站立: 'standing',
  standing: 'standing',
  ยืน: 'standing',
  ยืนอยู่: 'standing',
  坐着: 'sitting',
  坐姿: 'sitting',
  sitting: 'sitting',
  นั่ง: 'sitting',
  นั่งอยู่: 'sitting',
};

/**
 * 按「稳定 ID 优先，其次显示名称，最后旧别名」精确匹配姿态。
 * 无法匹配时返回 null，由调用方报出可读错误并给出可用姿态列表，
 * 禁止静默回退到站立（PRD 6.5.9）。
 */
export function normalizePoseId(raw: string, config: CharacterPoseConfig): string | null {
  const value = raw.trim();
  if (!value) return null;
  const byId = config.poses.find((pose) => pose.id === value);
  if (byId) return byId.id;
  const byName = config.poses.find((pose) => pose.name === value);
  if (byName) return byName.id;
  const alias = LEGACY_POSE_ALIASES[value];
  if (alias && config.poses.some((pose) => pose.id === alias)) return alias;
  return null;
}

/** 旧 posture 值 → poseId：standing / sitting 恒等映射，其余交给 normalizePoseId。 */
export function poseIdFromPosture(posture: string, config: CharacterPoseConfig): string {
  return normalizePoseId(posture, config) ?? config.defaultPoseId ?? config.poses[0]?.id ?? 'standing';
}

export function findPose(config: CharacterPoseConfig, poseId: string): CharacterPose | null {
  return config.poses.find((pose) => pose.id === poseId) ?? null;
}

/** 排序后的姿态列表（停用姿态仍在配置中，只是不参与选择）。 */
export function sortedPoses(config: CharacterPoseConfig): CharacterPose[] {
  return [...config.poses].sort((a, b) => a.sortOrder - b.sortOrder);
}

/** 可用姿态：启用且当前模式下至少配置了一个素材节点。 */
export function availablePoses(config: CharacterPoseConfig, mode: 'full_image' | 'layered'): CharacterPose[] {
  return sortedPoses(config).filter((pose) => {
    if (!pose.enabled) return false;
    if (mode === 'full_image') return Boolean(pose.assets.fullImage);
    return Object.values(pose.assets.layers).some((file) => file !== '');
  });
}

/**
 * 分层模式默认必要层槽位（PRD 6.4 / 6.5.4）。
 * 具体层由配置决定，因此检查时还会并入姿态自己声明的自定义槽位。
 */
export const DEFAULT_LAYERED_SLOTS = [
  ...POSE_ONLY_LAYER_SLOTS,
  ...SHARED_LAYER_SLOTS,
] as const;

/**
 * 姿态缺失检查：定位到具体素材槽位，供状态面板逐项显示（PRD 6.5.3 / 6.10）。
 * sharedLayers 为人物级共享素材；只有 eyes/mouth 等可共享槽位允许用它回退，
 * body/head 等关键姿态图层缺失必须如实报出，不得静默使用别的姿态图片。
 */
export function missingPoseAssets(
  config: CharacterPoseConfig,
  mode: 'full_image' | 'layered',
  sharedLayers: Record<string, string> = {},
): { poseId: string; node: string; label: string }[] {
  const result: { poseId: string; node: string; label: string }[] = [];
  for (const pose of sortedPoses(config)) {
    if (mode === 'full_image') {
      if (!pose.assets.fullImage) {
        result.push({ poseId: pose.id, node: 'fullImage', label: `${pose.name} · 完整人物图片` });
      }
      continue;
    }
    // 完全未配置的姿态也要逐项报出缺失，不能因为 layers 为空就跳过。
    const slots = new Set<string>([
      ...DEFAULT_LAYERED_SLOTS,
      ...Object.keys(pose.assets.layerGeometry),
      ...Object.keys(pose.assets.layers),
      ...Object.keys(sharedLayers),
    ]);
    for (const slot of slots) {
      if (pose.assets.layers[slot]) continue;
      if (SHARED_CAPABLE_SLOTS.has(slot) && sharedLayers[slot]) continue;
      result.push({ poseId: pose.id, node: slot, label: `${pose.name} · ${layerSlotLabel(slot)}` });
    }
  }
  return result;
}
