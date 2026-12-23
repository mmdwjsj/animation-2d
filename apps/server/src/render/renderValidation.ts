import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  PROJECT_DEFAULTS,
  resampleFrames,
  type RenderCheck,
  type ProjectStage,
  type RenderScope,
  type RenderValidation,
  type StageScene,
} from '@animation/shared';
import type { AvailabilityService } from '../services/availabilityService';
import type { MaterialService } from '../services/materialService';
import type { ProjectStore } from '../services/projectStore';
import { buildSceneSpans, pickExportScenes, totalProjectFrames } from './sceneSpans';
import { buildTransitionPlan } from './transitions';

/**
 * PRD 14 导出前检查：项目数据、素材与舞台校验、对白、音频、时间轴。
 * 只读，不写盘、不修改数据；按 scope 选出的导出场景串成全局时间轴。
 * 检查结果区分「阻断」与「提示」：素材/资源/舞台校验错误与时间轴非法会阻断，
 * 缺少配音只提示（允许导出无声视频）。
 */
export interface RenderValidationDeps {
  store: ProjectStore;
  material: MaterialService;
  availability: AvailabilityService;
  exportFps?: number;
  scope?: RenderScope;
}

function check(
  id: RenderCheck['id'],
  label: string,
  blocking: boolean,
  ok: boolean,
  okDetail: string,
  failDetail: string,
): RenderCheck {
  return { id, label, ok, blocking, detail: ok ? okDetail : failDetail };
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function validateRenderInput(projectId: string, deps: RenderValidationDeps): RenderValidation {
  const dir = deps.store.requireDir(projectId);
  const exportFps = deps.exportFps ?? PROJECT_DEFAULTS.fps;
  const scope: RenderScope = deps.scope ?? 'all';
  const checks: RenderCheck[] = [];
  const warnings: string[] = [];

  // 1. 项目数据
  let stage: ProjectStage | null = null;
  let projectOk = false;
  let projectDetail = '';
  try {
    deps.store.readProject(projectId);
    stage = deps.store.readStage(projectId);
    if (stage.scenes.length === 0) {
      projectDetail = '舞台里没有任何场景，请先创建场景或应用剧本。';
    } else {
      projectOk = true;
    }
  } catch (cause) {
    projectDetail = `项目或舞台数据无法读取：${cause instanceof Error ? cause.message : '文件损坏'}`;
  }
  const scenes: StageScene[] = stage ? pickExportScenes(stage, scope) : [];
  const spans = buildSceneSpans(scenes);
  const transitionPlans = buildTransitionPlan(scenes, spans);
  const projectFrames = totalProjectFrames(spans);
  if (projectOk) {
    projectDetail = `项目数据与舞台可读取，共 ${stage?.scenes.length ?? 0} 个场景，本次导出 ${scenes.length} 个。`;
  }
  checks.push(check('project', '项目数据', true, projectOk, projectDetail, projectDetail));

  if (scope === 'active' && (stage?.scenes.length ?? 0) > 1) {
    warnings.push(
      `已选择仅导出当前场景，其余 ${(stage?.scenes.length ?? 0) - scenes.length} 个场景不会出现在视频中。`,
    );
  }

  const exportSceneIds = new Set(scenes.map((scene) => scene.sceneId));
  const report = deps.availability.check(projectId);
  const scopedIssues = report.issues.filter((issue) => !issue.sceneId || exportSceneIds.has(issue.sceneId));
  const errorIssues = scopedIssues.filter((issue) => issue.severity === 'error');
  const warningIssues = scopedIssues.filter((issue) => issue.severity === 'warning');

  // 2. 场景与素材：覆盖可用性检查（素材缺失、未发布、版本无法解析、姿态/序列/动作/交互问题）
  let assetOk = false;
  let assetDetail = '没有可导出的场景。';
  if (scenes.length > 0) {
    assetOk = errorIssues.length === 0;
    assetDetail = assetOk
      ? `${scenes.length} 个导出场景的素材、版本与舞台资源校验通过。`
      : `发现 ${errorIssues.length} 个问题：${truncate(
          errorIssues
            .slice(0, 3)
            .map((issue) => issue.message)
            .join('；'),
          300,
        )}`;
  }
  checks.push(check('assets', '场景与素材', true, assetOk, assetDetail, assetDetail));
  for (const issue of warningIssues) warnings.push(issue.message);

  // 3. 对白：全部导出场景合计，逐场景核对人物实例引用
  const dialogueClips = scenes.flatMap((scene) => scene.clips.filter((clip) => clip.type === 'dialogue'));
  const orphanCount = scenes.reduce((total, scene) => {
    const ids = new Set(scene.characters.map((item) => item.characterInstanceId));
    return (
      total +
      scene.clips.filter(
        (clip) =>
          clip.type === 'dialogue' &&
          clip.characterInstanceId !== null &&
          !ids.has(clip.characterInstanceId),
      ).length
    );
  }, 0);
  const dialogueOk = dialogueClips.length > 0 && orphanCount === 0;
  const dialogueDetail =
    scenes.length === 0
      ? '没有场景，无法检查对白。'
      : dialogueClips.length === 0
        ? '导出范围内没有任何对白，请先应用剧本或添加对白 Clip。'
        : orphanCount > 0
          ? `${orphanCount} 条对白引用了不存在的人物实例。`
          : `${scenes.length} 个场景共 ${dialogueClips.length} 条对白。`;
  checks.push(check('dialogues', '对白', true, dialogueOk, dialogueDetail, dialogueDetail));

  // 4. 音频（提示级，不阻断）
  const audioFile = (() => {
    try {
      return deps.store.readAudio(projectId);
    } catch {
      return null;
    }
  })();
  const readyAssets = new Map(
    (audioFile?.assets ?? []).filter((asset) => asset.status === 'ready').map((asset) => [asset.id, asset]),
  );
  const missingByScene = new Map<string, number>();
  let missingCount = 0;
  const audioClipCount = scenes.reduce(
    (total, scene) => total + scene.clips.filter((clip) => clip.type === 'audio').length,
    0,
  );
  const missingAudioFile = (audioAssetId: string | undefined): boolean => {
    if (!audioAssetId) return true;
    const asset = readyAssets.get(audioAssetId);
    return !asset || !existsSync(path.join(dir, asset.filePath));
  };
  for (const scene of scenes) {
    for (const clip of scene.clips) {
      if (clip.type === 'dialogue' && missingAudioFile(clip.audioAssetId)) {
        missingCount += 1;
        missingByScene.set(scene.name, (missingByScene.get(scene.name) ?? 0) + 1);
      } else if (clip.type === 'audio' && missingAudioFile(clip.audioAssetId)) {
        missingCount += 1;
        missingByScene.set(scene.name, (missingByScene.get(scene.name) ?? 0) + 1);
      }
    }
  }
  const audioItemCount = dialogueClips.length + audioClipCount;
  const audioApplicable = audioItemCount > 0;
  const audioOk = !audioApplicable || missingCount === 0;
  const missingDetail = [...missingByScene.entries()].map(([name, count]) => `${name} ${count} 句`).join('、');
  const audioDetail = !audioApplicable
    ? '导出范围内没有对白或音频 Clip，无需音频。'
    : audioOk
      ? `${audioItemCount} 条对白/音频均已生成音频，导出将包含音轨。`
      : `${missingCount} 条对白/音频没有可用音频（${missingDetail}），导出视频对应片段将无声音。`;
  if (audioApplicable && !audioOk) warnings.push(audioDetail);
  checks.push(check('audio', '配音音频', false, audioOk, audioDetail, audioDetail));

  if (transitionPlans.length > 0) {
    warnings.push(
      `已启用 ${transitionPlans.length} 处场景转场（交叉淡化）；转场不增加视频时长，音频按原全局时间轴播放，不做淡化。`,
    );
  }

  // 5. 时间轴
  const invalidClipTiming = scenes.reduce((total, scene) => {
    return (
      total +
      scene.clips.filter(
        (clip) =>
          !Number.isFinite(clip.startFrame) ||
          !Number.isFinite(clip.durationFrames) ||
          clip.startFrame < 0 ||
          clip.durationFrames <= 0,
      ).length
    );
  }, 0);
  const timelineOk =
    scenes.length > 0 && invalidClipTiming === 0 && projectFrames > 0 && spans.every((span) => span.durationFrames > 0);
  const timelineDetail =
    scenes.length === 0
      ? '没有场景，无法计算时间轴。'
      : invalidClipTiming > 0
        ? `${invalidClipTiming} 个 Clip 的起始帧或时长不合法。`
        : `${scenes.length} 个场景顺序拼接共 ${projectFrames} 帧（${(projectFrames / PROJECT_DEFAULTS.fps).toFixed(2)} 秒）。`;
  checks.push(check('timeline', '时间轴', true, timelineOk, timelineDetail, timelineDetail));

  const totalFrames = timelineOk ? resampleFrames(projectFrames, exportFps) : 0;
  const canRender = checks.filter((item) => item.blocking).every((item) => item.ok);

  return {
    projectId,
    sceneId: spans[0]?.sceneId ?? null,
    scope,
    sceneCount: scenes.length,
    sceneSpans: spans,
    sceneTransitions: transitionPlans.map((plan) => ({
      fromSceneName: plan.fromSceneName,
      toSceneName: plan.toSceneName,
      durationFrames: plan.durationFrames,
      exportFrames: Math.max(1, resampleFrames(plan.durationFrames, exportFps)),
    })),
    checks,
    canRender,
    totalFrames,
    projectDurationFrames: projectFrames,
    warnings,
    issues: report.issues,
  };
}

