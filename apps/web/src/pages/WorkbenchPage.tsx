import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  DEFAULT_SCENE_TAIL_FRAMES,
  evaluateStageFrame,
  fitViewport,
  formatTimecode,
  safeAreaRect,
  sceneDurationFrames,
  type EvaluatedFrameState,
  type Size,
  type Viewport,
} from '@animation/animation-core';
import {
  ASSET_KIND_LABELS,
  CHARACTER_MODES,
  CHARACTER_MODE_LABELS,
  CLIP_TYPE_LABELS,
  DRAFT_CHARACTER_ANCHORS,
  INTERACTION_Z_RELATION_LABELS,
  INTERACTION_Z_RELATIONS,
  MATERIAL_STATUS_LABELS,
  MAX_CHARACTERS_PER_SCENE,
  MAX_CLIPS_PER_SCENE,
  MAX_INTERACTIONS_PER_SCENE,
  MAX_SCENES_PER_STAGE,
  MAX_SCENE_TRANSITION_FRAMES,
  MAX_STAGE_OBJECTS,
  OBJECT_ANCHOR_ROLE_LABELS,
  OBJECT_ANCHOR_ROLES,
  PROJECT_LANGUAGE_LABELS,
  PROJECT_LANGUAGES,
  SCENE_TRANSITION_PRESETS,
  STAGE_VIEWPORT,
  TIMELINE_VIEW,
  TRANSFORM_TARGET_KIND_LABELS,
  createEmptyScene,
  detectSubtitleLanguage,
  projectStageSchema,
  subtitleLineHeight,
  wrapSubtitle,
  type AudioAssetFile,
  type CharacterInstance,
  type CharacterMode,
  type ClipType,
  type InteractionInstance,
  type MaterialItem,
  type ObjectAnchorRole,
  type ObjectInstance,
  type Project,
  type ProjectLanguage,
  type ProjectStage,
  type SceneTransition,
  type StageClip,
  type StageScene,
  type TtsGenerateResult,
  type TtsProvider,
} from '@animation/shared';
import Button from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import DraftRestoreBanner from '../components/DraftRestoreBanner';
import InspectorSection from '../components/InspectorSection';
import StatusBadge from '../components/StatusBadge';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import {
  CheckboxField,
  ErrorBanner,
  NoticeBanner,
  NumberField,
  OptionalNumberField,
  SelectField,
} from '../components/fields';
import ClipEditorModal from '../features/timeline/ClipEditorModal';
import TimelinePanel from '../features/timeline/TimelinePanel';
import TransformKeyframeEditor from '../features/timeline/TransformKeyframeEditor';
import { transformDefaultsFor, type TransformTargetRef } from '../features/timeline/transformPresets';
import TtsDialog from '../features/tts/TtsDialog';
import {
  encodeVoiceChoice,
  engineSelectOptions,
  findVoiceProviderId,
  voiceSelectOptions,
} from '../features/tts/ttsOptions';
import ExportDialog from '../features/render/ExportDialog';
import StageCanvas, { type StageOwnerRef } from '../features/stage-editor/StageCanvas';
import type { StageLayerResolver } from '../features/stage-editor/stageRenderer';
import { audioFileUrl, getErrorMessage, projectAssetFileUrl, projectsApi, ttsApi } from '../lib/api';
import { formatDateTime, formatFramesAsSeconds } from '../lib/format';
import { useHistoryState, type CommitOptions } from '../lib/history';
import type { LocalDraft, ProjectAvailabilityReport, ResolvedProject, StageSelection } from '../lib/types';
import { clearLocalDraft, loadLocalDraft, useAutosave } from '../lib/useAutosave';
import { useUnsavedChangesGuard } from '../lib/useUnsavedChangesGuard';

type ButtonWithMouse = { value: string; label: string };

function pickActiveScene(stage: ProjectStage): StageScene | null {
  return stage.scenes.find((scene) => scene.sceneId === stage.activeSceneId) ?? stage.scenes[0] ?? null;
}

function uniqueId(prefix: string, used: Iterable<string>): string {
  const set = new Set(used);
  for (let index = 1; index < 100000; index += 1) {
    const id = `${prefix}-${index}`;
    if (!set.has(id)) return id;
  }
  return `${prefix}-${Date.now()}`;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function withFallback(options: ButtonWithMouse[], value: string, labelPrefix: string): ButtonWithMouse[] {
  if (!value || options.some((item) => item.value === value)) return options;
  return [{ value, label: `${value}（${labelPrefix}）` }, ...options];
}

interface DraftInputProps {
  value: string;
  onCommit: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  allowEmpty?: boolean;
  className?: string;
}

/** 文本输入：本地保留中间态，失焦或回车时才提交（避免把空字符串等非法中间态写进舞台）。 */
function DraftInput({ value, onCommit, placeholder, disabled, maxLength, allowEmpty = false, className = '' }: DraftInputProps) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (!allowEmpty && next.length === 0) {
      setText(value);
      return;
    }
    setText(next);
    if (next !== value) onCommit(next);
  };
  return (
    <input
      className={`field-input ${className}`}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      maxLength={maxLength}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

interface DraftTextareaProps {
  value: string;
  onCommit: (next: string) => void;
  disabled?: boolean;
  maxLength?: number;
  rows?: number;
}

function DraftTextarea({ value, onCommit, disabled, maxLength = 2000, rows = 3 }: DraftTextareaProps) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (next.length === 0) {
      setText(value);
      return;
    }
    setText(next);
    if (next !== value) onCommit(next);
  };
  return (
    <textarea
      className="field-input min-h-[64px] resize-y"
      rows={rows}
      value={text}
      disabled={disabled}
      maxLength={maxLength}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
    />
  );
}

/**
 * 动画工作台（PRD 7 / 8 / 9）：统一舞台运行时模型的全屏编辑器。
 * 左侧项目素材 → 中间 Pixi 舞台 + 时间轴 → 右侧场景 / 属性 / 交互检查器。
 * 舞台修改防抖自动保存并带撤销/重做；配音与导出复用独立弹窗。
 */
export default function WorkbenchPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();

  const [project, setProject] = useState<Project | null>(null);
  const [resolved, setResolved] = useState<ResolvedProject | null>(null);
  const [availability, setAvailability] = useState<ProjectAvailabilityReport | null>(null);
  const [audio, setAudio] = useState<AudioAssetFile | null>(null);
  const [stage, history] = useHistoryState<ProjectStage | null>(null);
  const { commit: commitHistory, reset: resetHistory, undo, redo, canUndo, canRedo } = history;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);
  const [localDraft, setLocalDraft] = useState<LocalDraft<ProjectStage> | null>(null);

  const [selection, setSelection] = useState<StageSelection | null>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pxPerFrame, setPxPerFrame] = useState<number>(TIMELINE_VIEW.defaultPxPerFrame);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  const [showSafeArea, setShowSafeArea] = useState(false);

  const [clipDialog, setClipDialog] = useState<{
    presetType: ClipType;
    presetCharacterInstanceId: string;
    presetStartFrame: number;
    presetTransformTarget: TransformTargetRef | null;
  } | null>(null);
  const [ttsOpen, setTtsOpen] = useState(false);
  const [ttsProviders, setTtsProviders] = useState<TtsProvider[]>([]);
  const [ttsProvidersError, setTtsProvidersError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [dialogLaunching, setDialogLaunching] = useState<'tts' | 'export' | null>(null);
  const [confirmDeleteSceneId, setConfirmDeleteSceneId] = useState<string | null>(null);
  const [confirmDeleteCharacterId, setConfirmDeleteCharacterId] = useState<string | null>(null);
  const [materialBusyId, setMaterialBusyId] = useState<string | null>(null);

  const stageKey = projectId ? `stage:${projectId}` : undefined;
  const save = useAutosave<ProjectStage>({
    value: stage,
    enabled: Boolean(projectId) && stage !== null,
    ...(stageKey ? { localKey: stageKey } : {}),
    onSave: async (value) => {
      if (!projectId) return;
      await projectsApi.saveStage(projectId, value);
    },
  });
  const { markSaved, saveNow } = save;

  const guard = useUnsavedChangesGuard({
    when: save.status !== 'saved' && !loading && stage !== null,
    onSave: save.saveNow,
  });

  // ── 加载项目 / 舞台 / 解析素材 / 可用性 / 音频 ─────────────────────────────
  useEffect(() => {
    if (!projectId) {
      setLoading(false);
      setLoadError('缺少项目 ID。');
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setNotice(null);
    setLocalDraft(null);
    setSelection(null);
    setFrame(0);
    setPlaying(false);
    setViewport(null);
    setStageSize({ width: 0, height: 0 });
    Promise.all([
      projectsApi.get(projectId),
      projectsApi.getStage(projectId),
      projectsApi.resolved(projectId),
      projectsApi.availability(projectId),
      ttsApi.listAudio(projectId),
    ])
      .then(([nextProject, nextStage, nextResolved, nextAvailability, nextAudio]) => {
        if (!active) return;
        const parsed = projectStageSchema.safeParse(nextStage);
        const parsedStage: ProjectStage = parsed.success ? parsed.data : nextStage;
        const normalizedStage: ProjectStage =
          parsedStage.activeSceneId !== null && parsedStage.scenes.some((item) => item.sceneId === parsedStage.activeSceneId)
            ? parsedStage
            : { ...parsedStage, activeSceneId: parsedStage.scenes[0]?.sceneId ?? null };
        // markSaved 会清掉本地草稿，必须先读出草稿再标记已保存
        const key = `stage:${projectId}`;
        const storedDraft = loadLocalDraft<ProjectStage>(key);
        setProject(nextProject);
        setResolved(nextResolved);
        setAvailability(nextAvailability);
        setAudio(nextAudio);
        resetHistory(normalizedStage);
        markSaved(normalizedStage);
        setLoading(false);
        if (storedDraft) {
          const parsedDraft = projectStageSchema.safeParse(storedDraft.value);
          if (!parsedDraft.success || JSON.stringify(parsedDraft.data) === JSON.stringify(normalizedStage)) {
            clearLocalDraft(key);
          } else {
            setLocalDraft({ savedAt: storedDraft.savedAt, value: parsedDraft.data });
          }
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setLoadError(getErrorMessage(cause));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, resetHistory, markSaved]);

  useEffect(() => {
    if (!projectId) {
      setTtsProviders([]);
      setTtsProvidersError(null);
      return;
    }
    let active = true;
    ttsApi
      .providers()
      .then((list) => {
        if (!active) return;
        setTtsProviders(list);
        setTtsProvidersError(null);
      })
      .catch((cause: unknown) => {
        if (active) setTtsProvidersError(getErrorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId]);

  const fps = project?.fps ?? 30;
  const logicalSize = useMemo<Size>(
    () => ({ width: project?.width ?? 1080, height: project?.height ?? 1920 }),
    [project],
  );

  const activeScene = useMemo(() => (stage ? pickActiveScene(stage) : null), [stage]);
  const activeSceneId = activeScene?.sceneId ?? null;
  const durationFrames = activeScene ? sceneDurationFrames(activeScene, DEFAULT_SCENE_TAIL_FRAMES) : 0;
  const clampedFrame = clampNumber(Math.round(frame), 0, durationFrames);

  // 场景切换或时长缩短后把播放头钳回有效范围
  useEffect(() => {
    setFrame((prev) => (prev > durationFrames ? durationFrames : prev));
    if (!activeSceneId) setPlaying(false);
  }, [durationFrames, activeSceneId]);

  // 撤销/重做/删除后清理失效的选中项
  useEffect(() => {
    if (!selection || !activeScene) return;
    const alive =
      selection.kind === 'object'
        ? activeScene.objects.some((item) => item.objectInstanceId === selection.id)
        : selection.kind === 'character'
          ? activeScene.characters.some((item) => item.characterInstanceId === selection.id)
          : selection.kind === 'clip'
            ? activeScene.clips.some((item) => item.clipId === selection.id)
            : activeScene.interactions.some((item) => item.interactionId === selection.id);
    if (!alive) setSelection(null);
  }, [selection, activeScene]);

  const fileSets = useMemo(() => {
    if (!resolved) return undefined;
    const out: Record<string, ReadonlySet<string>> = {};
    for (const [assetId, files] of Object.entries(resolved.files)) out[assetId] = new Set(files);
    return out;
  }, [resolved]);

  const audioEnvelopes = useMemo(() => {
    const out: Record<string, readonly number[]> = {};
    for (const asset of audio?.assets ?? []) {
      if (asset.status === 'ready') out[asset.id] = asset.envelope;
    }
    return out;
  }, [audio]);

  const readyAudioAssets = useMemo(() => (audio?.assets ?? []).filter((asset) => asset.status === 'ready'), [audio]);

  const audioOptions = useMemo<ButtonWithMouse[]>(
    () => [
      { value: '', label: '暂不绑定音频' },
      ...readyAudioAssets.map((asset) => ({
        value: asset.id,
        label: `${asset.id} · ${(asset.durationMs / 1000).toFixed(1)}s · ${asset.providerId}/${asset.voiceId}`,
      })),
    ],
    [readyAudioAssets],
  );

  const frameState = useMemo<EvaluatedFrameState | null>(() => {
    if (!stage || !activeScene || !project) return null;
    return evaluateStageFrame({
      stage,
      assets: {
        characters: resolved?.characters ?? {},
        scenes: resolved?.scenes ?? {},
        props: resolved?.props ?? {},
        ...(fileSets ? { files: fileSets } : {}),
      },
      sceneId: activeScene.sceneId,
      frame: clampedFrame,
      fps: project.fps,
      logicalWidth: project.width,
      logicalHeight: project.height,
      audioEnvelopes,
    });
  }, [stage, activeScene, project, resolved, fileSets, clampedFrame, audioEnvelopes]);

  const subtitle = useMemo(() => {
    const text = frameState?.subtitle?.text ?? '';
    if (!text) return null;
    const language = detectSubtitleLanguage(text);
    const fontSize = 46;
    return {
      fontSize,
      lineHeight: subtitleLineHeight(language, fontSize),
      lines: wrapSubtitle(text, language),
    };
  }, [frameState?.subtitle?.text]);

  const effectiveViewport = useMemo<Viewport>(() => {
    if (viewport) return viewport;
    if (stageSize.width > 0 && stageSize.height > 0) {
      return fitViewport(stageSize, logicalSize, STAGE_VIEWPORT.fitPadding, STAGE_VIEWPORT.minScale, STAGE_VIEWPORT.maxScale);
    }
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }, [viewport, stageSize, logicalSize]);

  const subtitleStyle = useMemo(() => {
    if (!subtitle || stageSize.width <= 0 || stageSize.height <= 0) return null;
    const safe = safeAreaRect(logicalSize, STAGE_VIEWPORT.safeAreaRatio);
    const scale = effectiveViewport.scale;
    const bottomLogical = logicalSize.height * 0.9;
    return {
      left: effectiveViewport.offsetX + safe.x * scale,
      width: safe.width * scale,
      bottom: stageSize.height - (effectiveViewport.offsetY + bottomLogical * scale),
      fontSize: subtitle.fontSize * scale,
      lineHeight: subtitle.lineHeight * scale,
    };
  }, [subtitle, stageSize, logicalSize, effectiveViewport]);

  const backgroundOptions = useMemo<ButtonWithMouse[]>(() => {
    const scenes = Object.values(resolved?.scenes ?? {}).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    const options: ButtonWithMouse[] = [
      { value: '', label: '无背景' },
      ...scenes.map((asset) => ({ value: asset.assetId, label: `${asset.name}（${asset.assetId}）` })),
    ];
    return withFallback(options, activeScene?.backgroundAssetId ?? '', '缺失素材');
  }, [resolved, activeScene?.backgroundAssetId]);

  const selectedOwners = useMemo(
    () => (selection && (selection.kind === 'object' || selection.kind === 'character') ? [selection.id] : []),
    [selection],
  );

  // ── 播放：rAF 推进帧，音频按 Clip 起点与当前帧对齐 ──────────────────────────
  const playStateRef = useRef({ frame: clampedFrame, durationFrames, fps });
  playStateRef.current = { frame: clampedFrame, durationFrames, fps };

  useEffect(() => {
    if (!playing) return;
    if (playStateRef.current.durationFrames <= 0) {
      setPlaying(false);
      return;
    }
    let raf = 0;
    const startTime = performance.now();
    let startFrame = playStateRef.current.frame;
    if (startFrame >= playStateRef.current.durationFrames) {
      startFrame = 0;
      setFrame(0);
    }
    const tick = (now: number) => {
      const current = playStateRef.current;
      const next = Math.min(current.durationFrames, startFrame + Math.floor(((now - startTime) / 1000) * current.fps));
      setFrame(next);
      if (next >= current.durationFrames) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, durationFrames]);

  const audioPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const audioAssetIds = useMemo(
    () => new Set(readyAudioAssets.map((asset) => asset.id)),
    [readyAudioAssets],
  );
  const audioAssetIdsRef = useRef(audioAssetIds);
  audioAssetIdsRef.current = audioAssetIds;

  useEffect(() => {
    const pool = audioPoolRef.current;
    const stopAll = (): void => {
      for (const element of pool.values()) {
        element.pause();
        element.currentTime = 0;
      }
      pool.clear();
    };
    if (!playing || !activeScene || !projectId) {
      stopAll();
      return;
    }
    const desired = new Map<string, { audioAssetId: string; volume: number; offsetSec: number }>();
    for (const clip of activeScene.clips) {
      if (clampedFrame < clip.startFrame || clampedFrame >= clip.startFrame + clip.durationFrames) continue;
      if (clip.type === 'dialogue' && clip.audioAssetId) {
        desired.set(`clip:${clip.clipId}`, {
          audioAssetId: clip.audioAssetId,
          volume: 1,
          offsetSec: (clampedFrame - clip.startFrame) / fps,
        });
      } else if (clip.type === 'audio') {
        desired.set(`clip:${clip.clipId}`, {
          audioAssetId: clip.audioAssetId,
          volume: clip.volume,
          offsetSec: (clampedFrame - clip.startFrame) / fps,
        });
      }
    }
    for (const [key, element] of [...pool.entries()]) {
      if (!desired.has(key)) {
        element.pause();
        element.currentTime = 0;
        pool.delete(key);
      }
    }
    for (const [key, item] of desired) {
      if (!audioAssetIdsRef.current.has(item.audioAssetId)) continue;
      let element = pool.get(key);
      if (!element) {
        element = new Audio(audioFileUrl(projectId, item.audioAssetId));
        element.preload = 'auto';
        pool.set(key, element);
      }
      element.volume = clampNumber(item.volume, 0, 1);
      try {
        if (element.paused) {
          element.currentTime = item.offsetSec;
          void element.play().catch(() => undefined);
        } else if (Math.abs(element.currentTime - item.offsetSec) > 0.3) {
          element.currentTime = item.offsetSec;
        }
      } catch {
        // 音频尚未加载完成时定位失败可忽略，后续帧会重试
      }
    }
  }, [playing, clampedFrame, activeScene, projectId, fps]);

  useEffect(
    () => () => {
      for (const element of audioPoolRef.current.values()) element.pause();
      audioPoolRef.current.clear();
    },
    [],
  );

  // ── 舞台变更（全部经过 history.commit，支持撤销/重做） ──────────────────────
  const commitScene = useCallback(
    (updater: (scene: StageScene) => StageScene, options?: CommitOptions): void => {
      commitHistory((prev) => {
        if (!prev) return prev;
        const current = pickActiveScene(prev);
        if (!current) return prev;
        const next = updater(current);
        if (next === current) return prev;
        return { ...prev, scenes: prev.scenes.map((item) => (item.sceneId === current.sceneId ? next : item)) };
      }, options);
    },
    [commitHistory],
  );

  const updateScene = useCallback(
    (sceneId: string, updater: (scene: StageScene) => StageScene, options?: CommitOptions): void => {
      commitHistory((prev) => {
        if (!prev) return prev;
        let changed = false;
        const scenes = prev.scenes.map((scene) => {
          if (scene.sceneId !== sceneId) return scene;
          const next = updater(scene);
          if (next !== scene) changed = true;
          return next;
        });
        return changed ? { ...prev, scenes } : prev;
      }, options);
    },
    [commitHistory],
  );

  const updateObject = useCallback(
    (objectId: string, patch: Partial<ObjectInstance>, options?: CommitOptions): void => {
      commitScene((scene) => {
        const index = scene.objects.findIndex((item) => item.objectInstanceId === objectId);
        if (index < 0) return scene;
        const current = scene.objects[index] as ObjectInstance;
        const objects = scene.objects.slice();
        objects[index] = { ...current, ...patch };
        return { ...scene, objects };
      }, options);
    },
    [commitScene],
  );

  const updateCharacter = useCallback(
    (characterId: string, patch: Partial<CharacterInstance>, options?: CommitOptions): void => {
      commitScene((scene) => {
        const index = scene.characters.findIndex((item) => item.characterInstanceId === characterId);
        if (index < 0) return scene;
        const current = scene.characters[index] as CharacterInstance;
        const characters = scene.characters.slice();
        characters[index] = { ...current, ...patch };
        return { ...scene, characters };
      }, options);
    },
    [commitScene],
  );

  const updateClip = useCallback(
    (clipId: string, updater: (clip: StageClip) => StageClip, options?: CommitOptions): void => {
      commitScene((scene) => {
        let changed = false;
        const clips = scene.clips.map((clip) => {
          if (clip.clipId !== clipId) return clip;
          const next = updater(clip);
          if (next !== clip) changed = true;
          return next;
        });
        return changed ? { ...scene, clips } : scene;
      }, options);
    },
    [commitScene],
  );

  const updateInteraction = useCallback(
    (interactionId: string, patch: Partial<InteractionInstance>, options?: CommitOptions): void => {
      commitScene((scene) => {
        const index = scene.interactions.findIndex((item) => item.interactionId === interactionId);
        if (index < 0) return scene;
        const current = scene.interactions[index] as InteractionInstance;
        const interactions = scene.interactions.slice();
        interactions[index] = { ...current, ...patch };
        return { ...scene, interactions };
      }, options);
    },
    [commitScene],
  );

  const deleteClip = useCallback(
    (clipId: string): void => {
      commitScene((scene) => {
        if (!scene.clips.some((clip) => clip.clipId === clipId)) return scene;
        return { ...scene, clips: scene.clips.filter((clip) => clip.clipId !== clipId) };
      });
      setSelection((prev) => (prev && prev.kind === 'clip' && prev.id === clipId ? null : prev));
    },
    [commitScene],
  );

  const deleteObject = useCallback(
    (objectId: string): void => {
      commitScene((scene) => {
        if (!scene.objects.some((item) => item.objectInstanceId === objectId)) return scene;
        const removedInteractions = new Set(
          scene.interactions.filter((item) => item.objectInstanceId === objectId).map((item) => item.interactionId),
        );
        return {
          ...scene,
          objects: scene.objects.filter((item) => item.objectInstanceId !== objectId),
          interactions: scene.interactions.filter((item) => item.objectInstanceId !== objectId),
          clips: scene.clips.filter(
            (clip) =>
              !(clip.type === 'interaction' && removedInteractions.has(clip.interactionId)) &&
              !(clip.type === 'transform' && clip.targetKind === 'object' && clip.targetId === objectId),
          ),
        };
      });
      setSelection((prev) => (prev && prev.kind === 'object' && prev.id === objectId ? null : prev));
    },
    [commitScene],
  );

  const deleteCharacter = useCallback(
    (characterId: string): void => {
      commitScene((scene) => {
        if (!scene.characters.some((item) => item.characterInstanceId === characterId)) return scene;
        const removedInteractions = new Set(
          scene.interactions
            .filter((item) => item.characterInstanceId === characterId)
            .map((item) => item.interactionId),
        );
        return {
          ...scene,
          characters: scene.characters.filter((item) => item.characterInstanceId !== characterId),
          interactions: scene.interactions.filter((item) => item.characterInstanceId !== characterId),
          clips: scene.clips.filter(
            (clip) =>
              !('characterInstanceId' in clip && clip.characterInstanceId === characterId) &&
              !(clip.type === 'transform' && clip.targetKind !== 'object' && clip.targetId === characterId) &&
              !(clip.type === 'interaction' && removedInteractions.has(clip.interactionId)),
          ),
        };
      });
      setSelection((prev) => (prev && prev.kind === 'character' && prev.id === characterId ? null : prev));
    },
    [commitScene],
  );

  const deleteInteraction = useCallback(
    (interactionId: string): void => {
      commitScene((scene) => {
        const hasInteraction = scene.interactions.some((item) => item.interactionId === interactionId);
        const hasClip = scene.clips.some((clip) => clip.type === 'interaction' && clip.interactionId === interactionId);
        if (!hasInteraction && !hasClip) return scene;
        return {
          ...scene,
          interactions: scene.interactions.filter((item) => item.interactionId !== interactionId),
          clips: scene.clips.filter((clip) => !(clip.type === 'interaction' && clip.interactionId === interactionId)),
        };
      });
      setSelection((prev) => (prev && prev.kind === 'interaction' && prev.id === interactionId ? null : prev));
    },
    [commitScene],
  );

  // 拖拽整段手势合并为一步撤销
  const gestureDragKeyRef = useRef<string | null>(null);
  const gestureSeqRef = useRef(0);

  const handleDragOwner = useCallback(
    (owner: StageOwnerRef, dx: number, dy: number, phase: 'move' | 'end'): void => {
      if (phase === 'end') {
        gestureDragKeyRef.current = null;
        return;
      }
      if (dx === 0 && dy === 0) return;
      if (gestureDragKeyRef.current === null) {
        gestureSeqRef.current += 1;
        gestureDragKeyRef.current = `drag:${owner.kind}:${owner.id}:${gestureSeqRef.current}`;
      }
      const key = gestureDragKeyRef.current;
      if (owner.kind === 'object') {
        commitScene(
          (scene) => ({
            ...scene,
            objects: scene.objects.map((item) =>
              item.objectInstanceId === owner.id ? { ...item, x: round2(item.x + dx), y: round2(item.y + dy) } : item,
            ),
          }),
          { key, windowMs: Number.POSITIVE_INFINITY },
        );
      } else {
        commitScene(
          (scene) => ({
            ...scene,
            characters: scene.characters.map((item) =>
              item.characterInstanceId === owner.id ? { ...item, x: round2(item.x + dx), y: round2(item.y + dy) } : item,
            ),
          }),
          { key, windowMs: Number.POSITIVE_INFINITY },
        );
      }
    },
    [commitScene],
  );

  const handleMoveClip = useCallback(
    (clipId: string, startFrame: number, phase: 'move' | 'end'): void => {
      if (phase === 'end') {
        gestureDragKeyRef.current = null;
        return;
      }
      if (gestureDragKeyRef.current === null) {
        gestureSeqRef.current += 1;
        gestureDragKeyRef.current = `clip-move:${clipId}:${gestureSeqRef.current}`;
      }
      const key = gestureDragKeyRef.current;
      commitScene(
        (scene) => {
          let changed = false;
          const clips = scene.clips.map((clip) => {
            if (clip.clipId !== clipId || clip.startFrame === startFrame) return clip;
            changed = true;
            return { ...clip, startFrame };
          });
          return changed ? { ...scene, clips } : scene;
        },
        { key, windowMs: Number.POSITIVE_INFINITY },
      );
    },
    [commitScene],
  );

  const handleResizeClip = useCallback(
    (clipId: string, durationFramesNext: number, phase: 'move' | 'end'): void => {
      if (phase === 'end') {
        gestureDragKeyRef.current = null;
        return;
      }
      if (gestureDragKeyRef.current === null) {
        gestureSeqRef.current += 1;
        gestureDragKeyRef.current = `clip-resize:${clipId}:${gestureSeqRef.current}`;
      }
      const key = gestureDragKeyRef.current;
      commitScene(
        (scene) => {
          let changed = false;
          const clips = scene.clips.map((clip) => {
            if (clip.clipId !== clipId || clip.durationFrames === durationFramesNext) return clip;
            changed = true;
            return { ...clip, durationFrames: durationFramesNext };
          });
          return changed ? { ...scene, clips } : scene;
        },
        { key, windowMs: Number.POSITIVE_INFINITY },
      );
    },
    [commitScene],
  );

  const handleSelectOwner = useCallback((owner: StageOwnerRef | null): void => {
    setSelection(owner ? { kind: owner.kind, id: owner.id } : null);
  }, []);

  const handleCanvasResize = useCallback((size: Size): void => {
    setStageSize((prev) => (prev.width === size.width && prev.height === size.height ? prev : size));
  }, []);

  const handleFrameChange = useCallback((next: number): void => {
    setPlaying(false);
    setFrame(Math.max(0, Math.round(next)));
  }, []);

  const handleFit = useCallback((): void => {
    if (stageSize.width <= 0 || stageSize.height <= 0) {
      setViewport(null);
      return;
    }
    setViewport(fitViewport(stageSize, logicalSize, STAGE_VIEWPORT.fitPadding, STAGE_VIEWPORT.minScale, STAGE_VIEWPORT.maxScale));
  }, [stageSize, logicalSize]);

  const resolver = useCallback<StageLayerResolver>(
    (assetId, file) => (projectId ? projectAssetFileUrl(projectId, assetId, file) : ''),
    [projectId],
  );

  const modalOpen =
    clipDialog !== null ||
    ttsOpen ||
    exportOpen ||
    confirmDeleteSceneId !== null ||
    confirmDeleteCharacterId !== null;

  // 快捷键：Ctrl+S 保存 / Ctrl+Z 撤销 / Ctrl+Shift+Z 重做 / Delete 删除选中 Clip
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableTarget(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 's') {
        event.preventDefault();
        void saveNow();
        return;
      }
      if (modalOpen) return;
      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selection?.kind === 'clip') {
        event.preventDefault();
        deleteClip(selection.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveNow, undo, redo, selection, deleteClip, modalOpen]);

  // ── 场景 / 实例操作 ─────────────────────────────────────────────────────────
  const handleSelectScene = (nextSceneId: string): void => {
    if (!stage || nextSceneId === activeSceneId) return;
    setPlaying(false);
    setSelection(null);
    setFrame(0);
    setNotice(null);
    commitHistory((prev) => (prev ? { ...prev, activeSceneId: nextSceneId } : prev), { key: 'active-scene' });
  };

  const handleAddScene = (): void => {
    if (!stage) return;
    if (stage.scenes.length >= MAX_SCENES_PER_STAGE) {
      setActionError(`最多只能创建 ${MAX_SCENES_PER_STAGE} 个场景。`);
      return;
    }
    const sceneId = uniqueId('scene', stage.scenes.map((item) => item.sceneId));
    const nextScene = createEmptyScene(sceneId, `场景 ${stage.scenes.length + 1}`);
    commitHistory(
      (prev) => (prev ? { ...prev, scenes: [...prev.scenes, nextScene], activeSceneId: nextScene.sceneId } : prev),
      { key: 'add-scene' },
    );
    setPlaying(false);
    setSelection(null);
    setFrame(0);
  };

  const handleMoveScene = (sceneId: string, direction: -1 | 1): void => {
    commitHistory((prev) => {
      if (!prev) return prev;
      const index = prev.scenes.findIndex((item) => item.sceneId === sceneId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= prev.scenes.length) return prev;
      const scenes = prev.scenes.slice();
      const moved = scenes[index] as StageScene;
      const swapped = scenes[target] as StageScene;
      scenes[index] = swapped;
      scenes[target] = moved;
      return { ...prev, scenes };
    });
  };

  const handleConfirmDeleteScene = (): void => {
    if (!confirmDeleteSceneId) return;
    commitHistory((prev) => {
      if (!prev) return prev;
      const remaining = prev.scenes.filter((item) => item.sceneId !== confirmDeleteSceneId);
      const nextActive = remaining.some((item) => item.sceneId === prev.activeSceneId)
        ? prev.activeSceneId
        : remaining[0]?.sceneId ?? null;
      return { ...prev, scenes: remaining, activeSceneId: nextActive };
    });
    setConfirmDeleteSceneId(null);
    setSelection(null);
    setPlaying(false);
    setFrame(0);
  };

  const handleAddProp = (item: MaterialItem): void => {
    if (!project || !activeScene) return;
    const prop = resolved?.props[item.assetId];
    if (!prop) {
      setActionError(`道具素材「${item.name}」尚未解析到可用版本，请先在素材库发布该素材。`);
      return;
    }
    if (activeScene.objects.length >= MAX_STAGE_OBJECTS) {
      setActionError(`每个场景最多 ${MAX_STAGE_OBJECTS} 个对象实例。`);
      return;
    }
    const objectInstanceId = uniqueId('obj', activeScene.objects.map((object) => object.objectInstanceId));
    const instance: ObjectInstance = {
      objectInstanceId,
      assetId: item.assetId,
      name: item.name,
      x: Math.round(project.width / 2),
      y: Math.round(project.height * 0.82),
      width: Math.min(10000, Math.max(1, Math.round(prop.defaultWidth))),
      height: Math.min(10000, Math.max(1, Math.round(prop.defaultHeight))),
      rotation: 0,
      depth: 0,
      flipX: false,
      zIndex: 10,
      visible: true,
    };
    commitScene((scene) => ({ ...scene, objects: [...scene.objects, instance] }), { key: `add-object:${objectInstanceId}` });
    setSelection({ kind: 'object', id: objectInstanceId });
  };

  const handleAddCharacter = (item: MaterialItem): void => {
    if (!project || !activeScene) return;
    const asset = resolved?.characters[item.assetId];
    if (!asset) {
      setActionError(`人物素材「${item.name}」尚未解析到可用版本，请先在素材库发布该素材。`);
      return;
    }
    if (activeScene.characters.length >= MAX_CHARACTERS_PER_SCENE) {
      setActionError(`每个场景最多 ${MAX_CHARACTERS_PER_SCENE} 个人物实例。`);
      return;
    }
    const characterInstanceId = uniqueId('char', activeScene.characters.map((character) => character.characterInstanceId));
    const anchor = DRAFT_CHARACTER_ANCHORS[activeScene.characters.length % DRAFT_CHARACTER_ANCHORS.length] ?? {
      x: 540,
      y: 1650,
    };
    const instance: CharacterInstance = {
      characterInstanceId,
      characterId: item.assetId,
      name: item.name,
      defaultAnimationMode: asset.defaultAnimationMode ?? 'image',
      x: Math.round((anchor.x / 1080) * project.width),
      y: Math.round((anchor.y / 1920) * project.height),
      scale: 1,
      rotation: 0,
      depth: 0,
      flipX: false,
      zIndex: 20,
      visible: true,
    };
    commitScene((scene) => ({ ...scene, characters: [...scene.characters, instance] }), {
      key: `add-character:${characterInstanceId}`,
    });
    setSelection({ kind: 'character', id: characterInstanceId });
  };

  const handleToggleMaterial = async (item: MaterialItem, enabled: boolean): Promise<void> => {
    if (!projectId) return;
    setMaterialBusyId(item.assetId);
    setActionError(null);
    try {
      await projectsApi.setMaterialEnabled(projectId, item.assetId, enabled);
      const [nextAvailability, nextResolved] = await Promise.all([
        projectsApi.availability(projectId),
        projectsApi.resolved(projectId),
      ]);
      setAvailability(nextAvailability);
      setResolved(nextResolved);
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setMaterialBusyId(null);
    }
  };

  const setSceneBackground = (assetId: string | null): void => {
    if (!activeScene) return;
    const sceneId = activeScene.sceneId;
    updateScene(
      sceneId,
      (scene) => (scene.backgroundAssetId === assetId ? scene : { ...scene, backgroundAssetId: assetId }),
      { key: `scene-bg:${sceneId}` },
    );
  };

  const handleSceneTransitionChange = (sceneId: string, value: string): void => {
    let transition: SceneTransition | null = null;
    if (value.startsWith('custom-')) {
      const frames = clampNumber(
        Math.round(Number(value.slice('custom-'.length)) || 1),
        1,
        MAX_SCENE_TRANSITION_FRAMES,
      );
      transition = { type: 'fade', durationFrames: frames };
    } else {
      const preset = SCENE_TRANSITION_PRESETS.find((item) => item.id === value);
      transition = preset && preset.durationFrames > 0 ? { type: 'fade', durationFrames: preset.durationFrames } : null;
    }
    updateScene(sceneId, (scene) => ({ ...scene, transition }), { key: `scene-transition:${sceneId}` });
  };

  const handleAddInteraction = (): void => {
    if (!activeScene) return;
    if (activeScene.interactions.length >= MAX_INTERACTIONS_PER_SCENE) {
      setActionError(`每个场景最多 ${MAX_INTERACTIONS_PER_SCENE} 个交互。`);
      return;
    }
    const character = activeScene.characters[0];
    const object = activeScene.objects[0];
    if (!character || !object) {
      setActionError('创建交互需要场景中至少有 1 个人物实例和 1 个对象实例（先从左侧素材面板加入）。');
      return;
    }
    const asset = resolved?.characters[character.characterId];
    const mode = character.defaultAnimationMode;
    const poses = mode === 'image' ? asset?.image?.poses ?? [] : asset?.rig?.poses ?? [];
    const poseId = poses[0]?.poseId;
    if (!poseId) {
      setActionError(`人物「${character.name}」在${CHARACTER_MODE_LABELS[mode]}下没有可用姿态，无法创建交互。`);
      return;
    }
    const prop = resolved?.props[object.assetId];
    const anchor = prop?.anchors[0] ?? null;
    const interactionId = uniqueId('ix', activeScene.interactions.map((item) => item.interactionId));
    const instance: InteractionInstance = {
      interactionId,
      characterInstanceId: character.characterInstanceId,
      objectInstanceId: object.objectInstanceId,
      mode,
      objectAnchorId: anchor?.anchorId ?? null,
      anchorRole: anchor?.role ?? 'custom',
      holdPoseId: poseId,
      holdSequenceId: null,
      contactX: 0.5,
      contactY: 0.5,
      offsetX: 0,
      offsetY: 0,
      rotation: 0,
      scaleMultiplier: 1,
      zRelation: 'front',
    };
    commitScene((scene) => ({ ...scene, interactions: [...scene.interactions, instance] }), {
      key: `add-interaction:${interactionId}`,
    });
    setSelection({ kind: 'interaction', id: interactionId });
  };

  const handleRequestAddClip = (
    presetType: ClipType,
    presetCharacterInstanceId: string,
    presetStartFrame: number,
    presetTransformTarget: TransformTargetRef | null = null,
  ): void => {
    if (!activeScene) return;
    if (activeScene.clips.length >= MAX_CLIPS_PER_SCENE) {
      setActionError(`每个场景最多 ${MAX_CLIPS_PER_SCENE} 个 Clip。`);
      return;
    }
    setPlaying(false);
    setClipDialog({ presetType, presetCharacterInstanceId, presetStartFrame, presetTransformTarget });
  };

  const handleClipSubmit = (clip: StageClip): void => {
    commitScene((scene) => ({ ...scene, clips: [...scene.clips, clip] }), { key: `add-clip:${clip.clipId}` });
    setClipDialog(null);
    setSelection({ kind: 'clip', id: clip.clipId });
  };

  const handleRestoreDraft = (): void => {
    if (!localDraft) return;
    resetHistory(localDraft.value);
    setLocalDraft(null);
    setSelection(null);
    setPlaying(false);
    setFrame(0);
  };

  const handleDiscardDraft = (): void => {
    if (stageKey) clearLocalDraft(stageKey);
    setLocalDraft(null);
  };

  const handleOpenTts = async (): Promise<void> => {
    if (!project || dialogLaunching) return;
    setDialogLaunching('tts');
    setActionError(null);
    try {
      const savedOk = await saveNow();
      if (!savedOk) {
        setActionError('舞台保存失败，无法启动配音。请先解决保存问题后再试。');
        return;
      }
      setPlaying(false);
      setTtsOpen(true);
    } finally {
      setDialogLaunching(null);
    }
  };

  const handleOpenExport = async (): Promise<void> => {
    if (!project || dialogLaunching) return;
    setDialogLaunching('export');
    setActionError(null);
    try {
      const savedOk = await saveNow();
      if (!savedOk) {
        setActionError('舞台保存失败，无法启动导出。请先解决保存问题后再试。');
        return;
      }
      setPlaying(false);
      setExportOpen(true);
    } finally {
      setDialogLaunching(null);
    }
  };

  const handleTtsGenerated = (result: TtsGenerateResult): void => {
    // 服务端已把配音结果写入项目舞台：直接采用并重置撤销栈与保存基线；弹窗保持打开以支持逐句重生成。
    resetHistory(result.stage);
    markSaved(result.stage);
    setAudio(result.audio);
    setSelection(null);
    setPlaying(false);
    setNotice({
      tone: result.skipped.length > 0 ? 'warning' : 'success',
      text: `配音完成：成功 ${result.generated.length} 句${result.skipped.length > 0 ? `，跳过 ${result.skipped.length} 句` : ''}；时间轴已按真实音频时长更新（项目总时长 ${result.projectDurationFrames} 帧）。`,
    });
  };

  const handleTogglePlay = (): void => {
    if (!activeScene || durationFrames <= 0) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (clampedFrame >= durationFrames) setFrame(0);
    setPlaying(true);
  };

  if (loading) {
    return <div className="flex h-full items-center justify-center text-sm text-muted">正在加载工作台…</div>;
  }

  if (loadError || !projectId || !project || !stage) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-[520px]">
          <ErrorBanner message={loadError ?? '项目不存在或已被删除。'} />
          <div className="mt-4">
            <Button onClick={() => navigate('/')}>返回项目首页</Button>
          </div>
        </div>
      </div>
    );
  }

  // ── 派生：选中项 / 文案辅助（早退后 project / stage 已非空） ───────────────
  const materials = availability?.materials ?? [];
  const issues = availability?.issues ?? [];
  const fpsValue = project.fps;

  const selectedObject =
    selection?.kind === 'object'
      ? activeScene?.objects.find((item) => item.objectInstanceId === selection.id) ?? null
      : null;
  const selectedCharacter =
    selection?.kind === 'character'
      ? activeScene?.characters.find((item) => item.characterInstanceId === selection.id) ?? null
      : null;
  const selectedClip =
    selection?.kind === 'clip' ? activeScene?.clips.find((item) => item.clipId === selection.id) ?? null : null;
  const selectedInteraction =
    selection?.kind === 'interaction'
      ? activeScene?.interactions.find((item) => item.interactionId === selection.id) ?? null
      : null;

  const characterEngineOptions = withFallback(
    engineSelectOptions(ttsProviders, '自动选择（按语言路由）'),
    selectedCharacter?.providerId ?? '',
    '已保存引擎不存在',
  );
  const characterTts = (() => {
    const providerId = selectedCharacter?.providerId ?? '';
    const savedVoiceId =
      selectedCharacter?.voiceByLanguage?.[project.language] ?? selectedCharacter?.voiceId ?? '';
    const voiceOptions = voiceSelectOptions(
      ttsProviders,
      providerId,
      project.language,
      providerId ? '引擎默认音色（按语言）' : '跟随自动路由的默认音色',
    );
    const inferredProviderId = providerId || findVoiceProviderId(ttsProviders, savedVoiceId) || '';
    const voiceChoice = savedVoiceId && inferredProviderId ? encodeVoiceChoice(inferredProviderId, savedVoiceId) : '';
    const optionsWithFallback =
      voiceChoice && !voiceOptions.some((item) => item.value === voiceChoice)
        ? [
            {
              value: voiceChoice,
              label: `${savedVoiceId}（已保存音色不可用）`,
              providerId: inferredProviderId,
              voiceId: savedVoiceId,
              language: null,
            },
            ...voiceOptions,
          ]
        : voiceOptions;
    return {
      options: optionsWithFallback,
      choice: voiceChoice,
      provider: providerId ? ttsProviders.find((item) => item.id === providerId) ?? null : null,
    };
  })();

  const characterName = (id: string | null | undefined): string => {
    if (!id) return '旁白';
    return activeScene?.characters.find((item) => item.characterInstanceId === id)?.name ?? id;
  };
  const objectName = (id: string): string =>
    activeScene?.objects.find((item) => item.objectInstanceId === id)?.name ?? id;

  const poseEntries = (instance: CharacterInstance | null, mode?: CharacterMode): ButtonWithMouse[] => {
    if (!instance) return [];
    const asset = resolved?.characters[instance.characterId];
    if (!asset) return [];
    const effectiveMode = mode ?? instance.defaultAnimationMode;
    const poses = effectiveMode === 'image' ? asset.image?.poses ?? [] : asset.rig?.poses ?? [];
    return poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` }));
  };
  const sequenceEntries = (instance: CharacterInstance | null): ButtonWithMouse[] => {
    if (!instance) return [];
    const asset = resolved?.characters[instance.characterId];
    return (asset?.image?.sequences ?? []).map((item) => ({ value: item.sequenceId, label: `${item.name}（${item.sequenceId}）` }));
  };
  const motionEntries = (instance: CharacterInstance | null): ButtonWithMouse[] => {
    if (!instance) return [];
    const asset = resolved?.characters[instance.characterId];
    return (asset?.rig?.motions ?? []).map((item) => ({ value: item.motionId, label: `${item.name}（${item.motionId}）` }));
  };

  const sceneBeingDeleted = confirmDeleteSceneId
    ? stage.scenes.find((scene) => scene.sceneId === confirmDeleteSceneId) ?? null
    : null;
  const characterBeingDeleted = confirmDeleteCharacterId
    ? activeScene?.characters.find((item) => item.characterInstanceId === confirmDeleteCharacterId) ?? null
    : null;
  const characterDeleteCounts = (() => {
    if (!confirmDeleteCharacterId || !activeScene) return { clips: 0, interactions: 0 };
    const removedInteractions = new Set(
      activeScene.interactions
        .filter((item) => item.characterInstanceId === confirmDeleteCharacterId)
        .map((item) => item.interactionId),
    );
    const clips = activeScene.clips.filter(
      (clip) =>
        ('characterInstanceId' in clip && clip.characterInstanceId === confirmDeleteCharacterId) ||
        (clip.type === 'transform' &&
          clip.targetKind !== 'object' &&
          clip.targetId === confirmDeleteCharacterId) ||
        (clip.type === 'interaction' && removedInteractions.has(clip.interactionId)),
    ).length;
    return { clips, interactions: removedInteractions.size };
  })();

  const sceneIndex = activeScene ? stage.scenes.findIndex((item) => item.sceneId === activeScene.sceneId) : -1;
  const transitionValue = activeScene?.transition
    ? SCENE_TRANSITION_PRESETS.find(
        (preset) => preset.id !== 'none' && preset.durationFrames === activeScene.transition?.durationFrames,
      )?.id ?? `custom-${activeScene.transition.durationFrames}`
    : 'none';
  const transitionOptions: ButtonWithMouse[] = [
    ...SCENE_TRANSITION_PRESETS.map((preset) => ({ value: preset.id as string, label: preset.label })),
    ...(activeScene?.transition && transitionValue.startsWith('custom-')
      ? [{ value: transitionValue, label: `自定义淡化 ${activeScene.transition.durationFrames} 帧` }]
      : []),
  ];

  const frameIssues = frameState?.issues ?? [];

  const renderClipInspector = (clip: StageClip) => {
    const clipId = clip.clipId;
    const instance =
      'characterInstanceId' in clip && clip.characterInstanceId !== null
        ? activeScene?.characters.find((item) => item.characterInstanceId === clip.characterInstanceId) ?? null
        : null;
    const baseFields = (
      <div className="grid grid-cols-2 gap-2">
        <NumberField
          label="起始帧（整数）"
          value={clip.startFrame}
          min={0}
          step={1}
          onChange={(value) =>
            updateClip(
              clipId,
              (item) => {
                const next = Math.max(0, Math.round(value));
                return item.startFrame === next ? item : { ...item, startFrame: next };
              },
              { key: `clip:${clipId}:start` },
            )
          }
        />
        <NumberField
          label="时长（帧）"
          value={clip.durationFrames}
          min={1}
          step={1}
          onChange={(value) =>
            updateClip(
              clipId,
              (item) => {
                const next = Math.max(1, Math.round(value));
                return item.durationFrames === next ? item : { ...item, durationFrames: next };
              },
              { key: `clip:${clipId}:duration` },
            )
          }
        />
      </div>
    );

    let detail: ReactNode = null;
    if (clip.type === 'pose') {
      const options = withFallback(poseEntries(instance, clip.mode), clip.poseId, '姿态缺失');
      detail = (
        <>
          <div>
            <span className="field-label">姿态所在模式</span>
            <SelectField
              value={clip.mode ?? ''}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) =>
                    item.type === 'pose' ? { ...item, mode: value ? (value as CharacterMode) : undefined } : item,
                  { key: `clip:${clipId}:pose-mode` },
                )
              }
              options={[
                { value: '', label: '跟随人物实例默认模式' },
                ...CHARACTER_MODES.map((mode) => ({ value: mode, label: CHARACTER_MODE_LABELS[mode] })),
              ]}
            />
          </div>
          <div>
            <span className="field-label">姿态</span>
            <SelectField
              value={clip.poseId}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'pose' && item.poseId !== value ? { ...item, poseId: value } : item),
                  { key: `clip:${clipId}:pose-id` },
                )
              }
              options={options.length > 0 ? options : [{ value: clip.poseId, label: clip.poseId }]}
            />
          </div>
        </>
      );
    } else if (clip.type === 'sequence') {
      const options = withFallback(sequenceEntries(instance), clip.sequenceId, '序列缺失');
      detail = (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <span className="field-label">图片序列</span>
            <SelectField
              value={clip.sequenceId}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'sequence' && item.sequenceId !== value ? { ...item, sequenceId: value } : item),
                  { key: `clip:${clipId}:sequence-id` },
                )
              }
              options={options}
            />
          </div>
          <NumberField
            label="播放速度（倍）"
            value={clip.speed}
            min={0.1}
            max={8}
            step={0.1}
            onChange={(value) =>
              updateClip(
                clipId,
                (item) => (item.type === 'sequence' && item.speed !== value ? { ...item, speed: value } : item),
                { key: `clip:${clipId}:speed` },
              )
            }
          />
        </div>
      );
    } else if (clip.type === 'rig_motion') {
      const options = withFallback(motionEntries(instance), clip.motionId, '动作缺失');
      detail = (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="field-label">骨骼动作</span>
              <SelectField
                value={clip.motionId}
                onChange={(value) =>
                  updateClip(
                    clipId,
                    (item) => (item.type === 'rig_motion' && item.motionId !== value ? { ...item, motionId: value } : item),
                    { key: `clip:${clipId}:motion-id` },
                  )
                }
                options={options}
              />
            </div>
            <NumberField
              label="播放速度（倍）"
              value={clip.speed}
              min={0.1}
              max={8}
              step={0.1}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'rig_motion' && item.speed !== value ? { ...item, speed: value } : item),
                  { key: `clip:${clipId}:speed` },
                )
              }
            />
          </div>
          <CheckboxField
            label="循环播放"
            checked={Boolean(clip.loop)}
            onChange={(checked) =>
              updateClip(
                clipId,
                (item) => (item.type === 'rig_motion' ? { ...item, loop: checked } : item),
                { key: `clip:${clipId}:loop` },
              )
            }
          />
        </>
      );
    } else if (clip.type === 'transform') {
      const targetKind = clip.targetKind ?? 'character';
      const targetInstance =
        targetKind === 'character'
          ? activeScene?.characters.find((item) => item.characterInstanceId === clip.targetId) ?? null
          : activeScene?.objects.find((item) => item.objectInstanceId === clip.targetId) ?? null;
      const targetDefaults = transformDefaultsFor(targetInstance);
      const targetName = targetKind === 'character' ? characterName(clip.targetId) : objectName(clip.targetId);
      detail = (
        <>
          <div className="rounded border border-line bg-panel px-2 py-1.5 text-[11px] leading-4 text-muted">
            目标：{TRANSFORM_TARGET_KIND_LABELS[targetKind]}「{targetName}」。属性值为绝对目标值，未设关键帧的属性沿用实例基础值；Clip 结束后恢复实例基础值。
          </div>
          <TransformKeyframeEditor
            keyframes={clip.keyframes}
            defaults={targetDefaults}
            maxFrameHint={Math.max(0, clip.durationFrames - 1)}
            onChange={(keyframes) =>
              updateClip(
                clipId,
                (item) => (item.type === 'transform' && item.keyframes !== keyframes ? { ...item, keyframes } : item),
                { key: `clip:${clipId}:keyframes` },
              )
            }
          />
        </>
      );
    } else if (clip.type === 'interaction') {
      const options = withFallback(
        (activeScene?.interactions ?? []).map((item) => ({
          value: item.interactionId,
          label: `${item.interactionId}（${characterName(item.characterInstanceId)} → ${objectName(item.objectInstanceId)}）`,
        })),
        clip.interactionId,
        '交互缺失',
      );
      detail = (
        <div>
          <span className="field-label">交互实例</span>
          <SelectField
            value={clip.interactionId}
            onChange={(value) =>
              updateClip(
                clipId,
                (item) =>
                  item.type === 'interaction' && item.interactionId !== value ? { ...item, interactionId: value } : item,
                { key: `clip:${clipId}:interaction-id` },
              )
            }
            options={options}
          />
        </div>
      );
    } else if (clip.type === 'dialogue') {
      const poseOptions = withFallback(poseEntries(instance), clip.poseId ?? '', '姿态缺失');
      detail = (
        <>
          <div>
            <span className="field-label">对白文本（1..2000 字符）</span>
            <DraftTextarea
              value={clip.text}
              onCommit={(next) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'dialogue' && item.text !== next ? { ...item, text: next } : item),
                  { key: `clip:${clipId}:text` },
                )
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="field-label">说话人名称</span>
              <DraftInput
                value={clip.speakerName}
                allowEmpty
                maxLength={80}
                placeholder={instance?.name ?? '旁白'}
                onCommit={(next) =>
                  updateClip(
                    clipId,
                    (item) => (item.type === 'dialogue' && item.speakerName !== next ? { ...item, speakerName: next } : item),
                    { key: `clip:${clipId}:speaker` },
                  )
                }
              />
            </div>
            <div>
              <span className="field-label">配音语言</span>
              <SelectField
                value={clip.language ?? ''}
                onChange={(value) =>
                  updateClip(
                    clipId,
                    (item) => {
                      if (item.type !== 'dialogue') return item;
                      const next = value ? (value as ProjectLanguage) : undefined;
                      return item.language === next ? item : { ...item, language: next };
                    },
                    { key: `clip:${clipId}:language` },
                  )
                }
                options={[
                  { value: '', label: '自动（按文字检测）' },
                  ...PROJECT_LANGUAGES.map((value) => ({ value, label: PROJECT_LANGUAGE_LABELS[value] })),
                ]}
              />
            </div>
            <div>
              <span className="field-label">绑定配音音频</span>
              <SelectField
                value={clip.audioAssetId ?? ''}
                onChange={(value) =>
                  updateClip(
                    clipId,
                    (item) => {
                      if (item.type !== 'dialogue') return item;
                      const next = value || undefined;
                      return item.audioAssetId === next ? item : { ...item, audioAssetId: next };
                    },
                    { key: `clip:${clipId}:audio` },
                  )
                }
                options={withFallback(audioOptions, clip.audioAssetId ?? '', '音频缺失')}
              />
            </div>
            <div>
              <span className="field-label">说话姿态（可覆盖基础姿态）</span>
              <SelectField
                value={clip.poseId ?? ''}
                onChange={(value) =>
                  updateClip(
                    clipId,
                    (item) => {
                      if (item.type !== 'dialogue') return item;
                      const next = value || null;
                      return (item.poseId ?? null) === next ? item : { ...item, poseId: next };
                    },
                    { key: `clip:${clipId}:dialogue-pose` },
                  )
                }
                options={[{ value: '', label: '不指定（跟随基础姿态）' }, ...poseOptions]}
              />
            </div>
          </div>
          <CheckboxField
            label="手动定时（配音时保护起始帧，只延长不缩短）"
            checked={clip.manuallyTimed}
            onChange={(checked) =>
              updateClip(
                clipId,
                (item) => (item.type === 'dialogue' ? { ...item, manuallyTimed: checked } : item),
                { key: `clip:${clipId}:timed` },
              )
            }
          />
          {(clip.providerId || clip.voiceId) && (
            <p className="text-[11px] leading-4 text-muted">
              上次配音：{clip.providerId ?? '—'} / {clip.voiceId ?? '—'}
            </p>
          )}
        </>
      );
    } else if (clip.type === 'subtitle') {
      detail = (
        <div>
          <span className="field-label">字幕文本（1..2000 字符）</span>
          <DraftTextarea
            value={clip.text}
            onCommit={(next) =>
              updateClip(
                clipId,
                (item) => (item.type === 'subtitle' && item.text !== next ? { ...item, text: next } : item),
                { key: `clip:${clipId}:text` },
              )
            }
          />
        </div>
      );
    } else {
      detail = (
        <>
          <div>
            <span className="field-label">音频资产</span>
            <SelectField
              value={clip.audioAssetId}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'audio' && value && item.audioAssetId !== value ? { ...item, audioAssetId: value } : item),
                  { key: `clip:${clipId}:audio` },
                )
              }
              options={withFallback(audioOptions, clip.audioAssetId, '音频缺失')}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="field-label">显示名称</span>
              <DraftInput
                value={clip.name}
                allowEmpty
                maxLength={80}
                onCommit={(next) =>
                  updateClip(
                    clipId,
                    (item) => (item.type === 'audio' && item.name !== next ? { ...item, name: next } : item),
                    { key: `clip:${clipId}:name` },
                  )
                }
              />
            </div>
            <NumberField
              label="音量（0..2）"
              value={clip.volume}
              min={0}
              max={2}
              step={0.05}
              onChange={(value) =>
                updateClip(
                  clipId,
                  (item) => (item.type === 'audio' && item.volume !== value ? { ...item, volume: value } : item),
                  { key: `clip:${clipId}:volume` },
                )
              }
            />
          </div>
        </>
      );
    }

    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="rounded border border-accent/50 bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent">
            {CLIP_TYPE_LABELS[clip.type]}
          </span>
          <span className="text-[10px] text-muted">{clip.clipId}</span>
        </div>
        {baseFields}
        {detail}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted">
            {clip.type === 'dialogue'
              ? `人物：${characterName(clip.characterInstanceId)}`
              : clip.type === 'transform'
                ? clip.targetKind === 'object'
                  ? `道具：${objectName(clip.targetId)}`
                  : `人物：${characterName(clip.targetId)}`
                : 'characterInstanceId' in clip
                  ? `人物：${characterName(clip.characterInstanceId)}`
                  : '全局轨道'}
          </span>
          <Button variant="danger" className="h-7 px-2 text-[11px]" onClick={() => deleteClip(clipId)}>
            删除 Clip
          </Button>
        </div>
      </div>
    );
  };

  const renderInteractionInspector = (interaction: InteractionInstance) => {
    const ixId = interaction.interactionId;
    const patch = (next: Partial<InteractionInstance>, suffix: string): void => {
      updateInteraction(ixId, next, { key: `ix:${ixId}:${suffix}` });
    };
    const ixChar = activeScene?.characters.find((item) => item.characterInstanceId === interaction.characterInstanceId) ?? null;
    const ixObj = activeScene?.objects.find((item) => item.objectInstanceId === interaction.objectInstanceId) ?? null;
    const ixAsset = ixChar ? resolved?.characters[ixChar.characterId] : undefined;
    const ixPoses = interaction.mode === 'image' ? ixAsset?.image?.poses ?? [] : ixAsset?.rig?.poses ?? [];
    const ixSequences = ixAsset?.image?.sequences ?? [];
    const ixProp = ixObj ? resolved?.props[ixObj.assetId] : undefined;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="rounded border border-warning/50 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">交互</span>
          <span className="text-[10px] text-muted">{interaction.interactionId}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <span className="field-label">人物实例</span>
            <SelectField
              value={interaction.characterInstanceId}
              onChange={(value) => patch({ characterInstanceId: value }, 'character')}
              options={withFallback(
                (activeScene?.characters ?? []).map((item) => ({
                  value: item.characterInstanceId,
                  label: `${item.name}（${item.characterInstanceId}）`,
                })),
                interaction.characterInstanceId,
                '人物缺失',
              )}
            />
          </div>
          <div>
            <span className="field-label">对象实例</span>
            <SelectField
              value={interaction.objectInstanceId}
              onChange={(value) => patch({ objectInstanceId: value }, 'object')}
              options={withFallback(
                (activeScene?.objects ?? []).map((item) => ({
                  value: item.objectInstanceId,
                  label: `${item.name}（${item.objectInstanceId}）`,
                })),
                interaction.objectInstanceId,
                '对象缺失',
              )}
            />
          </div>
          <div>
            <span className="field-label">交互模式</span>
            <SelectField
              value={interaction.mode}
              onChange={(value) => patch({ mode: value as CharacterMode }, 'mode')}
              options={CHARACTER_MODES.map((mode) => ({ value: mode, label: CHARACTER_MODE_LABELS[mode] }))}
            />
          </div>
          <div>
            <span className="field-label">对象锚点</span>
            <SelectField
              value={interaction.objectAnchorId ?? ''}
              onChange={(value) => patch({ objectAnchorId: value || null }, 'anchor')}
              options={withFallback(
                [
                  { value: '', label: '不指定锚点' },
                  ...(ixProp?.anchors ?? []).map((anchor) => ({
                    value: anchor.anchorId,
                    label: `${anchor.name || OBJECT_ANCHOR_ROLE_LABELS[anchor.role]}（${anchor.anchorId}）`,
                  })),
                ],
                interaction.objectAnchorId ?? '',
                '锚点缺失',
              )}
            />
          </div>
          <div>
            <span className="field-label">锚点角色</span>
            <SelectField
              value={interaction.anchorRole}
              onChange={(value) => patch({ anchorRole: value as ObjectAnchorRole }, 'anchor-role')}
              options={OBJECT_ANCHOR_ROLES.map((role) => ({ value: role, label: OBJECT_ANCHOR_ROLE_LABELS[role] }))}
            />
          </div>
          <div>
            <span className="field-label">Z 遮挡关系</span>
            <SelectField
              value={interaction.zRelation}
              onChange={(value) => patch({ zRelation: value as InteractionInstance['zRelation'] }, 'z-relation')}
              options={INTERACTION_Z_RELATIONS.map((relation) => ({
                value: relation,
                label: INTERACTION_Z_RELATION_LABELS[relation],
              }))}
            />
          </div>
        </div>
        <div>
          <span className="field-label">保持姿态（holdPoseId）</span>
          <SelectField
            value={interaction.holdPoseId}
            onChange={(value) => patch({ holdPoseId: value }, 'hold-pose')}
            options={withFallback(
              ixPoses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` })),
              interaction.holdPoseId,
              '姿态缺失',
            )}
          />
        </div>
        <div>
          <span className="field-label">保持序列（可选）</span>
          <SelectField
            value={interaction.holdSequenceId ?? ''}
            onChange={(value) => patch({ holdSequenceId: value || null }, 'hold-sequence')}
            options={withFallback(
              [
                { value: '', label: '无' },
                ...ixSequences.map((item) => ({ value: item.sequenceId, label: `${item.name}（${item.sequenceId}）` })),
              ],
              interaction.holdSequenceId ?? '',
              '序列缺失',
            )}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="接触点 X（0..1）" value={interaction.contactX} min={0} max={1} step={0.01} onChange={(value) => patch({ contactX: value }, 'contact-x')} />
          <NumberField label="接触点 Y（0..1）" value={interaction.contactY} min={0} max={1} step={0.01} onChange={(value) => patch({ contactY: value }, 'contact-y')} />
          <NumberField label="偏移 X（px）" value={interaction.offsetX} step={1} onChange={(value) => patch({ offsetX: value }, 'offset-x')} />
          <NumberField label="偏移 Y（px）" value={interaction.offsetY} step={1} onChange={(value) => patch({ offsetY: value }, 'offset-y')} />
          <NumberField label="旋转（度）" value={interaction.rotation} step={1} onChange={(value) => patch({ rotation: value }, 'rotation')} />
          <NumberField label="缩放倍率（0.05..10）" value={interaction.scaleMultiplier} min={0.05} max={10} step={0.05} onChange={(value) => patch({ scaleMultiplier: value }, 'scale')} />
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted">
            {characterName(interaction.characterInstanceId)} → {objectName(interaction.objectInstanceId)}
          </span>
          <Button variant="danger" className="h-7 px-2 text-[11px]" onClick={() => deleteInteraction(interaction.interactionId)}>
            删除交互
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-page text-ink">
      {/* 顶部工具栏 */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => navigate('/')}>
          ← 项目首页
        </Button>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-ink" title={project.name}>
            {project.name}
          </div>
        </div>
        <span className="shrink-0 text-[11px] text-muted">
          {project.width}×{project.height} · {fpsValue} fps · {PROJECT_LANGUAGE_LABELS[project.language]}
        </span>
        <span className="mx-1 h-5 w-px shrink-0 bg-line" />
        <StatusBadge status={save.status} />
        {save.lastSavedAt && <span className="shrink-0 text-[11px] text-muted">上次保存 {formatDateTime(save.lastSavedAt)}</span>}
        <Button variant="secondary" className="h-8 px-2 text-xs" disabled={!canUndo} title="撤销 (Ctrl+Z)" onClick={undo}>
          撤销
        </Button>
        <Button variant="secondary" className="h-8 px-2 text-xs" disabled={!canRedo} title="重做 (Ctrl+Shift+Z)" onClick={redo}>
          重做
        </Button>
        <Button
          variant="secondary"
          className="h-8 px-2 text-xs"
          title="立即保存 (Ctrl+S)"
          loading={save.status === 'saving'}
          onClick={() => void saveNow()}
        >
          保存
        </Button>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Link
            to={`/projects/${projectId}/script`}
            className="inline-flex h-8 items-center rounded border border-line bg-subtle px-2.5 text-xs text-ink hover:border-accent"
          >
            剧本与匹配
          </Link>
          <Button
            variant="secondary"
            className="h-8 px-3 text-xs"
            loading={dialogLaunching === 'tts'}
            disabled={dialogLaunching !== null}
            onClick={() => void handleOpenTts()}
          >
            配音
          </Button>
          <Button
            variant="primary"
            className="h-8 px-3 text-xs"
            loading={dialogLaunching === 'export'}
            disabled={dialogLaunching !== null}
            onClick={() => void handleOpenExport()}
          >
            导出视频
          </Button>
        </div>
      </header>

      {localDraft && (
        <DraftRestoreBanner
          savedAt={localDraft.savedAt}
          onRestore={handleRestoreDraft}
          onDiscard={handleDiscardDraft}
          label="检测到本地有尚未保存到服务器的舞台草稿"
        />
      )}
      {save.status === 'error' && save.error && (
        <div className="flex items-center gap-2 border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-xs text-danger">
          <span className="min-w-0 flex-1 break-words">舞台自动保存失败：{save.error}</span>
          <Button variant="secondary" className="h-7 shrink-0 px-2 text-[11px]" onClick={save.retry}>
            重试保存
          </Button>
        </div>
      )}
      {actionError && (
        <div className="shrink-0 px-3 pt-2">
          <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
        </div>
      )}
      {notice && (
        <div className="shrink-0 px-3 pt-2">
          <NoticeBanner tone={notice.tone}>
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">{notice.text}</span>
              <button type="button" className="shrink-0 opacity-70 hover:opacity-100" onClick={() => setNotice(null)} aria-label="关闭提示">
                ×
              </button>
            </div>
          </NoticeBanner>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左侧：项目素材（来自已关联素材组） */}
        <aside className="flex w-[252px] shrink-0 flex-col overflow-y-auto border-r border-line bg-panel">
          <div className="border-b border-line px-3 py-2.5">
            <h2 className="text-sm font-medium text-ink">项目素材</h2>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              来自项目已关联的素材组；停用或未发布的素材不参与解析。素材库改动请到「素材组管理」。
            </p>
          </div>
          <div className="flex-1 space-y-4 p-3">
            {(['character', 'scene', 'prop'] as const).map((kind) => {
              const items = materials.filter((item) => item.kind === kind);
              return (
                <div key={kind}>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="section-title">{ASSET_KIND_LABELS[kind]}</span>
                    <span className="text-[10px] text-muted">{items.length}</span>
                  </div>
                  {items.length === 0 && (
                    <p className="text-[11px] leading-4 text-muted">
                      暂无{ASSET_KIND_LABELS[kind]}素材，请在「素材组管理」中关联素材组。
                    </p>
                  )}
                  <ul className="space-y-1.5">
                    {items.map((item) => {
                      const statusOk = item.status === 'ok';
                      const usable = statusOk && item.enabled;
                      return (
                        <li key={item.assetId} className="rounded border border-line bg-subtle px-2 py-1.5">
                          <div className="truncate text-xs text-ink" title={`${item.name}（${item.assetId}）`}>
                            {item.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px]">
                            <span
                              className={
                                statusOk ? 'text-success' : item.status === 'missing' ? 'text-danger' : 'text-warning'
                              }
                            >
                              {MATERIAL_STATUS_LABELS[item.status]}
                            </span>
                            {!item.enabled && <span className="text-muted">· 已停用</span>}
                            <span className="text-muted">· {item.assetId}</span>
                          </div>
                          {item.note && <p className="mt-1 text-[10px] leading-4 text-warning">{item.note}</p>}
                          <div className="mt-1.5 flex items-center gap-1.5">
                            {kind === 'character' && (
                              <button
                                type="button"
                                disabled={!usable || !activeScene}
                                title={!activeScene ? '请先创建场景' : '把该人物加入当前场景'}
                                onClick={() => handleAddCharacter(item)}
                                className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                加入场景
                              </button>
                            )}
                            {kind === 'prop' && (
                              <button
                                type="button"
                                disabled={!usable || !activeScene}
                                title={!activeScene ? '请先创建场景' : '把该道具作为对象实例加入当前场景'}
                                onClick={() => handleAddProp(item)}
                                className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                加入场景
                              </button>
                            )}
                            {kind === 'scene' && (
                              <button
                                type="button"
                                disabled={!usable || !activeScene || activeScene.backgroundAssetId === item.assetId}
                                title={!activeScene ? '请先创建场景' : '设为当前场景背景'}
                                onClick={() => setSceneBackground(item.assetId)}
                                className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {activeScene?.backgroundAssetId === item.assetId ? '当前背景' : '设为背景'}
                              </button>
                            )}
                            <label className="ml-auto flex cursor-pointer items-center gap-1 text-[11px] text-muted">
                              <input
                                type="checkbox"
                                className="h-3 w-3 accent-[color:var(--color-accent)]"
                                checked={item.enabled}
                                disabled={materialBusyId === item.assetId}
                                onChange={(event) => void handleToggleMaterial(item, event.target.checked)}
                              />
                              启用
                            </label>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
          {issues.length > 0 && (
            <div className="border-t border-line p-3">
              <p className="section-title pb-2">待处理事项（{issues.length}）</p>
              <ul className="space-y-1">
                {issues.slice(0, 12).map((issue, index) => (
                  <li
                    key={`${issue.code}-${index}`}
                    className={issue.severity === 'error' ? 'text-[11px] leading-4 text-danger' : 'text-[11px] leading-4 text-warning'}
                  >
                    · {issue.message}
                  </li>
                ))}
                {issues.length > 12 && <li className="text-[11px] text-muted">…还有 {issues.length - 12} 条</li>}
              </ul>
            </div>
          )}
        </aside>

        {/* 中间：舞台工具栏 + 舞台画布 + 时间轴 */}
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 text-[11px] text-muted">
            <button
              type="button"
              className="h-6 rounded border border-line bg-subtle px-2 text-[11px] text-ink hover:border-accent"
              onClick={handleFit}
            >
              适应窗口
            </button>
            <button
              type="button"
              className={`h-6 rounded border px-2 text-[11px] ${
                showSafeArea ? 'border-success/60 bg-success/10 text-success' : 'border-line bg-subtle text-ink hover:border-accent'
              }`}
              onClick={() => setShowSafeArea((prev) => !prev)}
            >
              {showSafeArea ? '隐藏安全区' : '显示安全区'}
            </button>
            <span>缩放 {(effectiveViewport.scale * 100).toFixed(0)}%</span>
            <span className="mx-1 h-4 w-px bg-line" />
            <span className="truncate text-ink">{activeScene ? activeScene.name : '暂无场景'}</span>
            {activeScene && (
              <span>
                {durationFrames} 帧（{formatFramesAsSeconds(durationFrames, fpsValue)}）
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                className="h-6 rounded border border-line bg-subtle px-1.5 text-[11px] text-ink hover:border-accent disabled:opacity-40"
                disabled={!activeScene}
                title="回到第一帧"
                onClick={() => handleFrameChange(0)}
              >
                ⏮
              </button>
              <button
                type="button"
                className="h-6 rounded border border-line bg-subtle px-1.5 text-[11px] text-ink hover:border-accent disabled:opacity-40"
                disabled={!activeScene}
                title="上一帧"
                onClick={() => handleFrameChange(clampedFrame - 1)}
              >
                ◀
              </button>
              <button
                type="button"
                className="h-6 rounded border border-accent/60 bg-accent/15 px-2 text-[11px] text-ink hover:bg-accent/25 disabled:opacity-40"
                disabled={!activeScene || durationFrames <= 0}
                onClick={handleTogglePlay}
              >
                {playing ? '暂停' : '播放'}
              </button>
              <button
                type="button"
                className="h-6 rounded border border-line bg-subtle px-1.5 text-[11px] text-ink hover:border-accent disabled:opacity-40"
                disabled={!activeScene}
                title="下一帧"
                onClick={() => handleFrameChange(clampedFrame + 1)}
              >
                ▶
              </button>
              <span className="ml-1 w-[112px] text-right tabular-nums text-ink">
                {formatTimecode(clampedFrame, fpsValue)} / {formatTimecode(durationFrames, fpsValue)}
              </span>
            </div>
          </div>

          <div className="relative min-h-0 flex-1 overflow-hidden bg-page">
            <StageCanvas
              frameState={frameState}
              logicalWidth={logicalSize.width}
              logicalHeight={logicalSize.height}
              viewport={effectiveViewport}
              selectedOwners={selectedOwners}
              showSafeArea={showSafeArea}
              resolver={resolver}
              onResize={handleCanvasResize}
              onViewportChange={setViewport}
              onSelectOwner={handleSelectOwner}
              onDragOwner={handleDragOwner}
            />

            {/* 字幕预览（与导出一致的断行与行高规则） */}
            {subtitle && subtitleStyle && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden">
                <div
                  className="absolute flex flex-col items-center"
                  style={{ left: subtitleStyle.left, width: subtitleStyle.width, bottom: subtitleStyle.bottom }}
                >
                  {subtitle.lines.map((line, index) => (
                    <div
                      key={index}
                      className="whitespace-pre rounded-sm bg-black/60 px-2 font-medium text-white"
                      style={{ fontSize: subtitleStyle.fontSize, lineHeight: `${subtitleStyle.lineHeight}px` }}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {frameIssues.length > 0 && (
              <div className="pointer-events-none absolute left-2 top-2 z-10 max-w-[60%] space-y-1">
                {frameIssues.slice(0, 4).map((issue, index) => (
                  <div
                    key={`${issue.code}-${index}`}
                    className={`rounded border px-2 py-1 text-[11px] leading-4 ${
                      issue.severity === 'error'
                        ? 'border-danger/50 bg-danger/15 text-danger'
                        : 'border-warning/50 bg-warning/15 text-warning'
                    }`}
                  >
                    {issue.message}
                  </div>
                ))}
                {frameIssues.length > 4 && (
                  <div className="text-[11px] text-muted">…还有 {frameIssues.length - 4} 条问题</div>
                )}
              </div>
            )}

            {!activeScene && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-[380px] rounded border border-line bg-panel/95 px-4 py-3 text-center text-xs leading-5 text-muted">
                  还没有场景。在右侧「场景管理」中点击「＋ 新建场景」，然后从左侧「项目素材」把人物与道具加入场景，或在底部时间轴添加对白、字幕与音频。
                </div>
              </div>
            )}
          </div>

          <div className="h-[280px] shrink-0">
            <TimelinePanel
              scene={activeScene}
              frame={clampedFrame}
              fps={fpsValue}
              pxPerFrame={pxPerFrame}
              playing={playing}
              selection={selection}
              onFrameChange={handleFrameChange}
              onPxPerFrameChange={setPxPerFrame}
              onSelect={setSelection}
              onMoveClip={handleMoveClip}
              onResizeClip={handleResizeClip}
              onAddClip={handleRequestAddClip}
            />
          </div>
        </section>

        {/* 右侧：场景管理 / 选中项属性 / 交互 */}
        <aside className="flex w-[324px] shrink-0 flex-col overflow-y-auto border-l border-line bg-panel">
          <InspectorSection
            title="场景管理"
            description="场景按列表顺序拼接导出；转场属于目标场景，作用于与上一场景的衔接。"
            right={
              <Button
                variant="secondary"
                className="h-7 px-2 text-[11px]"
                disabled={stage.scenes.length >= MAX_SCENES_PER_STAGE}
                onClick={handleAddScene}
              >
                ＋ 新建场景
              </Button>
            }
          >
            {stage.scenes.length === 0 ? (
              <p className="text-xs leading-5 text-muted">还没有场景，点击右上角「＋ 新建场景」开始。</p>
            ) : (
              <ul className="space-y-1">
                {stage.scenes.map((scene, index) => {
                  const active = scene.sceneId === activeSceneId;
                  const frames = sceneDurationFrames(scene, DEFAULT_SCENE_TAIL_FRAMES);
                  return (
                    <li
                      key={scene.sceneId}
                      className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                        active ? 'border-accent bg-subtle text-ink' : 'border-line text-muted'
                      }`}
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left hover:text-ink"
                        title={`${scene.name}（${scene.sceneId}）`}
                        onClick={() => handleSelectScene(scene.sceneId)}
                      >
                        {index + 1}. {scene.name}
                        {active ? '（当前）' : ''}
                      </button>
                      <span className="shrink-0 text-[10px] text-muted">{frames}帧</span>
                      <button
                        type="button"
                        className="h-5 w-5 shrink-0 rounded border border-line text-[10px] text-muted hover:border-accent hover:text-ink disabled:opacity-30"
                        disabled={index === 0}
                        title="上移"
                        onClick={() => handleMoveScene(scene.sceneId, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="h-5 w-5 shrink-0 rounded border border-line text-[10px] text-muted hover:border-accent hover:text-ink disabled:opacity-30"
                        disabled={index === stage.scenes.length - 1}
                        title="下移"
                        onClick={() => handleMoveScene(scene.sceneId, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="h-5 w-5 shrink-0 rounded border border-line text-[10px] text-muted hover:border-danger hover:text-danger"
                        title="删除场景"
                        onClick={() => setConfirmDeleteSceneId(scene.sceneId)}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </InspectorSection>

          {activeScene && (
            <InspectorSection title="当前场景设置" description={`场景 ID：${activeScene.sceneId}`}>
              <div className="space-y-3">
                <div>
                  <span className="field-label">场景名称</span>
                  <DraftInput
                    value={activeScene.name}
                    maxLength={80}
                    onCommit={(next) =>
                      updateScene(
                        activeScene.sceneId,
                        (scene) => (scene.name === next ? scene : { ...scene, name: next }),
                        { key: `scene-name:${activeScene.sceneId}` },
                      )
                    }
                  />
                </div>
                <div>
                  <span className="field-label">背景（场景素材）</span>
                  <SelectField
                    value={activeScene.backgroundAssetId ?? ''}
                    onChange={(value) => setSceneBackground(value || null)}
                    options={backgroundOptions}
                  />
                </div>
                {sceneIndex > 0 && (
                  <div>
                    <span className="field-label">入场转场（与上一场景之间）</span>
                    <SelectField
                      value={transitionValue}
                      onChange={(value) => handleSceneTransitionChange(activeScene.sceneId, value)}
                      options={transitionOptions}
                    />
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted">
                    对象 {activeScene.objects.length} · 人物 {activeScene.characters.length} · Clip {activeScene.clips.length}
                  </span>
                  <Button
                    variant="danger"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => setConfirmDeleteSceneId(activeScene.sceneId)}
                  >
                    删除当前场景
                  </Button>
                </div>
              </div>
            </InspectorSection>
          )}

          <InspectorSection
            title="选中项属性"
            description={
              selectedObject || selectedCharacter || selectedClip || selectedInteraction
                ? undefined
                : '在画布中点击对象或人物，或在时间轴上点击 Clip、在下方交互列表中选择。'
            }
          >
            {!activeScene && <p className="text-xs text-muted">请先创建场景。</p>}

            {activeScene && !selectedObject && !selectedCharacter && !selectedClip && !selectedInteraction && (
              <p className="text-xs leading-5 text-muted">当前没有选中项。</p>
            )}

            {selectedObject && (
              <div className="space-y-3">
                <div>
                  <span className="field-label">实例名称</span>
                  <DraftInput
                    value={selectedObject.name}
                    maxLength={80}
                    onCommit={(next) =>
                      updateObject(selectedObject.objectInstanceId, { name: next }, { key: `obj:${selectedObject.objectInstanceId}:name` })
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    label="锚点 X"
                    value={selectedObject.x}
                    step={1}
                    onChange={(value) =>
                      updateObject(selectedObject.objectInstanceId, { x: value }, { key: `obj:${selectedObject.objectInstanceId}:x` })
                    }
                  />
                  <NumberField
                    label="锚点 Y"
                    value={selectedObject.y}
                    step={1}
                    onChange={(value) =>
                      updateObject(selectedObject.objectInstanceId, { y: value }, { key: `obj:${selectedObject.objectInstanceId}:y` })
                    }
                  />
                  <NumberField
                    label="宽度"
                    value={selectedObject.width}
                    min={1}
                    max={10000}
                    step={1}
                    onChange={(value) =>
                      updateObject(
                        selectedObject.objectInstanceId,
                        { width: Math.max(1, Math.round(value)) },
                        { key: `obj:${selectedObject.objectInstanceId}:w` },
                      )
                    }
                  />
                  <NumberField
                    label="高度"
                    value={selectedObject.height}
                    min={1}
                    max={10000}
                    step={1}
                    onChange={(value) =>
                      updateObject(
                        selectedObject.objectInstanceId,
                        { height: Math.max(1, Math.round(value)) },
                        { key: `obj:${selectedObject.objectInstanceId}:h` },
                      )
                    }
                  />
                  <NumberField
                    label="旋转（度）"
                    value={selectedObject.rotation}
                    step={1}
                    onChange={(value) =>
                      updateObject(selectedObject.objectInstanceId, { rotation: value }, { key: `obj:${selectedObject.objectInstanceId}:r` })
                    }
                  />
                  <NumberField
                    label="深度（正=近，负=远）"
                    hint="基础深度；连续前后移动请用「变换」Clip 的深度关键帧"
                    value={selectedObject.depth}
                    min={-1200}
                    max={1200}
                    step={10}
                    onChange={(value) =>
                      updateObject(selectedObject.objectInstanceId, { depth: value }, { key: `obj:${selectedObject.objectInstanceId}:depth` })
                    }
                  />
                  <NumberField
                    label="Z 图层（整数）"
                    value={selectedObject.zIndex}
                    min={0}
                    max={10000}
                    step={1}
                    onChange={(value) =>
                      updateObject(
                        selectedObject.objectInstanceId,
                        { zIndex: Math.round(value) },
                        { key: `obj:${selectedObject.objectInstanceId}:z` },
                      )
                    }
                  />
                </div>
                <CheckboxField
                  label="水平翻转（左右转身）"
                  checked={selectedObject.flipX}
                  onChange={(flipX) =>
                    updateObject(selectedObject.objectInstanceId, { flipX }, { key: `obj:${selectedObject.objectInstanceId}:flipX` })
                  }
                />
                <CheckboxField
                  label="在画面中显示"
                  checked={selectedObject.visible}
                  onChange={(visible) =>
                    updateObject(selectedObject.objectInstanceId, { visible }, { key: `obj:${selectedObject.objectInstanceId}:visible` })
                  }
                />
                <div className="flex items-center justify-between">
                  <span className="min-w-0 truncate text-[11px] text-muted">素材：{selectedObject.assetId}</span>
                  <Button
                    variant="danger"
                    className="h-7 shrink-0 px-2 text-[11px]"
                    onClick={() => deleteObject(selectedObject.objectInstanceId)}
                  >
                    删除对象
                  </Button>
                </div>
              </div>
            )}

            {selectedCharacter && (
              <div className="space-y-3">
                <div>
                  <span className="field-label">实例名称</span>
                  <DraftInput
                    value={selectedCharacter.name}
                    maxLength={80}
                    onCommit={(next) =>
                      updateCharacter(
                        selectedCharacter.characterInstanceId,
                        { name: next },
                        { key: `char:${selectedCharacter.characterInstanceId}:name` },
                      )
                    }
                  />
                </div>
                <div>
                  <span className="field-label">默认动画模式</span>
                  <SelectField
                    value={selectedCharacter.defaultAnimationMode}
                    onChange={(value) =>
                      updateCharacter(
                        selectedCharacter.characterInstanceId,
                        { defaultAnimationMode: value as CharacterMode },
                        { key: `char:${selectedCharacter.characterInstanceId}:mode` },
                      )
                    }
                    options={CHARACTER_MODES.map((mode) => ({ value: mode, label: CHARACTER_MODE_LABELS[mode] }))}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="field-label">配音引擎</span>
                    <SelectField
                      value={selectedCharacter.providerId ?? ''}
                      onChange={(value) =>
                        updateCharacter(
                          selectedCharacter.characterInstanceId,
                          { providerId: value || undefined, voiceId: undefined, voiceByLanguage: undefined },
                          { key: `char:${selectedCharacter.characterInstanceId}:engine` },
                        )
                      }
                      options={characterEngineOptions}
                    />
                  </div>
                  <div>
                    <span className="field-label">音色</span>
                    <SelectField
                      value={characterTts.choice}
                      onChange={(value) => {
                        if (!value) {
                          updateCharacter(
                            selectedCharacter.characterInstanceId,
                            { voiceId: undefined, voiceByLanguage: undefined },
                            { key: `char:${selectedCharacter.characterInstanceId}:voice` },
                          );
                          return;
                        }
                        const option = characterTts.options.find((item) => item.value === value);
                        if (!option || !option.providerId) return;
                        updateCharacter(
                          selectedCharacter.characterInstanceId,
                          {
                            providerId: option.providerId,
                            voiceId: option.voiceId,
                            voiceByLanguage: undefined,
                          },
                          { key: `char:${selectedCharacter.characterInstanceId}:voice` },
                        );
                      }}
                      options={characterTts.options}
                    />
                  </div>
                </div>
                {(characterTts.provider || selectedCharacter.providerId || ttsProvidersError) && (
                  <div className="space-y-1">
                    {characterTts.provider && (
                      <p className="text-[11px] leading-4 text-muted">
                        {characterTts.provider.name} · 支持语言：
                        {characterTts.provider.languages.map((item) => PROJECT_LANGUAGE_LABELS[item]).join(' / ')} ·
                        默认语速 {characterTts.provider.defaultSpeed}
                      </p>
                    )}
                    {selectedCharacter.providerId && !characterTts.provider && ttsProviders.length > 0 && (
                      <p className="text-[11px] leading-4 text-warning">
                        已保存的配音引擎不在当前引擎列表中，请重新选择。
                      </p>
                    )}
                    {characterTts.provider?.available === false && (
                      <p className="text-[11px] leading-4 text-warning">
                        所选引擎当前不可用：{characterTts.provider.availabilityReason ?? '原因未知'}。
                      </p>
                    )}
                    {ttsProvidersError && (
                      <p className="text-[11px] leading-4 text-warning">加载配音引擎失败：{ttsProvidersError}</p>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    label="锚点 X"
                    value={selectedCharacter.x}
                    step={1}
                    onChange={(value) =>
                      updateCharacter(selectedCharacter.characterInstanceId, { x: value }, { key: `char:${selectedCharacter.characterInstanceId}:x` })
                    }
                  />
                  <NumberField
                    label="锚点 Y"
                    value={selectedCharacter.y}
                    step={1}
                    onChange={(value) =>
                      updateCharacter(selectedCharacter.characterInstanceId, { y: value }, { key: `char:${selectedCharacter.characterInstanceId}:y` })
                    }
                  />
                  <NumberField
                    label="缩放（0.05..50）"
                    value={selectedCharacter.scale}
                    min={0.05}
                    max={50}
                    step={0.05}
                    onChange={(value) =>
                      updateCharacter(selectedCharacter.characterInstanceId, { scale: value }, { key: `char:${selectedCharacter.characterInstanceId}:scale` })
                    }
                  />
                  <NumberField
                    label="旋转（度）"
                    value={selectedCharacter.rotation}
                    step={1}
                    onChange={(value) =>
                      updateCharacter(selectedCharacter.characterInstanceId, { rotation: value }, { key: `char:${selectedCharacter.characterInstanceId}:r` })
                    }
                  />
                  <NumberField
                    label="深度（正=近，负=远）"
                    hint="基础深度；连续前后移动请用「变换」Clip 的深度关键帧"
                    value={selectedCharacter.depth}
                    min={-1200}
                    max={1200}
                    step={10}
                    onChange={(value) =>
                      updateCharacter(selectedCharacter.characterInstanceId, { depth: value }, { key: `char:${selectedCharacter.characterInstanceId}:depth` })
                    }
                  />
                  <NumberField
                    label="Z 图层（整数）"
                    value={selectedCharacter.zIndex}
                    min={0}
                    max={10000}
                    step={1}
                    onChange={(value) =>
                      updateCharacter(
                        selectedCharacter.characterInstanceId,
                        { zIndex: Math.round(value) },
                        { key: `char:${selectedCharacter.characterInstanceId}:z` },
                      )
                    }
                  />
                  <OptionalNumberField
                    label="语速（留空=1）"
                    value={selectedCharacter.speed}
                    min={0.5}
                    max={2}
                    step={0.05}
                    onChange={(value) =>
                      updateCharacter(
                        selectedCharacter.characterInstanceId,
                        { speed: value },
                        { key: `char:${selectedCharacter.characterInstanceId}:speed` },
                      )
                    }
                  />
                </div>
                <CheckboxField
                  label="水平翻转（左右转身）"
                  checked={selectedCharacter.flipX}
                  onChange={(flipX) =>
                    updateCharacter(
                      selectedCharacter.characterInstanceId,
                      { flipX },
                      { key: `char:${selectedCharacter.characterInstanceId}:flipX` },
                    )
                  }
                />
                <CheckboxField
                  label="在画面中显示"
                  checked={selectedCharacter.visible}
                  onChange={(visible) =>
                    updateCharacter(
                      selectedCharacter.characterInstanceId,
                      { visible },
                      { key: `char:${selectedCharacter.characterInstanceId}:visible` },
                    )
                  }
                />
                <div className="flex items-center justify-between">
                  <span className="min-w-0 truncate text-[11px] text-muted">素材：{selectedCharacter.characterId}</span>
                  <Button
                    variant="danger"
                    className="h-7 shrink-0 px-2 text-[11px]"
                    onClick={() => setConfirmDeleteCharacterId(selectedCharacter.characterInstanceId)}
                  >
                    删除人物
                  </Button>
                </div>
              </div>
            )}

            {selectedClip && renderClipInspector(selectedClip)}
            {selectedInteraction && renderInteractionInspector(selectedInteraction)}
          </InspectorSection>

          {activeScene && (
            <InspectorSection
              title={`交互（${activeScene.interactions.length}）`}
              description="交互实例绑定人物与对象，供时间轴添加「交互」Clip 时引用。"
              right={
                <Button
                  variant="secondary"
                  className="h-7 px-2 text-[11px]"
                  disabled={
                    activeScene.characters.length === 0 ||
                    activeScene.objects.length === 0 ||
                    activeScene.interactions.length >= MAX_INTERACTIONS_PER_SCENE
                  }
                  onClick={handleAddInteraction}
                >
                  ＋ 新建交互
                </Button>
              }
            >
              {activeScene.interactions.length === 0 ? (
                <p className="text-xs leading-5 text-muted">
                  {activeScene.characters.length === 0 || activeScene.objects.length === 0
                    ? '场景中至少需要 1 个人物实例和 1 个对象实例才能创建交互（从左侧素材面板加入）。'
                    : '暂无交互，点击「＋ 新建交互」创建。'}
                </p>
              ) : (
                <ul className="space-y-1">
                  {activeScene.interactions.map((item) => {
                    const selected = selection?.kind === 'interaction' && selection.id === item.interactionId;
                    return (
                      <li key={item.interactionId}>
                        <button
                          type="button"
                          onClick={() => setSelection({ kind: 'interaction', id: item.interactionId })}
                          className={`w-full rounded border px-2 py-1 text-left text-[11px] ${
                            selected ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:border-accent'
                          }`}
                        >
                          <div className="truncate text-ink">
                            {item.interactionId} · {CHARACTER_MODE_LABELS[item.mode]}
                          </div>
                          <div className="truncate text-[10px] text-muted">
                            {characterName(item.characterInstanceId)} → {objectName(item.objectInstanceId)} · 保持姿态{' '}
                            {item.holdPoseId}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </InspectorSection>
          )}
        </aside>
      </div>

      {/* 弹窗 */}
      {activeScene && clipDialog && (
        <ClipEditorModal
          open
          scene={activeScene}
          presetType={clipDialog.presetType}
          presetCharacterInstanceId={clipDialog.presetCharacterInstanceId}
          presetStartFrame={clipDialog.presetStartFrame}
          presetTransformTarget={clipDialog.presetTransformTarget}
          characters={resolved?.characters ?? {}}
          audioAssets={readyAudioAssets}
          onClose={() => setClipDialog(null)}
          onSubmit={handleClipSubmit}
        />
      )}
      <TtsDialog
        open={ttsOpen}
        projectId={projectId}
        project={project}
        onClose={() => setTtsOpen(false)}
        onGenerated={handleTtsGenerated}
      />
      <ExportDialog open={exportOpen} projectId={projectId} project={project} onClose={() => setExportOpen(false)} />

      <ConfirmDialog
        open={confirmDeleteSceneId !== null}
        title="删除场景"
        danger
        confirmLabel="删除场景"
        message={
          sceneBeingDeleted
            ? `确定删除场景「${sceneBeingDeleted.name}」吗？其内的 ${sceneBeingDeleted.objects.length} 个对象、${sceneBeingDeleted.characters.length} 个人物实例、${sceneBeingDeleted.clips.length} 个 Clip 与 ${sceneBeingDeleted.interactions.length} 个交互会一并移除（删除后可用 Ctrl+Z 撤销）。`
            : ''
        }
        onConfirm={handleConfirmDeleteScene}
        onClose={() => setConfirmDeleteSceneId(null)}
      />
      <ConfirmDialog
        open={confirmDeleteCharacterId !== null}
        title="删除人物实例"
        danger
        confirmLabel="删除人物"
        message={
          characterBeingDeleted
            ? `确定删除人物实例「${characterBeingDeleted.name}」吗？其关联的 ${characterDeleteCounts.clips} 个 Clip 与 ${characterDeleteCounts.interactions} 个交互会一并移除（删除后可用 Ctrl+Z 撤销）。`
            : ''
        }
        onConfirm={() => {
          if (confirmDeleteCharacterId) deleteCharacter(confirmDeleteCharacterId);
          setConfirmDeleteCharacterId(null);
        }}
        onClose={() => setConfirmDeleteCharacterId(null)}
      />

      <UnsavedChangesDialog
        open={guard.blocked}
        saving={guard.saving}
        error={guard.saveError}
        status={save.status}
        title="离开动画工作台？"
        message="当前场景、人物、位置、姿态或时间轴修改尚未保存到服务器。选择「保存并继续」会先写入服务器再离开；选择「不保存继续」将离开工作台并放弃本次未保存的修改。"
        onStay={guard.stay}
        onDiscard={guard.discard}
        onSave={() => void guard.saveAndLeave()}
      />
    </div>
  );
}
