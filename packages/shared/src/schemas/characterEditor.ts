import { z } from 'zod';
import { CHARACTER_LAYER_ROLES, EYE_VALUES, MOUTH_VALUES } from './character';
import { assetRecordSchema } from './assetLibrary';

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

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const;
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
