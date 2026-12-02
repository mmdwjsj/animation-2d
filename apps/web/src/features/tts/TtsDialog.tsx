import {
  DEFAULT_TTS_PROVIDER_BY_LANGUAGE,
  PROJECT_LANGUAGES,
  PROJECT_LANGUAGE_LABELS,
  type ProjectLanguage,
  type TtsDialogueSetting,
  type TtsGeneratedItem,
  type TtsGenerateResult,
  type TtsPlan,
  type TtsPlanDialogue,
  type TtsProvider,
} from '@animation/shared';
import { useEffect, useMemo, useState } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { audioFileUrl, getErrorMessage, ttsApi } from '../../lib/api';

/**
 * 生成配音弹窗（PRD 7.2 / 12.3 / 13，双语扩展）。
 *
 * 流程严格遵循「先预览影响 → 用户确认 → 才写动画数据」：
 * 打开时先探测各 TTS 引擎可用性，再调用只读的 plan；confirmed 由前端在点击生成时唯一附加。
 *
 * 语言与引擎的两级选择：
 * - 项目默认语言在创建项目时选定，决定每句对白的默认语言；
 * - 每句对白都有独立的「语言」与「TTS 引擎」下拉，默认按语言推荐
 *   （泰语 → Kokoro，中文 → Windows SAPI），用户发现效果不对可单句切换后立即重新生成；
 * - 切换只影响该句，通过 dialogueSettings 提交，生成成功后写回该句对白，下次打开仍然生效。
 */
interface TtsDialogProps {
  open: boolean;
  projectId: string;
  providers: TtsProvider[];
  onClose: () => void;
  /** 生成成功后把服务端已保存的动画数据与音频索引交给工作台。 */
  onGenerated: (result: TtsGenerateResult) => void;
}

export default function TtsDialog({
  open,
  projectId,
  providers,
  onClose,
  onGenerated,
}: TtsDialogProps) {
  /** 打开弹窗时刷新出的引擎列表（含 available / availabilityReason）。 */
  const [engineList, setEngineList] = useState<TtsProvider[]>(providers);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);

  /** 空字符串 = 按语言自动路由；非空 = 用户显式指定全局引擎。 */
  const [providerId, setProviderId] = useState('');
  const [voiceId, setVoiceId] = useState('');
  /** 空字符串 = 全部语言；否则只生成指定语言的对白。 */
  const [language, setLanguage] = useState<ProjectLanguage | ''>('');
  const [speed, setSpeed] = useState(1);
  /** 逐句覆盖：只记录用户显式改过的语言 / 引擎。 */
  const [settings, setSettings] = useState<Record<string, TtsDialogueSetting>>({});

  const [plan, setPlan] = useState<TtsPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<TtsGeneratedItem[]>([]);
  const [skipped, setSkipped] = useState<Array<{ dialogueId: string; reason: string }>>([]);
  const [generated, setGenerated] = useState(false);

  const providerById = useMemo(
    () => new Map(engineList.map((item) => [item.id, item])),
    [engineList],
  );
  const isAvailable = (provider: TtsProvider) => provider.available !== false;
  const explicitProvider = providerId ? providerById.get(providerId) ?? null : null;
  const speedProvider = explicitProvider ?? engineList[0] ?? null;

  // 打开弹窗：重置本次会话状态，并重新探测「哪些 TTS 当前可用」。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSettings({});
    setItems([]);
    setSkipped([]);
    setGenerated(false);
    setError(null);
    setDetectError(null);
    setDetecting(true);
    void ttsApi
      .providers()
      .then((next) => {
        if (!cancelled) setEngineList(next);
      })
      .catch((cause) => {
        if (!cancelled) setDetectError(getErrorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setDetecting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 显式选择全局引擎后，把音色初始化为该引擎的默认值。
  useEffect(() => {
    if (!explicitProvider) return;
    if (!voiceId || !explicitProvider.voices.some((voice) => voice.id === voiceId)) {
      setVoiceId(explicitProvider.defaultVoiceId);
    }
  }, [explicitProvider, voiceId]);

  useEffect(() => {
    if (speedProvider && speed === 1 && speedProvider.defaultSpeed !== 1) {
      setSpeed(speedProvider.defaultSpeed);
    }
  }, [speedProvider, speed]);

  const settingList = useMemo(() => Object.values(settings), [settings]);

  /** 请求参数：自动路由时省略 providerId / voiceId，交由服务端按语言决定。 */
  const params = useMemo(
    () => ({
      ...(providerId ? { providerId } : {}),
      ...(language ? { language: language as ProjectLanguage } : {}),
      ...(providerId && voiceId ? { voiceId } : {}),
      speed,
      ...(settingList.length > 0 ? { dialogueSettings: settingList } : {}),
    }),
    [providerId, language, voiceId, speed, settingList],
  );

  // 参数或打开状态变化时重新做只读影响预览（250ms 合并逐句连续改动），绝不在此写盘。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPlanning(true);
    const timer = window.setTimeout(() => {
      void ttsApi
        .plan(projectId, params)
        .then((next) => {
          if (cancelled) return;
          setPlan(next);
          setPlanError(null);
        })
        .catch((cause) => {
          if (!cancelled) setPlanError(getErrorMessage(cause));
        })
        .finally(() => {
          if (!cancelled) setPlanning(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, projectId, params]);

  const applyResult = (result: TtsGenerateResult) => {
    onGenerated(result);
    setItems((current) => {
      const map = new Map(current.map((item) => [item.dialogueId, item]));
      for (const item of result.generated) map.set(item.dialogueId, item);
      return [...map.values()];
    });
    setSkipped(result.skipped);
    setGenerated(true);
    setError(null);
  };

  const generate = async (dialogueIds?: string[]) => {
    setError(null);
    if (dialogueIds) setRegeneratingId(dialogueIds[0]);
    else setGenerating(true);
    try {
      const result = await ttsApi.generate({
        projectId,
        ...params,
        ...(dialogueIds ? { dialogueIds } : {}),
      });
      applyResult(result);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setGenerating(false);
      setRegeneratingId(null);
    }
  };

  /** 该句可选的引擎：支持该语言的全部引擎（不可用的也列出，但禁止选择）。 */
  const candidatesFor = (lang: ProjectLanguage) =>
    engineList.filter((item) => item.languages.includes(lang));

  const changeDialogueLanguage = (dialogueId: string, next: ProjectLanguage) => {
    setSettings((prev) => {
      const base = prev[dialogueId] ?? { dialogueId };
      const currentProvider = base.providerId ? providerById.get(base.providerId) : undefined;
      // 当前引擎支持新语言：只改语言，保留用户已选引擎。
      if (currentProvider?.languages.includes(next)) {
        return { ...prev, [dialogueId]: { ...base, dialogueId, language: next } };
      }
      // 否则自动切到该语言推荐引擎（泰语 Kokoro / 中文 SAPI），避免生成时必然报错。
      const candidates = candidatesFor(next).filter(isAvailable);
      const recommended =
        candidates.find((item) => item.id === DEFAULT_TTS_PROVIDER_BY_LANGUAGE[next]) ?? candidates[0];
      return {
        ...prev,
        [dialogueId]: {
          dialogueId,
          language: next,
          ...(recommended ? { providerId: recommended.id } : {}),
        },
      };
    });
  };

  const changeDialogueProvider = (dialogueId: string, nextProviderId: string) => {
    setSettings((prev) => {
      const base = { ...(prev[dialogueId] ?? { dialogueId }), dialogueId };
      if (!nextProviderId) {
        delete base.providerId;
        return { ...prev, [dialogueId]: base };
      }
      return { ...prev, [dialogueId]: { ...base, providerId: nextProviderId } };
    });
  };

  const activeVoices = explicitProvider?.voices ?? [];
  const minSpeed = speedProvider?.minSpeed ?? 0.5;
  const maxSpeed = speedProvider?.maxSpeed ?? 2;
  const autoRoute = !explicitProvider;

  return (
    <Modal
      open={open}
      title="生成配音"
      widthClass="w-[860px]"
      onClose={onClose}
      footer={
        <>
          {error && <span className="mr-auto max-w-[420px] text-xs text-danger">{error}</span>}
          <Button onClick={onClose}>{generated ? '完成' : '取消'}</Button>
          <Button
            variant="primary"
            loading={generating}
            disabled={!plan || planning || plan.targetCount === 0}
            onClick={() => void generate()}
          >
            {generated ? '重新生成全部配音' : '确认生成配音'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {/* 引擎可用性：点击生成时检测，不可用引擎给出原因 */}
        <section
          data-testid="tts-availability"
          className="rounded border border-line bg-page px-4 py-3"
        >
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-ink">TTS 引擎可用性</h3>
            <span className="text-[11px] text-muted">
              {detecting ? '正在检测…' : `${engineList.filter(isAvailable).length}/${engineList.length} 可用`}
            </span>
          </div>
          <div className="space-y-1">
            {engineList.map((item) => (
              <div
                key={item.id}
                data-testid="tts-availability-entry"
                data-provider-id={item.id}
                data-available={item.available === false ? 'false' : 'true'}
                className="flex items-center gap-2 rounded bg-subtle px-2 py-1.5 text-[11px]"
              >
                <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
                <span className="shrink-0 text-[10px] text-muted">
                  {item.languages.map((lang) => PROJECT_LANGUAGE_LABELS[lang]).join('/')}
                </span>
                {item.available === false ? (
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-danger"
                    style={{ background: 'rgba(228,93,93,0.14)' }}
                    title={item.availabilityReason}
                  >
                    不可用
                  </span>
                ) : (
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-success"
                    style={{ background: 'rgba(53,183,121,0.14)' }}
                  >
                    可用
                  </span>
                )}
              </div>
            ))}
          </div>
          {engineList
            .filter((item) => item.available === false && item.availabilityReason)
            .slice(0, 2)
            .map((item) => (
              <p key={`${item.id}-reason`} className="mt-1 text-[10px] leading-4 text-muted">
                {item.name}：{item.availabilityReason}
              </p>
            ))}
          {detectError && <p className="mt-1 text-[11px] text-danger">{detectError}</p>}
        </section>

        {/* 全局参数：批量生成时的默认值，不含任何厂商专有字段 */}
        <section className="rounded border border-line bg-page px-4 py-3">
          <h3 className="mb-3 text-xs font-semibold text-ink">批量设置（每句仍可单独覆盖）</h3>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">生成范围</span>
              <select
                aria-label="配音语言"
                data-testid="tts-language"
                className="field-input w-full"
                value={language}
                onChange={(event) => setLanguage(event.target.value as ProjectLanguage | '')}
              >
                <option value="">全部语言（按对白语言分别路由）</option>
                {PROJECT_LANGUAGES.map((item) => (
                  <option key={item} value={item}>
                    仅{PROJECT_LANGUAGE_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">默认 TTS 引擎</span>
              <select
                aria-label="TTS 引擎"
                className="field-input w-full"
                value={providerId}
                onChange={(event) => {
                  setProviderId(event.target.value);
                  setVoiceId('');
                }}
              >
                <option value="">自动（泰语→Kokoro，中文→Windows SAPI）</option>
                {engineList.map((item) => (
                  <option
                    key={item.id}
                    value={item.id}
                    disabled={!isAvailable(item)}
                  >
                    {item.name}（{item.languages.map((lang) => PROJECT_LANGUAGE_LABELS[lang]).join('/')}）
                    {item.available === false ? ' · 不可用' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">声音</span>
              <select
                aria-label="配音声音"
                className="field-input w-full"
                value={autoRoute ? '' : voiceId}
                disabled={autoRoute}
                onChange={(event) => setVoiceId(event.target.value)}
              >
                {autoRoute ? (
                  <option value="">按语言自动选择各引擎默认音色</option>
                ) : (
                  PROJECT_LANGUAGES.map((lang) => {
                    const voices = activeVoices.filter((voice) => voice.language === lang);
                    if (voices.length === 0) return null;
                    return (
                      <optgroup key={lang} label={PROJECT_LANGUAGE_LABELS[lang]}>
                        {voices.map((voice) => (
                          <option key={voice.id} value={voice.id}>
                            {voice.name}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })
                )}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">
                语速 <span className="text-ink">{speed.toFixed(1)}×</span>
              </span>
              <input
                aria-label="配音语速"
                type="range"
                min={minSpeed}
                max={maxSpeed}
                step={0.1}
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value))}
                className="mt-2 w-full accent-accent"
              />
            </label>
          </div>
          <p className="mt-2 text-[11px] leading-5 text-muted">
            默认按语言路由：泰语优先 Kokoro，中文优先 Windows SAPI；推荐引擎不可用时会自动回退到其它可用引擎。下面的每句设置优先级更高。
          </p>
        </section>

        {/* 按语言路由明细 */}
        {plan && plan.routing.length > 0 && (
          <section
            data-testid="tts-routing"
            className="rounded border border-line bg-page px-4 py-3"
          >
            <h3 className="mb-2 text-xs font-semibold text-ink">
              按语言路由（{plan.routing.length} 条）
            </h3>
            <div className="space-y-1">
              {plan.routing.map((item) => (
                <div
                  key={`${item.language}-${item.providerId}-${item.voiceId}`}
                  data-testid="tts-routing-entry"
                  data-language={item.language}
                  className="flex items-center gap-2 rounded bg-subtle px-2 py-1.5 text-[11px]"
                >
                  <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-accent">
                    {PROJECT_LANGUAGE_LABELS[item.language]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {item.providerName} / {item.voiceName}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">{item.count} 句</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 逐句设置 + 只读影响预览 */}
        <section data-testid="tts-plan" className="rounded border border-line bg-page px-4 py-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-ink">逐句设置与时间轴影响</h3>
            <span className="text-[11px] text-muted">
              {planning
                ? '正在计算…'
                : plan
                  ? `本次 ${plan.targetCount} 句 · ${plan.sceneCount} 个场景`
                  : '—'}
            </span>
          </div>
          {planError && <p className="text-xs text-danger">{planError}</p>}
          {plan && (
            <>
              <div
                data-testid="tts-warning"
                className="mb-3 rounded border px-3 py-2 text-[11px] leading-5 text-ink"
                style={{ borderColor: 'rgba(224,168,64,0.5)', background: 'rgba(224,168,64,0.08)' }}
              >
                {plan.warning}
              </div>
              <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
                <span data-testid="tts-protected-count">
                  手动调整受保护：{plan.protectedCount} 句
                </span>
                <span data-testid="tts-replacing-count">
                  已有音频将被替换：{plan.replacingCount} 句
                </span>
                <span>当前场景时长：{plan.currentSceneDurationFrames} 帧</span>
                <span data-testid="tts-project-duration">
                  全部场景总时长：{plan.projectDurationFrames} 帧
                </span>
              </div>
              <div className="max-h-[320px] space-y-1.5 overflow-y-auto pr-1">
                {plan.dialogues.map((dialogue) => (
                  <DialogueRow
                    key={dialogue.dialogueId}
                    dialogue={dialogue}
                    setting={settings[dialogue.dialogueId]}
                    candidates={candidatesFor}
                    providerName={(id) => providerById.get(id)?.name ?? id}
                    busy={generating || regeneratingId !== null}
                    regenerating={regeneratingId === dialogue.dialogueId}
                    onLanguageChange={(next) => changeDialogueLanguage(dialogue.dialogueId, next)}
                    onProviderChange={(next) => changeDialogueProvider(dialogue.dialogueId, next)}
                    onRegenerate={() => void generate([dialogue.dialogueId])}
                  />
                ))}
              </div>
            </>
          )}
        </section>

        {/* 生成结果、真实时长、试听、单句重生成 */}
        {generated && (
          <section className="rounded border border-line bg-page px-4 py-3">
            <h3 className="mb-2 text-xs font-semibold text-ink">
              生成结果（{items.length} 句）
            </h3>
            <div className="space-y-2">
              {items.map((item) => (
                <div
                  key={item.dialogueId}
                  data-testid="tts-generated-item"
                  data-dialogue-id={item.dialogueId}
                  data-duration-ms={item.durationMs}
                  data-language={item.language ?? ''}
                  className="rounded bg-subtle px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-ink">
                      {plan?.dialogues.find((d) => d.dialogueId === item.dialogueId)?.text ?? '对白'}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-muted">
                      {Math.round(item.durationMs)} ms → {item.durationFrames} 帧
                    </span>
                    <Button
                      className="h-7 px-2 text-[11px]"
                      loading={regeneratingId === item.dialogueId}
                      onClick={() => void generate([item.dialogueId])}
                    >
                      重新生成
                    </Button>
                  </div>
                  <audio
                    data-testid="tts-audio-preview"
                    controls
                    preload="metadata"
                    src={audioFileUrl(projectId, item.assetId)}
                    className="mt-2 h-8 w-full"
                  />
                </div>
              ))}
            </div>
            {skipped.length > 0 && (
              <p className="mt-2 text-[11px] text-warning">
                跳过 {skipped.length} 句：{skipped[0].reason}
              </p>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}

interface DialogueRowProps {
  dialogue: TtsPlanDialogue;
  setting: TtsDialogueSetting | undefined;
  candidates: (lang: ProjectLanguage) => TtsProvider[];
  providerName: (id: string) => string;
  busy: boolean;
  regenerating: boolean;
  onLanguageChange: (next: ProjectLanguage) => void;
  onProviderChange: (next: string) => void;
  onRegenerate: () => void;
}

/** 单句一行：语言下拉 + 引擎下拉 + 实际路由提示 + 重新生成。 */
function DialogueRow({
  dialogue,
  setting,
  candidates,
  providerName,
  busy,
  regenerating,
  onLanguageChange,
  onProviderChange,
  onRegenerate,
}: DialogueRowProps) {
  const language = setting?.language ?? dialogue.language ?? 'zh';
  const selectedProviderId = setting?.providerId ?? '';
  const options = candidates(language);
  const recommendedName = providerName(DEFAULT_TTS_PROVIDER_BY_LANGUAGE[language]);

  return (
    <div
      data-testid="tts-plan-dialogue"
      data-language={language}
      data-dialogue-id={dialogue.dialogueId}
      className="rounded bg-subtle px-2 py-1.5 text-[11px]"
    >
      <div className="flex items-center gap-2">
        {dialogue.sceneName ? (
          <span
            className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted"
            title="所属场景"
          >
            {dialogue.sceneName}
          </span>
        ) : null}
        <span className="w-14 shrink-0 text-ink">{dialogue.characterName}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{dialogue.text}</span>
        <span
          className="shrink-0 tabular-nums text-muted"
          title={`当前起始帧 ${dialogue.currentStartFrame}，时长 ${dialogue.currentDurationFrames} 帧`}
        >
          起 {dialogue.currentStartFrame} · 长 {dialogue.currentDurationFrames}
        </span>
        {dialogue.manuallyTimed && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-warning"
            style={{ background: 'rgba(224,168,64,0.16)' }}
          >
            手动保护
          </span>
        )}
        {dialogue.hasAudio && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-accent"
            style={{ background: 'rgba(91,141,239,0.18)' }}
          >
            已有音频
          </span>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <select
          aria-label="该句语言"
          data-testid="tts-dialogue-language"
          className="h-7 rounded border border-line bg-page px-1.5 text-[11px] text-ink"
          value={language}
          onChange={(event) => onLanguageChange(event.target.value === 'th' ? 'th' : 'zh')}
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
          className="h-7 max-w-[200px] rounded border border-line bg-page px-1.5 text-[11px] text-ink"
          value={selectedProviderId}
          onChange={(event) => onProviderChange(event.target.value)}
        >
          <option value="">自动（推荐 {recommendedName}）</option>
          {options.map((item) => (
            <option key={item.id} value={item.id} disabled={item.available === false}>
              {item.name}
              {item.available === false ? ' · 不可用' : ''}
            </option>
          ))}
        </select>
        <span className="min-w-0 truncate text-[10px] text-muted">
          实际：{dialogue.providerId ? providerName(dialogue.providerId) : '—'}
        </span>
        <Button
          className="ml-auto h-7 px-2 text-[11px]"
          loading={regenerating}
          disabled={busy && !regenerating}
          onClick={onRegenerate}
        >
          重新生成
        </Button>
      </div>
    </div>
  );
}
