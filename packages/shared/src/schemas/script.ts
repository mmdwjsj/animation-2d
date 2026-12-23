import { z } from 'zod';
import { characterModeSchema, stableIdSchema } from './characterAsset';

/**
 * 剧本数据结构（固定格式解析器输出）+ 剧本匹配（PRD 11）。
 *
 * 解析器仍为确定性规则；匹配结果保存稳定 ID，自动匹配只是建议，
 * 用户可以接受/替换/清空/停用/查看原因；增量匹配只重算新增或变更节点。
 */

export const PARSE_ERROR_TYPES = ['syntax', 'character', 'posture', 'scene', 'limit'] as const;
export type ParseErrorType = (typeof PARSE_ERROR_TYPES)[number];
export const PARSE_ERROR_LABELS: Record<ParseErrorType, string> = {
  syntax: '语法错误',
  character: '角色错误',
  posture: '姿态错误',
  scene: '场景错误',
  limit: '数量超限',
};

export const parseErrorSchema = z.object({
  line: z.number().int().min(1),
  column: z.number().int().min(1).optional(),
  type: z.enum(PARSE_ERROR_TYPES),
  message: z.string().max(300),
});
export type ParseError = z.infer<typeof parseErrorSchema>;

export const draftCharacterSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  initialPosture: z.string().min(1).max(40),
  initialPoseId: z.string().max(80).optional(),
  sourceLine: z.number().int().min(1),
});
export type DraftCharacter = z.infer<typeof draftCharacterSchema>;

export const draftDialogueSchema = z.object({
  id: z.string().min(1).max(80),
  characterId: z.string().min(1).max(80),
  text: z.string().min(1).max(1000),
  posture: z.string().min(1).max(40),
  poseId: z.string().max(80).optional(),
  sequence: z.number().int().min(1),
  sourceLine: z.number().int().min(1),
});
export type DraftDialogue = z.infer<typeof draftDialogueSchema>;

export const draftSceneSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  characters: z.array(draftCharacterSchema),
  dialogues: z.array(draftDialogueSchema),
});
export type DraftScene = z.infer<typeof draftSceneSchema>;

export const scriptDraftSchema = z.object({
  scenes: z.array(draftSceneSchema),
  errors: z.array(parseErrorSchema),
  warnings: z.array(z.string()),
});
export type ScriptDraft = z.infer<typeof scriptDraftSchema>;

export const parseScriptRequestSchema = z.object({
  text: z.string().max(200000),
});
export type ParseScriptRequest = z.infer<typeof parseScriptRequestSchema>;

// ───────────────────────────── V1.2.3 剧本匹配 ─────────────────────────────

export const SCRIPT_MATCH_STATES = ['unmatched', 'matched', 'invalid', 'disabled', 'needs_review'] as const;
export const scriptMatchStateSchema = z.enum(SCRIPT_MATCH_STATES);
export type ScriptMatchState = z.infer<typeof scriptMatchStateSchema>;
export const SCRIPT_MATCH_STATE_LABELS: Record<ScriptMatchState, string> = {
  unmatched: '未匹配',
  matched: '已匹配',
  invalid: '无效',
  disabled: '已停用',
  needs_review: '待确认',
};

export const MATCH_RESOURCE_KINDS = ['pose', 'sequence', 'motion'] as const;
export const matchResourceSchema = z.object({
  mode: characterModeSchema,
  kind: z.enum(MATCH_RESOURCE_KINDS),
  resourceId: stableIdSchema,
  /** 语义动作入口（如 sit_down → 坐下序列/骨骼动作）；姿态直接匹配时可为空。 */
  semantic: z.string().max(40).default(''),
});
export type MatchResource = z.infer<typeof matchResourceSchema>;
export const matchResourceKindLabel = (kind: MatchResource['kind']): string =>
  kind === 'pose' ? '姿态' : kind === 'sequence' ? '图片序列' : '骨骼动作';

/** 剧本角色名 → 人物素材的匹配。 */
export const scriptCharacterMatchSchema = z.object({
  name: z.string().min(1).max(80),
  characterId: stableIdSchema.nullable().default(null),
  state: scriptMatchStateSchema.default('unmatched'),
  reason: z.string().max(300).default(''),
});
export type ScriptCharacterMatch = z.infer<typeof scriptCharacterMatchSchema>;

/** 单句对白的匹配结果；state + reason 让用户看清为什么。 */
export const dialogueMatchSchema = z.object({
  /** 稳定身份键：场景名|角色名|台词；剧本编辑后用于判定「未变化节点」。 */
  key: z.string().min(1).max(600),
  dialogueId: z.string().min(1).max(120),
  sceneId: z.string().min(1).max(80),
  sceneName: z.string().min(1).max(80),
  characterName: z.string().min(1).max(80),
  text: z.string().min(1).max(1000),
  sourceLine: z.number().int().min(0).default(0),
  characterId: stableIdSchema.nullable().default(null),
  state: scriptMatchStateSchema,
  reason: z.string().max(300).default(''),
  resource: matchResourceSchema.nullable().default(null),
  /** true = 用户手动指定或确认过；增量匹配不得随意覆盖。 */
  manual: z.boolean().default(false),
});
export type DialogueMatch = z.infer<typeof dialogueMatchSchema>;

/** 用户显式声明的语义映射（如 sit_down → 某角色的 sequenceId / motionId）。 */
export const semanticMappingSchema = z.object({
  semantic: z.enum(['idle', 'walk', 'run', 'wave', 'jump', 'sit_down', 'stand_up', 'typing']),
  characterId: stableIdSchema,
  mode: characterModeSchema,
  kind: z.enum(['pose', 'sequence', 'motion']),
  resourceId: stableIdSchema,
});
export type SemanticMapping = z.infer<typeof semanticMappingSchema>;

export const scriptMatchesSchema = z.object({
  version: z.literal(1).default(1),
  updatedAt: z.string().datetime(),
  sourceTextHash: z.string().default(''),
  characters: z.array(scriptCharacterMatchSchema).default([]),
  dialogues: z.array(dialogueMatchSchema).default([]),
  semanticMappings: z.array(semanticMappingSchema).default([]),
});
export type ScriptMatches = z.infer<typeof scriptMatchesSchema>;

export const scriptResponseSchema = z.object({
  original: z.string(),
  draft: scriptDraftSchema.nullable(),
  matches: scriptMatchesSchema.nullable(),
});
export type ScriptResponse = z.infer<typeof scriptResponseSchema>;

export const saveScriptRequestSchema = z.object({
  original: z.string().max(200000),
  draft: scriptDraftSchema.nullable(),
  matches: scriptMatchesSchema.nullable(),
});
export type SaveScriptRequest = z.infer<typeof saveScriptRequestSchema>;

export const applyScriptRequestSchema = z.object({
  confirmed: z.literal(true),
});
export type ApplyScriptRequest = z.infer<typeof applyScriptRequestSchema>;
export const applyScriptResultSchema = z.object({
  stage: z.unknown(),
  appliedCount: z.number().int().nonnegative(),
  skipped: z.array(z.object({ dialogueId: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
});
export type ApplyScriptResult = {
  stage: unknown;
  appliedCount: number;
  skipped: Array<{ dialogueId: string; reason: string }>;
  warnings: string[];
};

export const scriptResponseEnvelopeSchema = z.object({ data: scriptResponseSchema });
