import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  evaluateStageFrame,
  imageSourceKey,
  type CharacterAssetLike,
  type EvaluatorAssetBundle,
  type ProjectStageLike,
  type PropAssetLike,
  type SceneAssetLike,
} from '@animation/animation-core';
import {
  PROJECT_DEFAULTS,
  detectSubtitleLanguage,
  resampleFrames,
  resolutionById,
  subtitleLineHeight,
  videoFrameToProjectFrame,
  wrapSubtitle,
  type CharacterAsset,
  type PropAsset,
  type RenderConfig,
  type RenderSceneSpan,
  type SceneAsset,
  type StageScene,
} from '@animation/shared';
import { errors } from '../errors';
import type { ContentStore } from '../services/contentStore';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type CompositionProps,
  type RenderFrame,
  type RenderFrameChunk,
  type RenderFrameVisual,
  type RenderLayer,
  type SubtitleView,
} from './composition/props';
import { buildSceneSpans, globalStartMs, locateFrame, totalProjectFrames, pickExportScenes } from './sceneSpans';
import type { ExportSnapshot } from './snapshot';
import { buildTransitionPlan, transitionOpacity } from './transitions';

/** FFmpeg 合成音轨所需的真实音频片段（位置为全局时间轴毫秒，与导出帧率无关）。 */
export interface AudioTrack {
  file: string;
  startMs: number;
  durationMs: number;
  /** 线性音量倍率（0..2）；对白恒为 1。 */
  volume: number;
}

export interface BuildPropsOptions {
  snapshot: ExportSnapshot;
  snapshotDir: string;
  contentStore: ContentStore;
}

export interface BuildPropsResult {
  props: CompositionProps;
  audioTracks: AudioTrack[];
  /** 合并后的帧块数。 */
  frameChunkCount: number;
  /** inputProps 序列化后的真实字节数，供日志与体积回归验证。 */
  propsBytes: number;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function toDataUri(buffer: Buffer, filePath: string, mime?: string): string {
  const extension = path.extname(filePath).replace(/^\./, '').toLowerCase();
  const resolved = mime || MIME_BY_EXTENSION[extension] || 'image/png';
  return `data:${resolved};base64,${buffer.toString('base64')}`;
}

function sameSubtitle(a: SubtitleView | null, b: SubtitleView | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.text === b.text &&
    a.speakerName === b.speakerName &&
    a.language === b.language &&
    a.lineHeight === b.lineHeight &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => line === b.lines[index])
  );
}

function sameLayer(a: RenderLayer, b: RenderLayer): boolean {
  return (
    a.src === b.src &&
    a.width === b.width &&
    a.height === b.height &&
    a.opacity === b.opacity &&
    a.matrix.a === b.matrix.a &&
    a.matrix.b === b.matrix.b &&
    a.matrix.c === b.matrix.c &&
    a.matrix.d === b.matrix.d &&
    a.matrix.tx === b.matrix.tx &&
    a.matrix.ty === b.matrix.ty
  );
}

function sameVisual(a: RenderFrameVisual, b: RenderFrameVisual): boolean {
  if (a.background !== b.background || !sameSubtitle(a.subtitle, b.subtitle)) return false;
  if (a.layers.length !== b.layers.length) return false;
  return a.layers.every((layer, index) => sameLayer(layer, b.layers[index]));
}

function sameRenderFrame(a: RenderFrame, b: RenderFrame): boolean {
  if (!sameVisual(a, b)) return false;
  const left = a.transition ?? null;
  const right = b.transition ?? null;
  if (left === null || right === null) return left === right;
  return left.opacity === right.opacity && sameVisual(left.previous, right.previous);
}

/**
 * 把冻结的导出快照编译成 Remotion 的 inputProps（PRD 8 / 9.4 / 14）。
 *
 * - 只读快照：素材帧图片从 ContentStore 按版本清单哈希内联为 data URI，
 *   音频从快照目录读取；后续素材再发布或舞台再编辑不影响本次导出。
 * - 每视频帧经 videoFrameToProjectFrame + locateFrame 映射到场景与局部帧，
 *   调用共享动画核心 evaluateStageFrame 得到完整图层绘制指令（含 2D 仿射矩阵）。
 * - 连续相同的画面合并为 RenderFrameChunk，控制 inputProps 体积。
 */
export function buildCompositionProps(options: BuildPropsOptions): BuildPropsResult {
  const { snapshot, snapshotDir, contentStore } = options;
  const config: RenderConfig = snapshot.config;
  const sceneList: StageScene[] = pickExportScenes(snapshot.stage, config.scope);
  if (sceneList.length === 0) throw errors.render('没有可导出的场景，请先创建场景或应用剧本。');
  const spans: RenderSceneSpan[] = buildSceneSpans(sceneList);
  const totalFrames = resampleFrames(totalProjectFrames(spans), config.fps);
  const resolution = resolutionById(config.resolution);
  const stage: ProjectStageLike = snapshot.stage;

  // 1. 快照素材：所有导出场景引用到的已发布版本文件内联成 data URI。
  const images: Record<string, string> = {};
  for (const asset of Object.values(snapshot.assets)) {
    for (const file of asset.files) {
      const buffer = contentStore.read(file.hash);
      images[imageSourceKey(asset.assetId, file.path)] = toDataUri(buffer, file.path, file.mime);
    }
  }

  const characters: Record<string, CharacterAssetLike> = {};
  const scenes: Record<string, SceneAssetLike> = {};
  const propAssets: Record<string, PropAssetLike> = {};
  const files: Record<string, Set<string>> = {};
  for (const asset of Object.values(snapshot.assets)) {
    files[asset.assetId] = new Set(asset.files.map((file) => file.path));
    if (asset.kind === 'character') {
      characters[asset.assetId] = asset.descriptor as unknown as CharacterAsset;
    } else if (asset.kind === 'scene') {
      scenes[asset.assetId] = asset.descriptor as unknown as SceneAsset;
    } else {
      propAssets[asset.assetId] = asset.descriptor as unknown as PropAsset;
    }
  }
  const bundle: EvaluatorAssetBundle = { characters, scenes, props: propAssets, files };

  // 2. 快照音频：包络供嘴型求值，音频文件供 FFmpeg 合成。
  const readyAudio = new Map<string, { file: string; durationMs: number; envelope: number[] }>();
  const envelopes: Record<string, number[]> = {};
  for (const entry of snapshot.audio) {
    const file = path.resolve(snapshotDir, entry.file);
    if (!file.startsWith(path.resolve(snapshotDir) + path.sep) || !existsSync(file)) continue;
    const envelope = [...entry.asset.envelope];
    readyAudio.set(entry.asset.id, { file, durationMs: entry.asset.durationMs, envelope });
    envelopes[entry.asset.id] = envelope;
  }

  const audioTracks: AudioTrack[] = [];
  sceneList.forEach((scene, sceneIndex) => {
    const span = spans[sceneIndex];
    for (const clip of scene.clips) {
      if (clip.type === 'dialogue') {
        if (!clip.audioAssetId) continue;
        const asset = readyAudio.get(clip.audioAssetId);
        if (!asset) continue;
        audioTracks.push({
          file: asset.file,
          startMs: globalStartMs(span, clip.startFrame, PROJECT_DEFAULTS.fps),
          durationMs: asset.durationMs,
          volume: 1,
        });
      } else if (clip.type === 'audio') {
        const asset = readyAudio.get(clip.audioAssetId);
        if (!asset) continue;
        const durationMs = Math.min(asset.durationMs, (clip.durationFrames / PROJECT_DEFAULTS.fps) * 1000);
        if (durationMs <= 0) continue;
        audioTracks.push({
          file: asset.file,
          startMs: globalStartMs(span, clip.startFrame, PROJECT_DEFAULTS.fps),
          durationMs,
          volume: Math.min(2, Math.max(0, clip.volume ?? 1)),
        });
      }
    }
  });

  // 3. 逐帧求值并分块。
  const transitionPlans = buildTransitionPlan(sceneList, spans);
  const chunks: RenderFrameChunk[] = [];
  const lastVisualByScene = new Map<string, RenderFrameVisual>();
  let previousSpanIndex = -1;
  let previousVisual: RenderFrameVisual | null = null;

  for (let videoFrame = 0; videoFrame < totalFrames; videoFrame += 1) {
    const projectFrame = videoFrameToProjectFrame(videoFrame, config.fps);
    const location = locateFrame(spans, projectFrame);
    if (!location) throw errors.render('导出时间轴为空，无法计算帧状态。');
    const scene = sceneList[location.spanIndex];
    if (!scene) throw errors.render(`场景「${location.span.sceneName}」的画面数据不可用。`);

    if (previousSpanIndex !== location.spanIndex) {
      if (previousSpanIndex >= 0 && previousVisual) {
        lastVisualByScene.set(sceneList[previousSpanIndex].sceneId, previousVisual);
      }
      previousSpanIndex = location.spanIndex;
    }

    const state = evaluateStageFrame({
      stage,
      assets: bundle,
      sceneId: scene.sceneId,
      frame: location.localFrame,
      fps: PROJECT_DEFAULTS.fps,
      logicalWidth: LOGICAL_WIDTH,
      logicalHeight: LOGICAL_HEIGHT,
      audioEnvelopes: envelopes,
    });
    if (!state) throw errors.render('舞台帧状态计算失败，无法继续渲染。');

    const backgroundKey = state.background
      ? imageSourceKey(state.background.assetId, state.background.file)
      : null;
    if (backgroundKey && !Object.prototype.hasOwnProperty.call(images, backgroundKey)) {
      throw errors.render(`导出缺少背景素材文件：${backgroundKey}`);
    }
    const layers: RenderLayer[] = state.layers.map((layer) => {
      const src = imageSourceKey(layer.assetId, layer.file);
      if (!Object.prototype.hasOwnProperty.call(images, src)) {
        throw errors.render(`导出缺少素材文件：${src}`);
      }
      return {
        src,
        width: layer.width,
        height: layer.height,
        matrix: { ...layer.matrix },
        opacity: layer.opacity,
      };
    });

    let subtitle: SubtitleView | null = null;
    if (state.subtitle) {
      const text = state.subtitle.text;
      const language = detectSubtitleLanguage(text);
      subtitle = {
        text,
        speakerName: state.subtitle.speakerName,
        lines: wrapSubtitle(text, language, 18),
        lineHeight: subtitleLineHeight(language, 36),
        language,
      };
    }
    const visual: RenderFrameVisual = { background: backgroundKey, layers, subtitle };

    const opacity = transitionOpacity(transitionPlans, location.spanIndex, location.localFrame);
    const previous =
      opacity === null
        ? null
        : lastVisualByScene.get(sceneList[location.spanIndex - 1]?.sceneId ?? '');
    const frame: RenderFrame = {
      ...visual,
      ...(opacity !== null && previous ? { transition: { previous, opacity } } : {}),
    };
    previousVisual = visual;

    const last = chunks[chunks.length - 1];
    if (last && sameRenderFrame(last.frame, frame)) {
      last.toFrame = videoFrame + 1;
    } else {
      chunks.push({ fromFrame: videoFrame, toFrame: videoFrame + 1, frame });
    }
  }

  const props: CompositionProps = {
    width: resolution.width,
    height: resolution.height,
    fps: config.fps,
    durationInFrames: totalFrames,
    logicalWidth: LOGICAL_WIDTH,
    logicalHeight: LOGICAL_HEIGHT,
    assets: images,
    frameChunks: chunks,
  };

  return {
    props,
    audioTracks,
    frameChunkCount: chunks.length,
    propsBytes: Buffer.byteLength(JSON.stringify(props), 'utf8'),
  };
}
