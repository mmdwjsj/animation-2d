import {
  PROJECT_LANGUAGE_LABELS,
  type ProjectLanguage,
  type TtsProvider,
} from '@animation/shared';

export interface TtsSelectOption {
  value: string;
  label: string;
}

export interface TtsVoiceOption extends TtsSelectOption {
  providerId: string;
  voiceId: string;
  /** null 表示默认音色占位项。 */
  language: ProjectLanguage | null;
}

/** 音色选项的复合值：选中一个音色时同时确定它所属的引擎。 */
export function encodeVoiceChoice(providerId: string, voiceId: string): string {
  return `${providerId}::${voiceId}`;
}

export function engineSelectOptions(
  providers: readonly TtsProvider[],
  autoLabel = '自动路由（按对白语言选择默认可用引擎）',
): TtsSelectOption[] {
  return [
    { value: '', label: autoLabel },
    ...providers.map((provider) => ({
      value: provider.id,
      label: `${provider.name}${
        provider.available === false ? `（不可用：${provider.availabilityReason ?? '原因未知'}）` : ''
      }`,
    })),
  ];
}

/**
 * 音色下拉：
 * - 显式选了引擎时只列出该引擎的音色；
 * - 未选引擎（自动路由）时列出所有可用引擎的音色，选音色会同时确定引擎；
 * - 始终保留「默认音色」占位项，避免音色下拉被禁用而无法选择。
 */
export function voiceSelectOptions(
  providers: readonly TtsProvider[],
  providerId: string,
  language: '' | ProjectLanguage,
  defaultLabel = providerId ? '引擎默认音色（按语言）' : '跟随自动路由的默认音色',
): TtsVoiceOption[] {
  const pool = providerId
    ? providers.filter((provider) => provider.id === providerId)
    : providers.filter((provider) => provider.available !== false);
  const options: TtsVoiceOption[] = [
    { value: '', label: defaultLabel, providerId: '', voiceId: '', language: null },
  ];
  for (const provider of pool) {
    for (const voice of provider.voices) {
      if (language && voice.language !== language) continue;
      options.push({
        value: encodeVoiceChoice(provider.id, voice.id),
        label: providerId
          ? `${voice.name}（${PROJECT_LANGUAGE_LABELS[voice.language]}）`
          : `${provider.name} · ${voice.name}（${PROJECT_LANGUAGE_LABELS[voice.language]}）`,
        providerId: provider.id,
        voiceId: voice.id,
        language: voice.language,
      });
    }
  }
  return options;
}

/** 已保存的角色音色只有 voiceId 时，推断它属于哪个引擎。 */
export function findVoiceProviderId(providers: readonly TtsProvider[], voiceId: string): string | null {
  if (!voiceId) return null;
  for (const provider of providers) {
    if (provider.voices.some((voice) => voice.id === voiceId)) return provider.id;
  }
  return null;
}
