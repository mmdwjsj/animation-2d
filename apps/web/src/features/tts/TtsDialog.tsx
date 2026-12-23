import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PROJECT_LANGUAGE_LABELS,
  PROJECT_LANGUAGES,
  TTS_AUDIO,
  type Project,
  type ProjectLanguage,
  type TtsGenerateResult,
  type TtsPlan,
  type TtsProvider,
} from '@animation/shared';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { CheckboxField, ErrorBanner, NoticeBanner, NumberField, SelectField } from '../../components/fields';
import { getErrorMessage, ttsApi, type TtsParams } from '../../lib/api';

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
 * 生成由服务端直接把新音频与新时间轴写入项目舞台，完成后回调 onGenerated。
 */
export default function TtsDialog({ open, projectId, project, onClose, onGenerated }: TtsDialogProps) {
  const [providers, setProviders] = useState<TtsProvider[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);

  const [providerId, setProviderId] = useState('');
  const [language, setLanguage] = useState<'' | ProjectLanguage>('');
  const [voiceId, setVoiceId] = useState('');
  const [speed, setSpeed] = useState(1);

  const [plan, setPlan] = useState<TtsPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [confirmed, setConfirmed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const planRequestRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setProviderId('');
    setLanguage('');
    setVoiceId('');
    setSpeed(1);
    setPlan(null);
    setPlanError(null);
    setConfirmed(false);
    setGenerateError(null);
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

  const params = useMemo<TtsParams>(() => {
    const next: TtsParams = {};
    if (providerId) next.providerId = providerId;
    if (language) next.language = language;
    if (voiceId) next.voiceId = voiceId;
    if (speed !== 1) next.speed = speed;
    return next;
  }, [providerId, language, voiceId, speed]);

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
  }, [open, paramsKey, refreshPlan]);

  const selectedProvider = providers.find((item) => item.id === providerId) ?? null;
  const providerOptions = useMemo(
    () => [
      { value: '', label: '自动路由（按对白语言选择默认可用引擎）' },
      ...providers.map((item) => ({
        value: item.id,
        label: `${item.name}${item.available === false ? `（不可用：${item.availabilityReason ?? '原因未知'}）` : ''}`,
      })),
    ],
    [providers],
  );

  const voiceOptions = useMemo(() => {
    if (!selectedProvider) return [{ value: '', label: '由自动路由决定' }];
    const voices = selectedProvider.voices.filter((voice) => !language || voice.language === language);
    return [
      { value: '', label: '引擎默认音色（按语言）' },
      ...voices.map((voice) => ({
        value: voice.id,
        label: `${voice.name}（${PROJECT_LANGUAGE_LABELS[voice.language]}）`,
      })),
    ];
  }, [selectedProvider, language]);

  const languageOptions = useMemo(
    () => [
      { value: '', label: '不覆盖（按台词文字检测语言）' },
      ...PROJECT_LANGUAGES.map((value) => ({ value, label: PROJECT_LANGUAGE_LABELS[value] })),
    ],
    [],
  );

  const hasEdgeRoute = Boolean(plan?.routing.some((entry) => entry.providerId === EDGE_PROVIDER_ID));
  const canGenerate = Boolean(plan && plan.dialogues.length > 0 && confirmed && !generating && !planning);

  const handleProviderChange = (value: string) => {
    setProviderId(value);
    setVoiceId('');
  };

  const handleLanguageChange = (value: string) => {
    const next = value as '' | ProjectLanguage;
    setLanguage(next);
    if (voiceId && selectedProvider) {
      const voice = selectedProvider.voices.find((item) => item.id === voiceId);
      if (!voice || (next && voice.language !== next)) setVoiceId('');
    }
  };

  const handleGenerate = async () => {
    if (!plan || generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const result = await ttsApi.generate(projectId, params);
      onGenerated(result);
    } catch (cause) {
      setGenerateError(getErrorMessage(cause));
    } finally {
      setGenerating(false);
    }
  };

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={generating}>
        取消
      </Button>
      <Button variant="primary" disabled={!canGenerate} loading={generating} onClick={() => void handleGenerate()}>
        生成配音
      </Button>
    </>
  );

  return (
    <Modal open={open} title="生成配音" onClose={generating ? () => undefined : onClose} widthClass="w-[860px]" footer={footer}>
      <div className="space-y-3">
        {providersError && <ErrorBanner message={`加载配音引擎失败：${providersError}`} />}
        <div className="grid grid-cols-4 gap-3">
          <SelectField
            label="配音引擎"
            value={providerId}
            disabled={providersLoading || generating}
            onChange={handleProviderChange}
            options={providerOptions}
          />
          <SelectField
            label="语言覆盖"
            value={language}
            disabled={generating}
            onChange={handleLanguageChange}
            options={languageOptions}
          />
          <SelectField
            label="音色"
            value={voiceId}
            disabled={!selectedProvider || generating}
            onChange={setVoiceId}
            options={voiceOptions}
          />
          <NumberField
            label="语速（0.5..2，1 为默认）"
            value={speed}
            min={TTS_AUDIO.minSpeed}
            max={TTS_AUDIO.maxSpeed}
            step={0.05}
            disabled={generating}
            onChange={setSpeed}
          />
        </div>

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

            <div className="max-h-[30vh] overflow-y-auto rounded border border-line">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-subtle text-muted">
                  <tr>
                    <th className="border-b border-line px-2 py-1.5 font-medium">场景</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">角色</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">台词</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">语言</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">引擎 / 音色</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">当前时间</th>
                    <th className="border-b border-line px-2 py-1.5 font-medium">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.dialogues.map((item) => (
                    <tr key={item.dialogueId} className="align-top">
                      <td className="border-b border-line/60 px-2 py-1.5 text-muted">{item.sceneName}</td>
                      <td className="border-b border-line/60 px-2 py-1.5 text-ink">{item.characterName}</td>
                      <td className="max-w-[260px] border-b border-line/60 px-2 py-1.5 text-ink">
                        <span className="line-clamp-2">{item.text}</span>
                      </td>
                      <td className="border-b border-line/60 px-2 py-1.5 text-muted">
                        {PROJECT_LANGUAGE_LABELS[item.language]}
                      </td>
                      <td className="border-b border-line/60 px-2 py-1.5 text-muted">
                        {item.providerName} / {item.voiceName}
                      </td>
                      <td className="border-b border-line/60 px-2 py-1.5 text-muted">
                        起点 {item.currentStartFrame} · 时长 {item.currentDurationFrames} 帧
                      </td>
                      <td className="border-b border-line/60 px-2 py-1.5">
                        <span className={item.manuallyTimed ? 'text-warning' : 'text-muted'}>
                          {item.manuallyTimed ? '手动定时' : '自动串排'}
                        </span>
                        {item.hasAudio && <span className="ml-1 text-success">已有音频</span>}
                      </td>
                    </tr>
                  ))}
                  {plan.dialogues.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-2 py-3 text-center text-muted">
                        项目中没有可生成配音的对白 Clip。请先在舞台时间轴添加对白，或从剧本应用到舞台。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5">
              <CheckboxField
                label="我已确认以上影响：生成后会按配音真实时长回写对白时长，并自动重排未手动定时的对白"
                checked={confirmed}
                disabled={generating || plan.dialogues.length === 0}
                onChange={setConfirmed}
              />
              <p className="text-[11px] leading-4 text-muted">
                当前项目语言：{PROJECT_LANGUAGE_LABELS[project.language]} · 生成期间请勿关闭弹窗；单句失败只会跳过该句，其余对白继续生成。
              </p>
              {generateError && <ErrorBanner message={generateError} onClose={() => setGenerateError(null)} />}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
