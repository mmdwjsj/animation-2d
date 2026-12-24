import { z } from 'zod';
import { audioAssetFileSchema } from './audio';
import { projectLanguageSchema } from './language';
import { projectStageSchema } from './stage';

/**
 * TTS 配音契约（沿用 V1.2 统一 Provider 接口与规划/生成两步流程）。
 * V1.2.3 中对白位于时间轴 Clip（type = dialogue）里，因此以 clipId 作为 dialogueId。
 */

export const ttsVoiceSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  language: projectLanguageSchema,
});
export type TtsVoice = z.infer<typeof ttsVoiceSchema>;

export const ttsVoiceByLanguageSchema = z
  .object({
    zh: z.string().min(1).optional(),
    th: z.string().min(1).optional(),
    en: z.string().min(1).optional(),
  })
  .partial();
export type TtsVoiceByLanguage = z.infer<typeof ttsVoiceByLanguageSchema>;

export const ttsProviderSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(300).default(''),
  languages: z.array(projectLanguageSchema).min(1),
  voices: z.array(ttsVoiceSchema).min(1),
  defaultVoiceId: z.string().min(1),
  defaultVoiceByLanguage: ttsVoiceByLanguageSchema.optional(),
  minSpeed: z.number().positive(),
  maxSpeed: z.number().positive(),
  defaultSpeed: z.number().positive(),
  builtin: z.boolean().optional(),
  available: z.boolean().optional(),
  availabilityReason: z.string().max(300).optional(),
});
export type TtsProvider = z.infer<typeof ttsProviderSchema>;

export const ttsProvidersResponseSchema = z.object({
  data: z.object({ providers: z.array(ttsProviderSchema) }),
});

export const ttsDialogueSettingSchema = z.object({
  dialogueId: z.string().min(1).max(120),
  language: projectLanguageSchema.optional(),
  providerId: z.string().min(1).max(80).optional(),
  voiceId: z.string().min(1).max(120).optional(),
});
export type TtsDialogueSetting = z.infer<typeof ttsDialogueSettingSchema>;

export const ttsPlanRequestSchema = z.object({
  projectId: z.string().uuid(),
  providerId: z.string().min(1).max(80).optional(),
  language: projectLanguageSchema.optional(),
  voiceId: z.string().min(1).max(120).optional(),
  speed: z.number().positive().optional(),
  dialogueIds: z.array(z.string().min(1).max(120)).optional(),
  dialogueSettings: z.array(ttsDialogueSettingSchema).optional(),
});
export type TtsPlanRequest = z.infer<typeof ttsPlanRequestSchema>;

export const ttsRoutingEntrySchema = z.object({
  language: projectLanguageSchema,
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  voiceId: z.string().min(1),
  voiceName: z.string().min(1),
  count: z.number().int().nonnegative(),
});
export type TtsRoutingEntry = z.infer<typeof ttsRoutingEntrySchema>;

export const ttsPlanDialogueSchema = z.object({
  dialogueId: z.string().min(1),
  sceneId: z.string().min(1),
  sceneName: z.string().min(1),
  characterName: z.string(),
  text: z.string(),
  language: projectLanguageSchema,
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  voiceId: z.string().min(1),
  voiceName: z.string().min(1),
  /** 对白 Clip 上已保存的逐句手动覆盖，供配音弹窗恢复每句选择。 */
  savedProviderId: z.string().max(80).optional(),
  savedVoiceId: z.string().max(120).optional(),
  currentStartFrame: z.number().int().nonnegative(),
  currentDurationFrames: z.number().int().positive(),
  manuallyTimed: z.boolean(),
  hasAudio: z.boolean(),
});
export type TtsPlanDialogue = z.infer<typeof ttsPlanDialogueSchema>;

export const ttsPlanSchema = z.object({
  projectId: z.string().uuid(),
  projectDurationFrames: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  dialogues: z.array(ttsPlanDialogueSchema),
  routing: z.array(ttsRoutingEntrySchema),
  protectedCount: z.number().int().nonnegative(),
  replacingCount: z.number().int().nonnegative(),
  warning: z.string().nullable(),
});
export type TtsPlan = z.infer<typeof ttsPlanSchema>;

export const ttsGenerateRequestSchema = ttsPlanRequestSchema.extend({
  confirmed: z.literal(true),
});
export type TtsGenerateRequest = z.infer<typeof ttsGenerateRequestSchema>;

export const ttsGeneratedItemSchema = z.object({
  dialogueId: z.string().min(1),
  audioAssetId: z.string().min(1),
  startFrame: z.number().int().nonnegative(),
  durationFrames: z.number().int().positive(),
  durationMs: z.number().positive(),
  providerId: z.string().min(1),
  voiceId: z.string().min(1),
  language: projectLanguageSchema,
});
export type TtsGeneratedItem = z.infer<typeof ttsGeneratedItemSchema>;

export const ttsSkippedItemSchema = z.object({
  dialogueId: z.string().min(1),
  reason: z.string(),
});
export type TtsSkippedItem = z.infer<typeof ttsSkippedItemSchema>;

export const ttsGenerateResponseSchema = z.object({
  data: z.object({
    stage: projectStageSchema,
    audio: audioAssetFileSchema,
    generated: z.array(ttsGeneratedItemSchema),
    skipped: z.array(ttsSkippedItemSchema),
    sceneDurations: z.array(z.object({ sceneId: z.string(), durationFrames: z.number().int().nonnegative() })),
    projectDurationFrames: z.number().int().nonnegative(),
  }),
});
export type TtsGenerateResponse = z.infer<typeof ttsGenerateResponseSchema>;
export type TtsGenerateResult = TtsGenerateResponse['data'];
