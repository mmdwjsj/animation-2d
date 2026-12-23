import { randomUUID } from 'node:crypto';

/** 生成稳定 ID：固定前缀 + 12 位十六进制，满足 stableIdSchema 字符集约束。 */
export function newId(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
