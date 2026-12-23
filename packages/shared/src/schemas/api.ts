import { z } from 'zod';

/** 统一 API 错误码。 */
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'PROJECT_NOT_FOUND',
  'ASSET_NOT_FOUND',
  'ASSET_REFERENCED',
  'VERSION_UNRESOLVED',
  'TTS_FAILED',
  'RENDER_FAILED',
  'PROJECT_IO_ERROR',
  'IMPORT_FAILED',
  'SCRIPT_PARSE_ERROR',
  'CONFLICT',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const settingsSchema = z.object({
  projectsRoot: z.string(),
  databaseFile: z.string(),
  fps: z.number(),
  width: z.number(),
  height: z.number(),
  aspectRatio: z.string(),
  appVersion: z.string(),
  nodeVersion: z.string(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const settingsResponseSchema = z.object({ data: settingsSchema });
