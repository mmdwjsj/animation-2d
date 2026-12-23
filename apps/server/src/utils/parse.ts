import type { z } from 'zod';
import { errors } from '../errors';

/** 统一校验入口：失败时转换为可读的 VALIDATION_ERROR，而不是把 ZodError 冒泡到通用错误。 */
export function parseOrThrow<S extends z.ZodTypeAny>(schema: S, value: unknown, label: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw errors.validation(issue ? `${label}：${issue.message}` : `${label}。`);
  }
  return parsed.data;
}
