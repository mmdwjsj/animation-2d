import { z } from 'zod';
import { PROJECT_DEFAULTS } from '../constants';

/**
 * 视频导出契约（沿用 V1.2 导出体验：校验 → 任务 → 真实进度 → 音频合成 → 完成）。
 * V1.2.3 新增：每次导出任务固定一个不可变快照 snapshotId（PRD 9.4）。
 */

export const RENDER_RESOLUTIONS = [
  { id: '1080x1920', width: 1080, height: 1920, label: '1080 × 1920（原画质）' },
  { id: '720x1280', width: 720, height: 1280, label: '720 × 1280' },
  { id: '540x960', width: 540, height: 960, label: '540 × 960（快速预览）' },
] as const;
export type RenderResolutionId = (typeof RENDER_RESOLUTIONS)[number]['id'];

export const RENDER_FPS_OPTIONS = [24, 30, 60] as const;

export const RENDER_SCOPES = ['all', 'active'] as const;
export type RenderScope = (typeof RENDER_SCOPES)[number];
export const RENDER_SCOPE_LABELS: Record<RenderScope, string> = {
  all: '全部场景（按顺序拼接）',
  active: '仅当前场景',
};

export const RENDER_QUALITIES = [
  { id: 'draft', label: '草稿（最快）', crf: 28 },
  { id: 'standard', label: '标准', crf: 23 },
  { id: 'high', label: '高画质', crf: 18 },
] as const;
export type RenderQualityId = (typeof RENDER_QUALITIES)[number]['id'];

export const renderFileNameSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/, '文件名只能包含中英文、数字、下划线和连字符。');

export const renderOutputDirSchema = z
  .string()
  .max(60)
  .regex(/^renders(?:\/[a-zA-Z0-9_\-\u4e00-\u9fa5]+)*$/, '输出目录必须位于项目 renders/ 内。')
  .default('renders');

export const renderConfigSchema = z.object({
  fileName: renderFileNameSchema.default('animation'),
  resolution: z.enum(RENDER_RESOLUTIONS.map((item) => item.id) as [RenderResolutionId, ...RenderResolutionId[]]),
  fps: z
    .number()
    .int()
    .refine(
      (value): value is (typeof RENDER_FPS_OPTIONS)[number] => (RENDER_FPS_OPTIONS as readonly number[]).includes(value),
      '帧率只支持 24 / 30 / 60。',
    ),
  quality: z.enum(RENDER_QUALITIES.map((item) => item.id) as [RenderQualityId, ...RenderQualityId[]]),
  outputDir: renderOutputDirSchema,
  scope: z.enum(RENDER_SCOPES).default('all'),
});
export type RenderConfig = z.infer<typeof renderConfigSchema>;

export const DEFAULT_RENDER_CONFIG: RenderConfig = renderConfigSchema.parse({
  fileName: 'animation',
  resolution: '1080x1920',
  fps: PROJECT_DEFAULTS.fps,
  quality: 'standard',
  outputDir: 'renders',
  scope: 'all',
});

export const RENDER_CHECK_IDS = ['project', 'assets', 'dialogues', 'audio', 'timeline'] as const;
export type RenderCheckId = (typeof RENDER_CHECK_IDS)[number];

export const renderCheckSchema = z.object({
  id: z.enum(RENDER_CHECK_IDS),
  label: z.string(),
  ok: z.boolean(),
  blocking: z.boolean(),
  detail: z.string(),
});
export type RenderCheck = z.infer<typeof renderCheckSchema>;

export const renderSceneSpanSchema = z.object({
  sceneId: z.string().min(1),
  sceneName: z.string().min(1),
  startFrame: z.number().int().nonnegative(),
  durationFrames: z.number().int().positive(),
  endFrame: z.number().int().positive(),
});
export type RenderSceneSpan = z.infer<typeof renderSceneSpanSchema>;

export const renderTransitionSchema = z.object({
  fromSceneName: z.string().min(1),
  toSceneName: z.string().min(1),
  durationFrames: z.number().int().positive(),
  exportFrames: z.number().int().positive(),
});
export type RenderTransition = z.infer<typeof renderTransitionSchema>;

export const renderValidationSchema = z.object({
  projectId: z.string().uuid(),
  sceneId: z.string().nullable(),
  scope: z.enum(RENDER_SCOPES),
  sceneCount: z.number().int().nonnegative(),
  sceneSpans: z.array(renderSceneSpanSchema),
  sceneTransitions: z.array(renderTransitionSchema).default([]),
  checks: z.array(renderCheckSchema),
  canRender: z.boolean(),
  totalFrames: z.number().int().nonnegative(),
  projectDurationFrames: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  /** 统一可用性检查问题（阻断/提示），定位到素材或 Clip。 */
  issues: z.array(z.unknown()).default([]),
});
export type RenderValidation = z.infer<typeof renderValidationSchema>;

export const RENDER_JOB_STAGES = ['preparing', 'rendering', 'muxing', 'completed', 'failed'] as const;
export type RenderJobStage = (typeof RENDER_JOB_STAGES)[number];

export const RENDER_STAGE_LABELS: Record<RenderJobStage, string> = {
  preparing: '准备中',
  rendering: '渲染中',
  muxing: '音频合成中',
  completed: '完成',
  failed: '失败',
};

export const renderJobErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export const renderJobSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  /** 导出任务固定的不可变快照 ID。 */
  snapshotId: z.string().nullable().default(null),
  stage: z.enum(RENDER_JOB_STAGES),
  progress: z.number().min(0).max(1).nullable(),
  framesRendered: z.number().int().nonnegative(),
  totalFrames: z.number().int().nonnegative(),
  message: z.string(),
  config: renderConfigSchema,
  outputFile: z.string().nullable(),
  error: renderJobErrorSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RenderJob = z.infer<typeof renderJobSchema>;

export const renderRequestSchema = z.object({
  projectId: z.string().uuid(),
  config: renderConfigSchema,
});
export type RenderRequest = z.infer<typeof renderRequestSchema>;

export const renderJobResponseSchema = z.object({ data: renderJobSchema });
export const renderValidationResponseSchema = z.object({ data: renderValidationSchema });

export function resampleFrames(projectFrames: number, exportFps: number): number {
  const safe = Math.max(1, Math.floor(exportFps));
  return Math.max(1, Math.ceil((Math.max(0, projectFrames) * safe) / PROJECT_DEFAULTS.fps));
}

export function videoFrameToProjectFrame(videoFrame: number, exportFps: number): number {
  const safe = Math.max(1, Math.floor(exportFps));
  return Math.max(0, Math.floor((videoFrame * PROJECT_DEFAULTS.fps) / safe));
}

export function resolutionById(id: RenderResolutionId): (typeof RENDER_RESOLUTIONS)[number] {
  return RENDER_RESOLUTIONS.find((item) => item.id === id) ?? RENDER_RESOLUTIONS[0];
}

export function qualityById(id: RenderQualityId): (typeof RENDER_QUALITIES)[number] {
  return RENDER_QUALITIES.find((item) => item.id === id) ?? RENDER_QUALITIES[1];
}
