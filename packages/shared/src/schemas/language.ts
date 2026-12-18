import { z } from 'zod';
import { DEFAULT_PROJECT_LANGUAGE, PROJECT_LANGUAGES, type ProjectLanguage } from '../constants';

/**
 * 语言是第一版的一等维度：中文、泰语、英文并列。
 *
 * 语言只影响配音引擎 / 音色路由与字幕排版，不改变确定性剧本解析规则，
 * 也不做界面国际化（界面文案始终中文）；旧数据缺字段一律回落默认语言，零迁移。
 */
export const projectLanguageSchema = z.enum(PROJECT_LANGUAGES);
export type { ProjectLanguage };

/** 安全归一化：外部输入或旧数据缺字段 / 非法值一律回落到指定默认。 */
export function resolveLanguage(
  value: unknown,
  fallback: ProjectLanguage = DEFAULT_PROJECT_LANGUAGE,
): ProjectLanguage {
  const parsed = projectLanguageSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

/**
 * 对白语言：显式字段优先，否则继承舞台（项目）默认语言。
 * 支持同一项目内中泰混排，但剧本解析器仍按既有确定性规则工作。
 */
export function resolveDialogueLanguage(
  dialogueLanguage: unknown,
  stageLanguage: unknown,
): ProjectLanguage {
  const inherited = resolveLanguage(stageLanguage);
  return resolveLanguage(dialogueLanguage, inherited);
}

/**
 * 从文本字符构成推断语言：泰文字符、汉字、拉丁字母分别计数，取多数。
 *
 * 只用于给对白一个合理初值，解决「中文项目里混入泰文句/英文句被强行送进中文引擎」
 * 这类明显错配；数字、纯标点无法可靠判断时返回 null，交由项目默认语言决定。
 * 这是确定性字符统计，不是 AI 猜测，也不改变剧本解析规则。
 */
export function detectTextLanguage(text: string): ProjectLanguage | null {
  const thaiCount = text.match(/[\u0E00-\u0E7F]/gu)?.length ?? 0;
  const hanCount = text.match(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu)?.length ?? 0;
  const latinCount = text.match(/[A-Za-z]/gu)?.length ?? 0;
  if (thaiCount === 0 && hanCount === 0) return latinCount > 0 ? 'en' : null;
  return thaiCount > hanCount ? 'th' : 'zh';
}
