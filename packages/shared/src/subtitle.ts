import { SUBTITLE_TYPOGRAPHY } from './constants';
import type { ProjectLanguage } from './constants';

/**
 * 字幕排版纯函数（Web 预览与 Remotion 成品共用，避免两处规则漂移）。
 *
 * 泰文没有空格分词，且元音 / 声调符号是跟随基字符的组合标记：
 * 断行必须按 grapheme cluster，否则会把「ก + ะ」拆到两行导致字形破碎；
 * 行高也要更大，给上下标字符留出空间（PRD 双语适配）。
 */

const segmenters = new Map<string, Intl.Segmenter>();

interface SubtitleUnit {
  text: string;
  /** 该单元占用的行宽：字/字素簇记 1，英文词按字符数记，避免长单词挤爆一行。 */
  weight: number;
}

/** 中文按码点切；泰文按字素簇切（Intl.Segmenter 不可用时按码点兜底）。 */
function graphemes(text: string, language: ProjectLanguage): string[] {
  if (language === 'zh') return Array.from(text);
  try {
    let segmenter = segmenters.get(language);
    if (!segmenter) {
      segmenter = new Intl.Segmenter('th', { granularity: 'grapheme' });
      segmenters.set(language, segmenter);
    }
    return Array.from(segmenter.segment(text), (item) => item.segment);
  } catch {
    return Array.from(text);
  }
}

/** 英文按空格分词；显式换行独立成单元，保证与中泰通道行为一致。 */
function unitsOf(text: string, language: ProjectLanguage): SubtitleUnit[] {
  if (SUBTITLE_TYPOGRAPHY[language].wrapBy !== 'word') {
    return graphemes(text, language).map((unit) => ({ text: unit, weight: 1 }));
  }
  const units: SubtitleUnit[] = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    for (const word of line.match(/\S+\s*|\s+/gu) ?? []) {
      const trimmed = word.trim();
      units.push({ text: word, weight: trimmed === '' ? 1 : Array.from(trimmed).length });
    }
    if (index < lines.length - 1) units.push({ text: '\n', weight: 0 });
  });
  return units;
}

/**
 * 按每行最大字素簇数断行；保留显式换行，最多保留 maxLines 行，
 * 超出部分不截断内容而是合并到末行，避免台词丢失。
 */
export function wrapSubtitle(
  text: string,
  language: ProjectLanguage,
  maxUnitsPerLine = 18,
): string[] {
  const limit = Math.max(1, Math.floor(maxUnitsPerLine));
  const typography = SUBTITLE_TYPOGRAPHY[language];
  const byWord = typography.wrapBy === 'word';
  const lines: string[] = [];
  let current = '';
  let units = 0;
  const flush = (): void => {
    const value = byWord ? current.trimEnd() : current;
    if (value) lines.push(value);
    current = '';
    units = 0;
  };

  for (const unit of unitsOf(text, language)) {
    if (unit.text === '\n') {
      flush();
      continue;
    }
    if (units + unit.weight > limit && current) flush();
    current += unit.text;
    units += unit.weight;
  }
  flush();

  if (lines.length <= typography.maxLines) return lines;
  const kept = lines.slice(0, typography.maxLines - 1);
  kept.push(lines.slice(typography.maxLines - 1).join(byWord ? ' ' : ''));
  return kept;
}

/** 泰文行高更大，避免上下标元音与声调符号被裁切。 */
export function subtitleLineHeight(language: ProjectLanguage, fontSize: number): number {
  return fontSize * SUBTITLE_TYPOGRAPHY[language].lineHeightRatio;
}

/**
 * 按台词实际文字检测排版语言：泰文码点（U+0E00–U+0E7F）优先按泰文排版；
 * 汉字按中文排版；纯拉丁字母文本按英文（按词断行）。
 * Web 预览与 Remotion 成品共用此规则，保证同一句台词两端断行一致；
 * 数据层的 language 字段只用于 TTS 引擎路由，不参与字形排版。
 */
export function detectSubtitleLanguage(text: string): ProjectLanguage {
  if (/[\u0E00-\u0E7F]/u.test(text)) return 'th';
  if (/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u.test(text)) return 'zh';
  if (/[A-Za-z]/u.test(text)) return 'en';
  return 'zh';
}
