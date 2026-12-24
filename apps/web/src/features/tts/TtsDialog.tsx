import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PROJECT_LANGUAGE_LABELS,
  PROJECT_LANGUAGES,
  TTS_AUDIO,
  type Project,
  type ProjectLanguage,
  type TtsDialogueSetting,
  type TtsGenerateResult,
  type TtsPlan,
  type TtsPlanDialogue,
  type TtsProvider,
} from '@animation/shared';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { CheckboxField, ErrorBanner, NoticeBanner, NumberField, SelectField } from '../../components/fields';
import { getErrorMessage, ttsApi, type TtsParams } from '../../lib/api';
import { encodeVoiceChoice, engineSelectOptions, voiceSelectOptions } from './ttsOptions';

const EDGE_PROVIDER_ID = 'edge-tts';

export interface TtsDialogProps {
  open: boolean;
  projectId: string;
  project: Project;
  onClose: () => void;
  onGenerated: (result: TtsGenerateResult) => void;
}

/**
 * 配音弹窗（PRD 13）：先只读预览影响（plan），勾选确认后才生成（generate）。
 * 每句对白先自动匹配语言 / 引擎 / 音色，再允许逐句手动覆盖或单句重新生成；手动设置随生成写回该对白。
 */
export default function TtsDialog({ open, projectId, project, onClose, onGenerated }: TtsDialogProps) {
  const [providers, setProviders] = useState<TtsProvider[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);

  const [providerId, setProviderId] = useState('');
  const [language, setLanguage] = useState<'' | ProjectLanguage>('');
  const [voiceChoice, setVoiceChoice] = useState('');
  const [speed, setSpeed] = useState(1);
  const [settings, setSettings] = useState<Record<string, TtsDialogueSetting>>({});

  const [plan, setPlan] = useState<TtsPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planVersion, setPlanVersion] = useState(0);

  const [confirmed, setConfirmed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [resultSummary, setResultSummary] = useState<string | null>(null);
  const [hasGenerated, setHasGenerated] = useState(false);
  const planRequestRef = useRef(0);
  const seededRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    seededRef.current = false;
    setProviderId('');
    setLanguage('');
    setVoiceChoice('');
    setSpeed(1);
    setSettings({});
    setPlan(null);
    setPlanError(null);
    setPlanVersion(0);
    setConfirmed(false);
    setGenerateError(null);
    setResultSummary(null);
    setHasGenerated(false);
    setRegeneratingId(null);
    setProvidersLoading(true);
    setProvidersError(null);
    let cancelled = false;
    void ttsApi
      .providers()
      .then((list) => {
        if (!cancelled) setProviders(list);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setProvidersError(getErrorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setProvidersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const providerOptions = useMemo(() => engineSelectOptions(providers), [providers]);
  const voiceOptions = useMemo(
    () =>
      voiceSelectOptions(
        providers,
        providerId,
        language,
        providerId ? '引擎默认音色（按语言）' : '跟随自动路由的默认音色',
      ),
    [providers, providerId, language],
  );
  const selectedProvider = providers.find((item) => item.id === providerId) ?? null;
  const selectedVoice = voiceOptions.find((item) => item.value === voiceChoice) ?? null;
  const voiceId = selectedVoice?.voiceId ?? '';
  const settingList = useMemo(() => Object.values(settings), [settings]);

  const params = useMemo<TtsParams>(() => {
    const next: TtsParams = {};
    if (providerId) next.providerId = providerId;
    if (language) next.language = language;
    if (voiceId) next.voiceId = voiceId;
    if (speed !== 1) next.speed = speed;
    if (settingList.length > 0) next.dialogueSettings = settingList;
    return next;
  }, [providerId, language, voiceId, speed, settingList]);

  const paramsKey = JSON.stringify(params);

  const refreshPlan = useCallback(async () => {
    if (!open) return;
    const requestId = planRequestRef.current + 1;
    planRequestRef.current = requestId;
    setPlanning(true);
    setPlanError(null);
    try {
      const result = await ttsApi.plan(projectId, JSON.parse(paramsKey) as TtsParams);
      if (planRequestRef.current !== requestId) return;
      setPlan(result);
      if (!seededRef.current) {
        seededRef.current = true;
        const seeds: Record<string, TtsDialogueSetting> = {};
        for (const item of result.dialogues) {
          if (!item.savedProviderId && !item.savedVoiceId) continue;
          seeds[item.dialogueId] = {
            dialogueId: item.dialogueId,
            ...(item.savedProviderId ? { providerId: item.savedProviderId } : {}),
            ...(item.savedVoiceId ? { voiceId: item.savedVoiceId } : {}),
          };
        }
        if (Object.keys(seeds).length > 0) setSettings((prev) => ({ ...seeds, ...prev }));
      }
    } catch (cause) {
      if (planRequestRef.current !== requestId) return;
      setPlan(null);
      setPlanError(getErrorMessage(cause));
    } finally {
      if (planRequestRef.current === requestId) setPlanning(false);
    }
  }, [open, projectId, paramsKey]);

  useEffect(() => {
    if (!open) return;
    setConfirmed(false);
    setGenerateError(null);
    const timer = window.setTimeout(() => {
      void refreshPlan();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, paramsKey, planVersion, refreshPlan]);

  useEffect(() => {
    if (!open) return;
    setResultSummary(null);
  }, [open, paramsKey]);

  const languageOptions = useMemo(
    () => [
      { value: '', label: '全部语言（按对白语言分别路由）' },
      ...PROJECT_LANGUAGES.map((value) => ({ value, label: `仅${PROJECT_LANGUAGE_LABELS[value]}` })),
    ],
    [],
  );

  const hasEdgeRoute = Boolean(plan?.routing.some((entry) => entry.providerId === EDGE_PROVIDER_ID));
  const busy = generating || regeneratingId !== null;
  const canGenerate = Boolean(plan && plan.dialogues.length > 0 && confirmed && !busy && !planning);
  const canRegenerateRow = Boolean(confirmed && !busy && !planning);

  const commitSettings = (
    updater: (prev: Record<string, TtsDialogueSetting>) => Record<string, TtsDialogueSetting>,
  ) => {
    setSettings(updater);
    setConfirmed(false);
    setGenerateError(null);
    setResultSummary(null);
  };

  const handleProviderChange = (value: string) => {
    setProviderId(value);
    setVoiceChoice('');
  };

  const handleVoiceChange = (value: string) => {
    const option = voiceOptions.find((item) => item.value === value);
    if (!option) return;
    if (option.providerId) setProviderId(option.providerId);
    setVoiceChoice(value);
  };

  const handleLanguageChange = (value: string) => {
    const next = value as '' | ProjectLanguage;
    setLanguage(next);
    if (selectedVoice && (next && selectedVoice.language !== next)) setVoiceChoice('');
  };

  const handleDialogueLanguageChange = (dialogue: TtsPlanDialogue, nextLanguage: ProjectLanguage) => {
    commitSettings((prev) => {
      const current = prev[dialogue.dialogueId] ?? { dialogueId: dialogue.dialogueId };
      const next: TtsDialogueSetting = { dialogueId: dialogue.dialogueId, language: nextLanguage };
      if (current.providerId) {
        const provider = providers.find((item) => item.id === current.providerId);
        if (provider?.languages.includes(nextLanguage)) {
          next.providerId = current.providerId;
          const voice = provider.voices.find((item) => item.id === current.voiceId);
          if (voice && voice.language === nextLanguage) next.voiceId = current.voiceId;
        }
      }
      return { ...prev, [dialogue.dialogueId]: next };
    });
  };

  const handleDialogueProviderChange = (dialogueId: string, nextProviderId: string) => {
    commitSettings((prev) => {
      const current = prev[dialogueId] ?? { dialogueId };
      const next: TtsDialogueSetting = { dialogueId };
      if (current.language) next.language = current.language;
      if (nextProviderId) next.providerId = nextProviderId;
      return { ...prev, [dialogueId]: next };
    });
  };

  const handleDialogueVoiceChange = (dialogueId: string, nextProviderId: string, nextVoiceId: string) => {
    commitSettings((prev) => {
      const current = prev[dialogueId] ?? { dialogueId };
      const next: TtsDialogueSetting = { dialogueId };
      if (current.language) next.language = current.language;
      const resolvedProviderId = nextProviderId || current.providerId;
      if (resolvedProviderId) next.providerId = resolvedProviderId;
      if (nextVoiceId) next.voiceId = nextVoiceId;
      return { ...prev, [dialogueId]: next };
    });
  };

  const applyResult = (result: TtsGenerateResult, singleId?: string) => {
    if (result.generated.length === 0) {
      setGenerateError(result.skipped[0]?.reason ?? '没有生成任何配音。');
      return;
    }
    onGenerated(result);
    setHasGenerated(true);
    const skippedText =
      result.skipped.length > 0
        ? `跳过 ${result.skipped.length} 句（${result.skipped[0]?.reason ?? '原因未知'}）`
        : '';
    setResultSummary(
      singleId
        ? `已重新生成该句${skippedText ? `，${skippedText}` : ''}；时间轴已按真实音频时长更新。`
        : `已生成 ${result.generated.length} 句${skippedText ? `，${skippedText}` : ''}；时间轴已按真实音频时长更新。`,
    );
    setGenerateError(null);
    setConfirmed(false);
    setPlanVersion((value) => value + 1);
  };

  const generate = async (dialogueIds?: string[]) => {
    if (!plan || busy) return;
    if (dialogueIds) setRegeneratingId(dialogueIds[0] ?? null);
    else setGenerating(true);
    setGenerateError(null);
    setResultSummary(null);
    try {
      const result = await ttsApi.generate(projectId, {
        ...params,
        ...(dialogueIds ? { dialogueIds } : {}),
      });
      applyResult(result, dialogueIds?.[0]);
    } catch (cause) {
      setGenerateError(getErrorMessage(cause));
    } finally {
      setGenerating(false);
      setRegeneratingId(null);
    }
  };

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={busy}>
        {hasGenerated ? '完成' : '取消'}
      </Button>
      <Button variant="primary" disabled={!canGenerate} loading={generating} onClick={() => void generate()}>
        {hasGenerated ? '重新生成全部配音' : '生成配音'}
      </Button>
    </>
  );

  return (
    <Modal
      open={open}
      title="生成配音"
      onClose={busy ? () => undefined : onClose}
      widthClass="w-[860px]"
      footer={footer}
    >
      <div className="space-y-3">
        {providersError && <ErrorBanner message={`加载配音引擎失败：${providersError}`} />}
        <div className="grid grid-cols-4 gap-3">
          <SelectField
            label="默认配音引擎"
            value={providerId}
            disabled={providersLoading || busy}
            onChange={handleProviderChange}
            options={providerOptions}
          />
          <SelectField
            label="生成范围"
            value={language}
            disabled={busy}
            onChange={handleLanguageChange}
            options={languageOptions}
          />
          <SelectField
            label="默认音色"
            value={voiceChoice}
            disabled={providersLoading || busy}
            onChange={handleVoiceChange}
            options={voiceOptions}
          />
          <NumberField
            label="语速（0.5..2，1 为默认）"
            value={speed}
            min={TTS_AUDIO.minSpeed}
            max={TTS_AUDIO.maxSpeed}
            step={0.05}
            disabled={busy}
            onChange={setSpeed}
          />
        </div>
        <p className="text-[11px] leading-4 text-muted">
          每一句对白都会先按语言与角色设置自动匹配；可在单句上单独改语言、引擎与音色（不选引擎也能直接选音色，会同时确定该句引擎），确认影响后点该句「重新生成」或底部「生成配音」。
        </p>

        {selectedProvider && (
          <p className="text-[11px] leading-4 text-muted">
            {selectedProvider.name}：{selectedProvider.description || '（无描述）'} · 支持语言：
            {selectedProvider.languages.map((item) => PROJECT_LANGUAGE_LABELS[item]).join(' / ')} · 默认速度{' '}
            {selectedProvider.defaultSpeed}
          </p>
        )}
        {selectedProvider?.available === false && (
          <NoticeBanner tone="warning">
            所选引擎当前不可用：{selectedProvider.availabilityReason ?? '原因未知'}。请改用其他引擎或「本地音色（离线）」。
          </NoticeBanner>
        )}
        {hasEdgeRoute && (
          <NoticeBanner tone="warning">
            当前路由包含在线引擎 Edge TTS：会把台词文本发送到公网微软语音服务，请确认已了解并同意后再生成。
          </NoticeBanner>
        )}
        {planError && <ErrorBanner message={planError} />}

        {planning && !plan && <p className="text-xs text-muted">正在计算配音影响预览…</p>}

        {plan && (
          <>
            <div className="rounded border border-line bg-subtle px-3 py-2 text-[11px] leading-5 text-ink">
              <div>
                影响范围：{plan.sceneCount} 个场景 · {plan.dialogues.length} 句对白 · 将替换旧音频 {plan.replacingCount} 条 ·
                手动定时保护 {plan.protectedCount} 句（只延长不缩短、起始帧不动）
              </div>
              <div className="mt-1 space-y-0.5 text-muted">
                {plan.routing.length === 0 && <div>没有可配音的对白。</div>}
                {plan.routing.map((entry) => (
                  <div key={`${entry.language}|${entry.providerId}|${entry.voiceId}`}>
                    路由：{PROJECT_LANGUAGE_LABELS[entry.language]} → {entry.providerName} / {entry.voiceName} × {entry.count} 句
                  </div>
                ))}
              </div>
            </div>
            {plan.warning && <NoticeBanner tone="warning">{plan.warning}</NoticeBanner>}

            <div className="max-h-[32vh] space-y-1.5 overflow-y-auto pr-1">
              {plan.dialogues.map((item) => (
                <DialogueRow
                  key={item.dialogueId}
                  dialogue={item}
                  providers={providers}
                  setting={settings[item.dialogueId]}
                  busy={busy}
                  canRegenerate={canRegenerateRow}
                  regenerating={regeneratingId === item.dialogueId}
                  onLanguageChange={(next) => handleDialogueLanguageChange(item, next)}
                  onProviderChange={(next) => handleDialogueProviderChange(item.dialogueId, next)}
                  onVoiceChange={(nextProviderId, nextVoiceId) =>
                    handleDialogueVoiceChange(item.dialogueId, nextProviderId, nextVoiceId)
                  }
                  onRegenerate={() => void generate([item.dialogueId])}
                />
              ))}
              {plan.dialogues.length === 0 && (
                <p className="rounded border border-line px-2 py-3 text-center text-[11px] text-muted">
                  {language
                    ? `当前生成范围（${PROJECT_LANGUAGE_LABELS[language]}）内没有可生成配音的对白。`
                    : '项目中没有可生成配音的对白 Clip。请先在舞台时间轴添加对白，或从剧本应用到舞台。'}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <CheckboxField
                label="我已确认以上影响：生成后会按配音真实时长回写对白时长，并自动重排未手动定时的对白（单句重新生成同样适用）"
                checked={confirmed}
                disabled={busy || plan.dialogues.length === 0}
                onChange={setConfirmed}
              />
              <p className="text-[11px] leading-4 text-muted">
                当前项目语言：{PROJECT_LANGUAGE_LABELS[project.language]} · 逐句手动设置会随生成写回该对白，下次打开仍然保留；单句失败只会跳过该句，其余对白继续生成。
              </p>
              {resultSummary && <NoticeBanner tone="success">{resultSummary}</NoticeBanner>}
              {generateError && <ErrorBanner message={generateError} onClose={() => setGenerateError(null)} />}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

interface DialogueRowProps {
  dialogue: TtsPlanDialogue;
  providers: readonly TtsProvider[];
  setting: TtsDialogueSetting | undefined;
  busy: boolean;
  canRegenerate: boolean;
  regenerating: boolean;
  onLanguageChange: (next: ProjectLanguage) => void;
  onProviderChange: (next: string) => void;
  onVoiceChange: (nextProviderId: string, nextVoiceId: string) => void;
  onRegenerate: () => void;
}

/** 单句一行：自动匹配结果 + 手动覆盖语言 / 引擎 / 音色 + 单句重新生成。 */
function DialogueRow({
  dialogue,
  providers,
  setting,
  busy,
  canRegenerate,
  regenerating,
  onLanguageChange,
  onProviderChange,
  onVoiceChange,
  onRegenerate,
}: DialogueRowProps) {
  const language = setting?.language ?? dialogue.language;
  const manualProviderId = setting?.providerId ?? '';
  const providerCandidates = providers.filter((item) => item.languages.includes(language));
  const hasCurrentProvider = !manualProviderId || providerCandidates.some((item) => item.id === manualProviderId);
  const effectiveProviderId = manualProviderId || dialogue.providerId;
  const voiceOptions = voiceSelectOptions(
    providers,
    effectiveProviderId,
    language,
    `自动（当前：${dialogue.voiceName || '默认音色'}）`,
  );
  const voiceChoice = setting?.voiceId ? encodeVoiceChoice(effectiveProviderId, setting.voiceId) : '';
  const voiceChoiceExists = voiceOptions.some((item) => item.value === voiceChoice);
  const voiceSelectValue = voiceChoice ? (voiceChoiceExists ? voiceChoice : '__saved__') : '';
  const manual = Boolean(setting?.language || setting?.providerId || setting?.voiceId);

  return (
    <div
      data-testid="tts-plan-dialogue"
      data-dialogue-id={dialogue.dialogueId}
      className="rounded border border-line/70 bg-subtle px-2.5 py-2 text-[11px]"
    >
      <div className="flex items-center gap-2">
        {dialogue.sceneName && (
          <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted" title="所属场景">
            {dialogue.sceneName}
          </span>
        )}
        <span className="w-16 shrink-0 truncate text-ink" title={dialogue.characterName}>
          {dialogue.characterName}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted" title={dialogue.text}>
          {dialogue.text}
        </span>
        <span
          className="shrink-0 tabular-nums text-muted"
          title={`当前起始帧 ${dialogue.currentStartFrame}，时长 ${dialogue.currentDurationFrames} 帧`}
        >
          起 {dialogue.currentStartFrame} · 长 {dialogue.currentDurationFrames}
        </span>
        {dialogue.manuallyTimed && (
          <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-warning">手动定时</span>
        )}
        {dialogue.hasAudio && (
          <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-accent">已有音频</span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <select
          aria-label="该句语言"
          data-testid="tts-dialogue-language"
          className="h-7 rounded border border-line bg-page px-1.5 text-[11px] text-ink disabled:opacity-60"
          value={language}
          disabled={busy}
          onChange={(event) => onLanguageChange(event.target.value as ProjectLanguage)}
        >
          {PROJECT_LANGUAGES.map((item) => (
            <option key={item} value={item}>
              {PROJECT_LANGUAGE_LABELS[item]}
            </option>
          ))}
        </select>
        <select
          aria-label="该句 TTS 引擎"
          data-testid="tts-dialogue-provider"
          className="h-7 max-w-[170px] rounded border border-line bg-page px-1.5 text-[11px] text-ink disabled:opacity-60"
          value={manualProviderId}
          disabled={busy}
          onChange={(event) => onProviderChange(event.target.value)}
        >
          <option value="">自动（按语言路由）</option>
          {!hasCurrentProvider && <option value={manualProviderId}>{manualProviderId}（引擎不可用）</option>}
          {providerCandidates.map((item) => (
            <option key={item.id} value={item.id} disabled={item.available === false}>
              {item.name}
              {item.available === false ? ' · 不可用' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="该句音色"
          data-testid="tts-dialogue-voice"
          className="h-7 max-w-[200px] rounded border border-line bg-page px-1.5 text-[11px] text-ink disabled:opacity-60"
          value={voiceSelectValue}
          disabled={busy}
          onChange={(event) => {
            const value = event.target.value;
            if (!value || value === '__saved__') {
              onVoiceChange('', '');
              return;
            }
            const option = voiceOptions.find((item) => item.value === value);
            if (option?.providerId && option.voiceId) onVoiceChange(option.providerId, option.voiceId);
          }}
        >
          {voiceOptions.map((item) => (
            <option key={item.value || '__auto__'} value={item.value}>
              {item.label}
            </option>
          ))}
          {voiceChoice && !voiceChoiceExists && (
            <option value="__saved__">{setting?.voiceId}（已保存音色）</option>
          )}
        </select>
        <span className="min-w-0 flex-1 truncate text-[10px] text-muted" title={`实际使用：${dialogue.providerName} / ${dialogue.voiceName}`}>
          实际：{dialogue.providerName} / {dialogue.voiceName}
        </span>
        {manual && (
          <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">手动</span>
        )}
        <Button
          className="ml-auto h-7 px-2 text-[11px]"
          loading={regenerating}
          disabled={!canRegenerate || (busy && !regenerating)}
          title={!canRegenerate ? '请先勾选下方确认项' : '按当前逐句设置为这一句重新生成配音'}
          onClick={onRegenerate}
        >
          重新生成
        </Button>
      </div>
    </div>
  );
}
