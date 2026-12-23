import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_RENDER_CONFIG,
  RENDER_FPS_OPTIONS,
  RENDER_QUALITIES,
  RENDER_RESOLUTIONS,
  RENDER_SCOPE_LABELS,
  RENDER_SCOPES,
  RENDER_STAGE_LABELS,
  type Project,
  type RenderConfig,
  type RenderJob,
  type RenderValidation,
} from '@animation/shared';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { ErrorBanner, NoticeBanner, SelectField } from '../../components/fields';
import { getErrorMessage, renderApi, renderFileUrl } from '../../lib/api';

const FILE_NAME_RE = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/;
const OUTPUT_DIR_RE = /^renders(?:\/[a-zA-Z0-9_\-\u4e00-\u9fa5]+)*$/;

export interface ExportDialogProps {
  open: boolean;
  projectId: string;
  project: Project;
  onClose: () => void;
}

/**
 * 视频导出弹窗（PRD 14）：导出前检查（validate）→ 创建任务（createJob）→ 轮询真实进度 → 下载 MP4。
 * 任务在后端继续执行：关闭弹窗不会中断渲染，再次打开仍能看到当前任务进度。
 */
export default function ExportDialog({ open, projectId, project, onClose }: ExportDialogProps) {
  const [config, setConfig] = useState<RenderConfig>(() => ({ ...DEFAULT_RENDER_CONFIG, fps: project.fps }));
  const [validation, setValidation] = useState<RenderValidation | null>(null);
  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<string | null>(null);
  const [job, setJob] = useState<RenderJob | null>(null);
  const [creating, setCreating] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);

  const jobActive = job !== null && job.stage !== 'completed' && job.stage !== 'failed';

  useEffect(() => {
    if (!open) return;
    setConfig({ ...DEFAULT_RENDER_CONFIG, fps: (RENDER_FPS_OPTIONS as readonly number[]).includes(project.fps) ? project.fps : 30 });
    setValidation(null);
    setValidateError(null);
    setJobError(null);
  }, [open, project.fps]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setValidating(true);
    setValidateError(null);
    const timer = window.setTimeout(() => {
      void renderApi
        .validate(projectId, { fps: config.fps, scope: config.scope })
        .then((result) => {
          if (!cancelled) setValidation(result);
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setValidation(null);
            setValidateError(getErrorMessage(cause));
          }
        })
        .finally(() => {
          if (!cancelled) setValidating(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, projectId, config.fps, config.scope]);

  const jobId = job?.id ?? null;
  useEffect(() => {
    if (!open || !jobId || !jobActive) return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await renderApi.getJob(jobId);
        if (cancelled) return;
        setJob(next);
        setJobError(null);
        if (next.stage !== 'completed' && next.stage !== 'failed') {
          timer = window.setTimeout(() => void poll(), 800);
        }
      } catch (cause) {
        if (cancelled) return;
        setJobError(getErrorMessage(cause));
        timer = window.setTimeout(() => void poll(), 1800);
      }
    };
    timer = window.setTimeout(() => void poll(), 400);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [open, jobId, jobActive]);

  const fileNameOk = FILE_NAME_RE.test(config.fileName);
  const outputDirOk = OUTPUT_DIR_RE.test(config.outputDir);
  const canStart = Boolean(validation?.canRender) && fileNameOk && outputDirOk && !validating && !creating && !jobActive;

  const resolutionOptions = useMemo(() => RENDER_RESOLUTIONS.map((item) => ({ value: item.id, label: item.label })), []);
  const fpsOptions = useMemo(() => RENDER_FPS_OPTIONS.map((value) => ({ value: String(value), label: `${value} fps` })), []);
  const qualityOptions = useMemo(() => RENDER_QUALITIES.map((item) => ({ value: item.id, label: item.label })), []);
  const scopeOptions = useMemo(
    () => RENDER_SCOPES.map((value) => ({ value, label: RENDER_SCOPE_LABELS[value] })),
    [],
  );

  const patch = (next: Partial<RenderConfig>): void => {
    setConfig((prev) => ({ ...prev, ...next }));
  };

  const handleStart = async () => {
    if (!canStart) return;
    setCreating(true);
    setJobError(null);
    try {
      const created = await renderApi.createJob({ projectId, config });
      setJob(created);
    } catch (cause) {
      setJobError(getErrorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  const progressPercent = job?.progress !== null && job?.progress !== undefined ? Math.round(job.progress * 100) : null;

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose}>
        关闭
      </Button>
      <Button variant="primary" disabled={!canStart} loading={creating} onClick={() => void handleStart()}>
        {jobActive ? '导出中…' : '开始导出'}
      </Button>
    </>
  );

  return (
    <Modal open={open} title="导出视频" onClose={onClose} widthClass="w-[760px]" footer={footer}>
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <div>
            <span className="field-label">文件名（不含扩展名）</span>
            <input
              className={`field-input ${fileNameOk ? '' : 'border-danger'}`}
              value={config.fileName}
              maxLength={60}
              disabled={jobActive}
              onChange={(event) => patch({ fileName: event.target.value })}
            />
            {!fileNameOk && <p className="mt-1 text-[11px] text-danger">只能包含中英文、数字、下划线和连字符。</p>}
          </div>
          <SelectField
            label="分辨率"
            value={config.resolution}
            disabled={jobActive}
            onChange={(value) => patch({ resolution: value as RenderConfig['resolution'] })}
            options={resolutionOptions}
          />
          <SelectField
            label="帧率"
            value={String(config.fps)}
            disabled={jobActive}
            onChange={(value) => patch({ fps: Number(value) as RenderConfig['fps'] })}
            options={fpsOptions}
          />
          <SelectField
            label="画质"
            value={config.quality}
            disabled={jobActive}
            onChange={(value) => patch({ quality: value as RenderConfig['quality'] })}
            options={qualityOptions}
          />
          <SelectField
            label="导出范围"
            value={config.scope}
            disabled={jobActive}
            onChange={(value) => patch({ scope: value as RenderConfig['scope'] })}
            options={scopeOptions}
          />
          <div>
            <span className="field-label">输出目录（项目 renders/ 内）</span>
            <input
              className={`field-input ${outputDirOk ? '' : 'border-danger'}`}
              value={config.outputDir}
              maxLength={60}
              disabled={jobActive}
              onChange={(event) => patch({ outputDir: event.target.value })}
            />
            {!outputDirOk && <p className="mt-1 text-[11px] text-danger">必须位于 renders/ 内，例如 renders 或 renders/ep01。</p>}
          </div>
        </div>

        <div className="rounded border border-line bg-subtle px-3 py-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-ink">导出前检查</span>
            <span className="text-[11px] text-muted">
              {validating ? '正在检查…' : validation ? `总帧数 ${validation.totalFrames} · 场景 ${validation.sceneCount} 个` : ''}
            </span>
          </div>
          {validateError && <ErrorBanner className="mt-2" message={validateError} />}
          {validation && (
            <>
              <ul className="mt-2 space-y-1">
                {validation.checks.map((check) => {
                  const tone = check.ok ? 'text-success' : check.blocking ? 'text-danger' : 'text-warning';
                  const mark = check.ok ? '✓' : check.blocking ? '✗' : '!';
                  return (
                    <li key={check.id} className="flex items-start gap-2 text-[11px] leading-5">
                      <span className={`w-3 shrink-0 text-center font-bold ${tone}`}>{mark}</span>
                      <span className="min-w-0 flex-1">
                        <span className={check.ok ? 'text-ink' : tone}>
                          {check.label}
                          {check.blocking ? '' : '（提示项）'}
                        </span>
                        <span className="ml-2 text-muted">{check.detail}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {validation.warnings.length > 0 && (
                <ul className="mt-2 space-y-0.5 border-t border-line pt-2 text-[11px] leading-5 text-warning">
                  {validation.warnings.map((warning, index) => (
                    <li key={index}>· {warning}</li>
                  ))}
                </ul>
              )}
              {validation.sceneSpans.length > 0 && (
                <div className="mt-2 border-t border-line pt-2 text-[11px] leading-5 text-muted">
                  <div className="text-ink">场景分段时间（项目总时长 {validation.projectDurationFrames} 帧）：</div>
                  {validation.sceneSpans.map((span) => (
                    <div key={span.sceneId}>
                      · {span.sceneName}：帧 {span.startFrame} .. {span.endFrame}（{span.durationFrames} 帧）
                    </div>
                  ))}
                  {validation.sceneTransitions.map((transition, index) => (
                    <div key={index}>
                      · 转场 {transition.fromSceneName} → {transition.toSceneName}：{transition.durationFrames} 帧（导出占{' '}
                      {transition.exportFrames} 帧）
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {jobError && <ErrorBanner message={jobError} onClose={() => setJobError(null)} />}

        {job && (
          <div className="rounded border border-line bg-subtle px-3 py-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-ink">导出任务 {job.id}</span>
              <span
                className={
                  job.stage === 'completed'
                    ? 'text-success'
                    : job.stage === 'failed'
                      ? 'text-danger'
                      : 'text-accent'
                }
              >
                {RENDER_STAGE_LABELS[job.stage]}
                {job.stage === 'rendering' && progressPercent !== null ? ` ${progressPercent}%` : ''}
              </span>
            </div>
            {jobActive && (
              <>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-page">
                  <div
                    className={`h-full bg-accent transition-[width] ${progressPercent === null ? 'w-1/3 animate-pulse' : ''}`}
                    style={progressPercent === null ? undefined : { width: `${progressPercent}%` }}
                  />
                </div>
                <p className="mt-1.5 text-[11px] leading-5 text-muted">
                  已渲染 {job.framesRendered} / {job.totalFrames} 帧{job.message ? ` · ${job.message}` : ''}
                </p>
              </>
            )}
            {job.stage === 'completed' && (
              <div className="mt-2 space-y-2">
                <NoticeBanner tone="success">
                  导出完成：{job.outputFile ?? `${job.config.fileName}.mp4`}（{job.totalFrames} 帧，{job.config.resolution} @ {job.config.fps} fps）
                </NoticeBanner>
                <a
                  href={renderFileUrl(job.id)}
                  download
                  className="inline-flex h-8 items-center rounded bg-accent px-3 text-xs font-medium text-white hover:opacity-90"
                >
                  下载 MP4
                </a>
              </div>
            )}
            {job.stage === 'failed' && (
              <ErrorBanner className="mt-2" message={`导出失败${job.error?.code ? `（${job.error.code}）` : ''}：${job.error?.message ?? job.message ?? '未知原因'}`} />
            )}
          </div>
        )}

        <p className="text-[11px] leading-4 text-muted">
          导出任务会把当前舞台固定为一个不可变快照再渲染；启动前工作台会自动保存一次。渲染进度来自 Remotion 真实回调，不会伪造进度。
        </p>
      </div>
    </Modal>
  );
}
