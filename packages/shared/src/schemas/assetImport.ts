import { z } from 'zod';
import { assetKindSchema } from './asset';
import { assetSourceTypeSchema } from './assetLibrary';
import {
  POSE_MOUTH_VARIANT_LABELS,
  layerSlotLabel,
  poseIdSchema,
  type PoseMouthVariant,
} from './characterPose';

/**
 * V1.2 阶段五：ZIP 素材包导入的数据契约（PRD 10.2 - 10.7 / 15.4）。
 *
 * 流程严格分两步：analyze 只解压到隔离的会话目录并产出映射预览，
 * 绝不写素材库；confirm 依据用户决策调用既有编辑器服务真实落盘。
 * 会话与解压文件都真实存放在 <dataDir>/imports/<sessionId>/，不是浏览器内存假数据。
 */

export const IMPORT_ACTIONS = ['import', 'skip', 'rename', 'copy'] as const;
export const importActionSchema = z.enum(IMPORT_ACTIONS);
export type ImportAction = z.infer<typeof importActionSchema>;

export const IMPORT_ACTION_LABELS: Record<ImportAction, string> = {
  import: '导入',
  skip: '跳过',
  rename: '重命名后导入',
  copy: '创建副本导入',
};

/** 手动映射目标：人物节点 / 场景背景 / 道具主图与封面；auto 由目录与文件名推断。 */
export const IMPORT_MAPPING_ROLES = [
  'auto',
  'standing',
  'sitting',
  'background',
  'image',
  'cover',
  'standing/body',
  'standing/head',
  'standing/eyes:open',
  'standing/eyes:closed',
  'standing/mouth:closed',
  'standing/mouth:open_small',
  'standing/mouth:open_large',
  'sitting/body',
  'sitting/head',
  'sitting/eyes:open',
  'sitting/eyes:closed',
  'sitting/mouth:closed',
  'sitting/mouth:open_small',
  'sitting/mouth:open_large',
] as const;
/**
 * V1.2.1 阶段八：动态姿态映射角色。姿态数量与 ID 由 ZIP 内容决定，不能写死枚举：
 * - pose:<poseId>            姿态完整图片（完整图片模式）
 * - pose:<poseId>/<slot>     姿态专属分层（slot 可含冒号，如 eyes:open）
 * - shared:<slot>            人物共享分层
 * - mouth:<poseId>:<variant> 姿态嘴型变体完整人物图（与主图同尺寸，仅嘴部不同）
 */
export const importPoseRoleSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(
    /^(?:pose:[\p{L}\p{N}\p{M}_-]+(?:\/[a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)?)?|shared:[a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)?|mouth:[\p{L}\p{N}\p{M}_-]+:(?:closed|open_small|open_large))$/u,
    '姿态角色格式应为 pose:<姿态ID>[/<槽位>]、shared:<槽位> 或 mouth:<姿态ID>:<嘴型>。',
  );
export type ImportPoseRole = z.infer<typeof importPoseRoleSchema>;

/** 内置角色 + 按 ZIP 内容生成的动态姿态角色；旧 standing/sitting 角色继续有效。 */
export const importMappingRoleSchema = z.union([z.enum(IMPORT_MAPPING_ROLES), importPoseRoleSchema]);
export type ImportMappingRole = z.infer<typeof importMappingRoleSchema>;

export const IMPORT_MAPPING_ROLE_LABELS: Record<string, string> = {
  auto: '自动识别',
  standing: '站立整图',
  sitting: '坐姿整图',
  background: '场景背景',
  image: '道具主图',
  cover: '封面图片',
  'standing/body': '站立·身体',
  'standing/head': '站立·头部',
  'standing/eyes:open': '站立·睁眼',
  'standing/eyes:closed': '站立·闭眼',
  'standing/mouth:closed': '站立·闭嘴',
  'standing/mouth:open_small': '站立·小张嘴',
  'standing/mouth:open_large': '站立·大张嘴',
  'sitting/body': '坐姿·身体',
  'sitting/head': '坐姿·头部',
  'sitting/eyes:open': '坐姿·睁眼',
  'sitting/eyes:closed': '坐姿·闭眼',
  'sitting/mouth:closed': '坐姿·闭嘴',
  'sitting/mouth:open_small': '坐姿·小张嘴',
  'sitting/mouth:open_large': '坐姿·大张嘴',
};

/** 动态姿态角色的可读标签，供导入预览与手动映射下拉显示。 */
export function poseRoleLabel(role: string): string {
  if (role.startsWith('shared:')) {
    return `共享 · ${layerSlotLabel(role.slice('shared:'.length))}`;
  }
  if (role.startsWith('mouth:')) {
    const [poseId, variant] = role.slice('mouth:'.length).split(':');
    return `姿态 ${poseId} · ${POSE_MOUTH_VARIANT_LABELS[variant as PoseMouthVariant] ?? variant} 嘴型图`;
  }
  if (role.startsWith('pose:')) {
    const [poseId, slot] = role.slice('pose:'.length).split('/');
    return slot ? `姿态 ${poseId} · ${layerSlotLabel(slot)}` : `姿态 ${poseId} · 完整图片`;
  }
  return IMPORT_MAPPING_ROLE_LABELS[role] ?? role;
}

/** character.json 声明的姿态定义，用于导入时创建姿态而非写死 standing/sitting。 */
export const importPoseDefinitionSchema = z.object({
  id: poseIdSchema,
  name: z.string().trim().min(1).max(80),
  categoryId: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  enabled: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().max(10000).optional(),
  anchor: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
});
export type ImportPoseDefinition = z.infer<typeof importPoseDefinitionSchema>;

const nameSchema = z.string().trim().min(1).max(80);
const categorySchema = z.string().min(1).max(40);
const relativePathSchema = z.string().min(1).max(300);

/** 请求分析 ZIP：base64 与现有图片上传通道保持一致，kind 缺省时按目录自动推断。 */
export const assetImportAnalyzeRequestSchema = z.object({
  filename: z.string().min(1).max(200),
  base64: z.string().min(1),
  kind: assetKindSchema.optional(),
});
export type AssetImportAnalyzeRequest = z.infer<typeof assetImportAnalyzeRequestSchema>;

export const importFileSchema = z.object({
  path: relativePathSchema,
  size: z.number().int().nonnegative(),
  image: z.boolean(),
});
export type ImportFile = z.infer<typeof importFileSchema>;

/** 预览中的一个「待导入素材」，由标准目录、配置文件或文件名识别而来。 */
export const importCandidateSchema = z.object({
  /** 稳定键：标准目录为目录相对路径，散装图片为文件相对路径。 */
  key: z.string().min(1).max(300),
  name: nameSchema,
  kind: assetKindSchema,
  category: categorySchema,
  /** 该素材包内属于此候选的文件（含映射信息由 files 内的路径与角色编码）。 */
  files: z.array(relativePathSchema),
  /** 每个文件对应的映射角色，与 files 一一对应；auto 表示由服务端推断。 */
  roles: z.array(importMappingRoleSchema),
  /** 识别方式：standard（含配置文件）/ directory / filename / manual。 */
  recognition: z.enum(['standard', 'directory', 'filename', 'manual']),
  /** 阶段八：character.json 声明的姿态定义（动态，不写死 standing/sitting）。 */
  poseDefinitions: z.array(importPoseDefinitionSchema).default([]),
  /** 该候选可手动映射的动态姿态角色，按 ZIP 目录结构生成。 */
  poseRoleOptions: z.array(importPoseRoleSchema).default([]),
  /** character.json 声明的默认姿态；null 表示由解析规则使用第一个可用姿态。 */
  defaultPoseId: z.string().max(80).nullable().default(null),
  /** 标准目录要求齐全但包内缺失的文件，或配置声明却找不到的层。 */
  missing: z.array(z.string()),
  issues: z.array(z.string()),
  duplicate: z
    .object({ assetId: z.string().min(1).max(80), name: nameSchema })
    .nullable(),
  /** 预览默认动作：重名时默认重命名，其余默认导入。 */
  defaultAction: importActionSchema,
});
export type ImportCandidate = z.infer<typeof importCandidateSchema>;

export const importUnrecognizedFileSchema = z.object({
  path: relativePathSchema,
  size: z.number().int().nonnegative(),
  reason: z.string(),
});
export type ImportUnrecognizedFile = z.infer<typeof importUnrecognizedFileSchema>;

export const importSessionSchema = z.object({
  sessionId: z.string().min(1).max(80),
  filename: z.string().min(1).max(200),
  kind: assetKindSchema,
  autoDetectedKind: z.boolean(),
  target: assetSourceTypeSchema,
  files: z.array(importFileSchema),
  totalFiles: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  imageFiles: z.number().int().nonnegative(),
  candidates: z.array(importCandidateSchema),
  unrecognized: z.array(importUnrecognizedFileSchema),
  /** 包级别缺失文件（配置引用但不存在）。 */
  missingFiles: z.array(z.string()),
  warnings: z.array(z.string()),
  createdAt: z.string().datetime(),
});
export type ImportSession = z.infer<typeof importSessionSchema>;

export const importDecisionSchema = z.object({
  key: z.string().min(1).max(300),
  action: importActionSchema,
  name: nameSchema.optional(),
  category: categorySchema.optional(),
});
export type ImportDecision = z.infer<typeof importDecisionSchema>;

/** 无法识别文件的手动映射：不得丢弃，用户可指定归属候选与角色。 */
export const importManualMappingSchema = z.object({
  path: relativePathSchema,
  /** 空串表示新建一个候选素材。 */
  candidateKey: z.string().max(300).default(''),
  name: nameSchema.optional(),
  role: importMappingRoleSchema,
});
export type ImportManualMapping = z.infer<typeof importManualMappingSchema>;

export const assetImportConfirmRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(80),
    target: assetSourceTypeSchema,
    projectId: z.string().uuid().optional(),
    /** V1.2.2：导入目标素材组；省略时由默认组解析器补全。 */
    groupId: z.string().min(1).max(80).optional(),
    decisions: z.array(importDecisionSchema).max(500).optional(),
    mappings: z.array(importManualMappingSchema).max(500).optional(),
    /** 只重试指定候选（失败项重试用）；不传时处理全部未跳过候选。 */
    onlyKeys: z.array(z.string().min(1).max(300)).max(500).optional(),
  })
  .refine((value) => value.target !== 'project' || Boolean(value.projectId), {
    message: '导入到项目素材库时必须指定项目 ID。',
  });
export type AssetImportConfirmRequest = z.infer<typeof assetImportConfirmRequestSchema>;

export const importResultItemSchema = z.object({
  key: z.string().min(1).max(300),
  name: nameSchema,
  assetId: z.string().min(1).max(80).optional(),
  files: z.number().int().nonnegative().default(0),
  reason: z.string().optional(),
});
export type ImportResultItem = z.infer<typeof importResultItemSchema>;

/** 阶段八：人物素材包导出结果（base64 与图片上传通道一致）。 */
export const assetExportResultSchema = z.object({
  filename: z.string().min(1).max(200),
  base64: z.string().min(1),
  files: z.array(z.string().min(1).max(300)),
});
export type AssetExportResult = z.infer<typeof assetExportResultSchema>;

export const importResultSchema = z.object({
  imported: z.array(importResultItemSchema),
  skipped: z.array(importResultItemSchema),
  failed: z.array(importResultItemSchema),
  /** 有失败项时保留会话目录，允许只重试失败项。 */
  sessionRetained: z.boolean(),
  warnings: z.array(z.string()),
});
export type ImportResult = z.infer<typeof importResultSchema>;
