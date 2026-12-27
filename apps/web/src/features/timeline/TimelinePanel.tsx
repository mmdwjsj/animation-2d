import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { DEFAULT_SCENE_TAIL_FRAMES, formatTimecode, sceneDurationFrames } from '@animation/animation-core';
import {
  CLIP_TYPE_LABELS,
  TIMELINE_VIEW,
  TRANSFORM_PROPERTY_LABELS,
  type ClipType,
  type StageClip,
  type StageScene,
} from '@animation/shared';
import type { StageSelection } from '../../lib/types';
import type { TransformTargetRef } from './transformPresets';

const LABEL_W = TIMELINE_VIEW.trackLabelWidth;
const ROW_H = 32;
const RULER_H = 24;
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];

const CLIP_STYLES: Record<ClipType, { background: string; border: string; color: string }> = {
  pose: { background: '#2c3e63', border: '#4f6ea8', color: '#cfe0ff' },
  sequence: { background: '#264848', border: '#4e8a8a', color: '#d2f3f3' },
  rig_motion: { background: '#3b3057', border: '#6b56a0', color: '#e5dcff' },
  transform: { background: '#4a2e42', border: '#b05e8d', color: '#ffe1f0' },
  interaction: { background: '#4a3a26', border: '#a07a3f', color: '#ffe9c7' },
  dialogue: { background: '#254069', border: '#5b8def', color: '#e3eeff' },
  subtitle: { background: '#3d3550', border: '#8b74c9', color: '#ece4ff' },
  audio: { background: '#264a36', border: '#3f9a6b', color: '#d6f5e3' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pickRulerStep(pxPerFrame: number): number {
  for (const step of RULER_STEPS) {
    if (step * pxPerFrame >= 44) return step;
  }
  return RULER_STEPS[RULER_STEPS.length - 1] as number;
}

function clipSummary(
  clip: StageClip,
  characterNames: ReadonlyMap<string, string>,
  objectNames: ReadonlyMap<string, string>,
): string {
  switch (clip.type) {
    case 'pose':
      return `${CLIP_TYPE_LABELS.pose} · ${clip.poseId}`;
    case 'sequence':
      return `${CLIP_TYPE_LABELS.sequence} · ${clip.sequenceId} ×${clip.speed ?? 1}`;
    case 'rig_motion':
      return `${CLIP_TYPE_LABELS.rig_motion} · ${clip.motionId}${clip.loop ? '（循环）' : ''}`;
    case 'transform': {
      const targetKind = clip.targetKind ?? 'character';
      const targetName =
        targetKind === 'character'
          ? characterNames.get(clip.targetId) ?? clip.targetId
          : objectNames.get(clip.targetId) ?? clip.targetId;
      const properties = [...new Set(clip.keyframes.map((item) => TRANSFORM_PROPERTY_LABELS[item.property]))];
      return `${CLIP_TYPE_LABELS.transform} · ${targetName}${properties.length > 0 ? ` · ${properties.join('/')}` : ''}`;
    }
    case 'interaction':
      return `${CLIP_TYPE_LABELS.interaction} · ${clip.interactionId}`;
    case 'dialogue': {
      const speaker =
        clip.speakerName || (clip.characterInstanceId ? characterNames.get(clip.characterInstanceId) : '') || '旁白';
      return `${CLIP_TYPE_LABELS.dialogue} · ${speaker}：${clip.text}`;
    }
    case 'subtitle':
      return `${CLIP_TYPE_LABELS.subtitle} · ${clip.text}`;
    case 'audio':
      return `${CLIP_TYPE_LABELS.audio} · ${clip.name || clip.audioAssetId}`;
  }
}

interface Track {
  key: string;
  label: string;
  presetType: ClipType;
  presetCharacterInstanceId: string;
  presetTransformTarget?: TransformTargetRef;
  clips: StageClip[];
}

interface ClipDrag {
  pointerId: number;
  clipId: string;
  mode: 'move' | 'resize';
  startX: number;
  origStart: number;
  origDuration: number;
  lastValue: number;
}

export interface TimelinePanelProps {
  scene: StageScene | null;
  frame: number;
  fps: number;
  pxPerFrame: number;
  playing: boolean;
  selection: StageSelection | null;
  onFrameChange: (frame: number) => void;
  onPxPerFrameChange: (value: number) => void;
  onSelect: (selection: StageSelection | null) => void;
  onMoveClip: (clipId: string, startFrame: number, phase: 'move' | 'end') => void;
  onResizeClip: (clipId: string, durationFrames: number, phase: 'move' | 'end') => void;
  onAddClip: (
    presetType: ClipType,
    presetCharacterInstanceId: string,
    presetStartFrame: number,
    presetTransformTarget?: TransformTargetRef,
  ) => void;
}

/** 底部时间轴：按人物 / 全局轨道展示 Clip，支持刻度拖动定位、Clip 拖动改起点、右缘拖动改时长。 */
export default function TimelinePanel({
  scene,
  frame,
  fps,
  pxPerFrame,
  playing,
  selection,
  onFrameChange,
  onPxPerFrameChange,
  onSelect,
  onMoveClip,
  onResizeClip,
  onAddClip,
}: TimelinePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const scrubPointerRef = useRef<number | null>(null);
  const clipDragRef = useRef<ClipDrag | null>(null);
  const pxPerFrameRef = useRef(pxPerFrame);
  pxPerFrameRef.current = pxPerFrame;
  const durationRef = useRef(60);
  const durationFrames = scene ? sceneDurationFrames(scene, DEFAULT_SCENE_TAIL_FRAMES) : 60;
  durationRef.current = durationFrames;
  const totalFrames = durationFrames + 12;
  const contentWidth = Math.max(totalFrames * pxPerFrame, 240);
  const step = pickRulerStep(pxPerFrame);

  const tracks = useMemo<Track[]>(() => {
    if (!scene) return [];
    const list: Track[] = [];
    for (const character of scene.characters) {
      list.push({
        key: `char:${character.characterInstanceId}`,
        label: character.name,
        presetType: 'dialogue',
        presetCharacterInstanceId: character.characterInstanceId,
        clips: scene.clips
          .filter((clip) => {
            if (clip.type === 'subtitle' || clip.type === 'audio') return false;
            if ('characterInstanceId' in clip && clip.characterInstanceId === character.characterInstanceId) return true;
            return (
              clip.type === 'transform' &&
              (clip.targetKind ?? 'character') === 'character' &&
              clip.targetId === character.characterInstanceId
            );
          })
          .sort((a, b) => a.startFrame - b.startFrame),
      });
    }
    for (const object of scene.objects) {
      list.push({
        key: `obj:${object.objectInstanceId}`,
        label: `道具：${object.name}`,
        presetType: 'transform',
        presetCharacterInstanceId: '',
        presetTransformTarget: { kind: 'object', id: object.objectInstanceId },
        clips: scene.clips
          .filter(
            (clip) =>
              clip.type === 'transform' &&
              clip.targetKind === 'object' &&
              clip.targetId === object.objectInstanceId,
          )
          .sort((a, b) => a.startFrame - b.startFrame),
      });
    }
    list.push({
      key: 'global:dialogue',
      label: '旁白对白',
      presetType: 'dialogue',
      presetCharacterInstanceId: '',
      clips: scene.clips
        .filter((clip) => clip.type === 'dialogue' && clip.characterInstanceId === null)
        .sort((a, b) => a.startFrame - b.startFrame),
    });
    list.push({
      key: 'global:subtitle',
      label: '字幕',
      presetType: 'subtitle',
      presetCharacterInstanceId: '',
      clips: scene.clips.filter((clip) => clip.type === 'subtitle').sort((a, b) => a.startFrame - b.startFrame),
    });
    list.push({
      key: 'global:audio',
      label: '音频',
      presetType: 'audio',
      presetCharacterInstanceId: '',
      clips: scene.clips.filter((clip) => clip.type === 'audio').sort((a, b) => a.startFrame - b.startFrame),
    });
    return list;
  }, [scene]);

  const characterNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const character of scene?.characters ?? []) map.set(character.characterInstanceId, character.name);
    return map;
  }, [scene]);

  const objectNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const object of scene?.objects ?? []) map.set(object.objectInstanceId, object.name);
    return map;
  }, [scene]);

  // 播放时自动横向滚动，保持播放头可见
  useEffect(() => {
    if (!playing) return;
    const scroll = scrollRef.current;
    if (!scroll) return;
    const x = LABEL_W + frame * pxPerFrame;
    const visibleLeft = scroll.scrollLeft + LABEL_W;
    const visibleRight = scroll.scrollLeft + scroll.clientWidth;
    if (x > visibleRight - 48) {
      scroll.scrollLeft = Math.max(0, x - scroll.clientWidth + 80);
    } else if (x < visibleLeft) {
      scroll.scrollLeft = Math.max(0, x - LABEL_W - 24);
    }
  }, [frame, playing, pxPerFrame]);

  const frameFromClientX = (clientX: number): number => {
    const ruler = rulerRef.current;
    if (!ruler) return 0;
    const rect = ruler.getBoundingClientRect();
    const raw = Math.round((clientX - rect.left) / Math.max(0.0001, pxPerFrameRef.current));
    return clamp(raw, 0, durationRef.current);
  };

  const handleScrubDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubPointerRef.current = event.pointerId;
    onFrameChange(frameFromClientX(event.clientX));
  };
  const handleScrubMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubPointerRef.current !== event.pointerId) return;
    onFrameChange(frameFromClientX(event.clientX));
  };
  const handleScrubEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubPointerRef.current !== event.pointerId) return;
    scrubPointerRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const startClipDrag = (event: ReactPointerEvent<HTMLElement>, clip: StageClip, mode: 'move' | 'resize') => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    onSelect({ kind: 'clip', id: clip.clipId });
    event.currentTarget.setPointerCapture(event.pointerId);
    clipDragRef.current = {
      pointerId: event.pointerId,
      clipId: clip.clipId,
      mode,
      startX: event.clientX,
      origStart: clip.startFrame,
      origDuration: clip.durationFrames,
      lastValue: mode === 'move' ? clip.startFrame : clip.durationFrames,
    };
  };

  const handleClipMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = clipDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = Math.round((event.clientX - drag.startX) / Math.max(0.0001, pxPerFrameRef.current));
    if (drag.mode === 'move') {
      const next = Math.max(0, drag.origStart + delta);
      if (next !== drag.lastValue) {
        drag.lastValue = next;
        onMoveClip(drag.clipId, next, 'move');
      } else {
        drag.lastValue = next;
      }
    } else {
      const next = Math.max(1, drag.origDuration + delta);
      if (next !== drag.lastValue) {
        drag.lastValue = next;
        onResizeClip(drag.clipId, next, 'move');
      } else {
        drag.lastValue = next;
      }
    }
  };

  const handleClipEnd = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = clipDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    clipDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (drag.mode === 'move') onMoveClip(drag.clipId, drag.lastValue, 'end');
    else onResizeClip(drag.clipId, drag.lastValue, 'end');
  };

  const fitToScene = () => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const available = Math.max(80, scroll.clientWidth - LABEL_W - 24);
    onPxPerFrameChange(clamp(available / Math.max(1, durationFrames), TIMELINE_VIEW.minPxPerFrame, TIMELINE_VIEW.maxPxPerFrame));
  };

  const ticks: number[] = [];
  if (scene) {
    for (let tick = 0; tick <= totalFrames; tick += step) ticks.push(tick);
  }

  return (
    <div className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="text-[11px] font-medium text-ink">时间轴</span>
        <span className="text-[11px] text-muted">
          {scene
            ? `${scene.name} · 时长 ${durationFrames} 帧（${(durationFrames / fps).toFixed(1)}s）· 共 ${scene.clips.length} 个 Clip`
            : '暂无场景'}
        </span>
        <span className="text-[11px] text-muted">当前帧 {formatTimecode(frame, fps)}</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className="h-6 w-6 rounded border border-line bg-subtle text-xs text-ink hover:border-accent disabled:opacity-40"
            disabled={pxPerFrame <= TIMELINE_VIEW.minPxPerFrame}
            onClick={() =>
              onPxPerFrameChange(clamp(pxPerFrame / TIMELINE_VIEW.zoomStep, TIMELINE_VIEW.minPxPerFrame, TIMELINE_VIEW.maxPxPerFrame))
            }
            aria-label="缩小时间轴"
          >
            −
          </button>
          <span className="w-[72px] text-center text-[11px] text-muted">{pxPerFrame.toFixed(2)} px/帧</span>
          <button
            type="button"
            className="h-6 w-6 rounded border border-line bg-subtle text-xs text-ink hover:border-accent disabled:opacity-40"
            disabled={pxPerFrame >= TIMELINE_VIEW.maxPxPerFrame}
            onClick={() =>
              onPxPerFrameChange(clamp(pxPerFrame * TIMELINE_VIEW.zoomStep, TIMELINE_VIEW.minPxPerFrame, TIMELINE_VIEW.maxPxPerFrame))
            }
            aria-label="放大时间轴"
          >
            ＋
          </button>
          <button
            type="button"
            className="h-6 rounded border border-line bg-subtle px-2 text-[11px] text-ink hover:border-accent"
            onClick={fitToScene}
          >
            适应场景
          </button>
        </div>
      </div>

      {!scene ? (
        <div className="flex flex-1 items-center justify-center text-xs text-muted">
          还没有场景。在右侧「场景管理」中新建场景后即可在时间轴上编排 Clip。
        </div>
      ) : (
        <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto">
          <div className="relative" style={{ width: `${LABEL_W + contentWidth}px`, minWidth: '100%' }}>
            {/* 刻度尺 */}
            <div className="sticky top-0 z-20 flex border-b border-line bg-panel" style={{ height: RULER_H }}>
              <div
                className="sticky left-0 z-30 flex shrink-0 items-center border-r border-line bg-panel px-2 text-[10px] text-muted"
                style={{ width: LABEL_W }}
              >
                帧刻度
              </div>
              <div
                ref={rulerRef}
                className="relative cursor-pointer select-none"
                style={{ width: contentWidth, touchAction: 'none' }}
                title="点击或拖动定位当前帧"
                onPointerDown={handleScrubDown}
                onPointerMove={handleScrubMove}
                onPointerUp={handleScrubEnd}
                onPointerCancel={handleScrubEnd}
              >
                {ticks.map((tick) => (
                  <div
                    key={tick}
                    className="pointer-events-none absolute top-0 h-full border-l border-line"
                    style={{ left: tick * pxPerFrame }}
                  >
                    <span className="absolute left-1 top-0.5 text-[10px] leading-4 text-muted">{tick}</span>
                  </div>
                ))}
                <div
                  className="pointer-events-none absolute top-0 h-full w-[1.5px] -translate-x-1/2 bg-accent"
                  style={{ left: frame * pxPerFrame }}
                />
              </div>
            </div>

            {/* 轨道行 */}
            {tracks.map((track) => (
              <div key={track.key} className="flex border-b border-line/60" style={{ height: ROW_H }}>
                <div
                  className="sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-line bg-panel px-2"
                  style={{ width: LABEL_W }}
                  title={track.label}
                >
                  <span className="min-w-0 flex-1 truncate text-[11px] text-ink">{track.label}</span>
                  <button
                    type="button"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-line bg-subtle text-[11px] leading-none text-muted hover:border-accent hover:text-ink"
                    title={`在「${track.label}」轨道添加 Clip`}
                    onClick={() =>
                      onAddClip(
                        track.presetType,
                        track.presetCharacterInstanceId,
                        Math.min(frame, durationFrames),
                        track.presetTransformTarget,
                      )
                    }
                  >
                    ＋
                  </button>
                </div>
                <div className="relative" style={{ width: contentWidth }}>
                  {track.clips.map((clip) => {
                    const style = CLIP_STYLES[clip.type];
                    const selected = selection?.kind === 'clip' && selection.id === clip.clipId;
                    const left = clip.startFrame * pxPerFrame;
                    const width = Math.max(10, clip.durationFrames * pxPerFrame);
                    const summary = clipSummary(clip, characterNames, objectNames);
                    return (
                      <div
                        key={clip.clipId}
                        role="button"
                        tabIndex={0}
                        title={`${summary}\n起点 ${clip.startFrame} 帧 · 时长 ${clip.durationFrames} 帧 · ${clip.clipId}`}
                        className={`absolute top-[4px] flex h-[24px] cursor-grab items-center overflow-hidden rounded border text-[11px] ${
                          selected ? 'ring-2 ring-accent' : ''
                        }`}
                        style={{
                          left,
                          width,
                          height: ROW_H - 8,
                          background: style.background,
                          borderColor: style.border,
                          color: style.color,
                          touchAction: 'none',
                        }}
                        onPointerDown={(event) => startClipDrag(event, clip, 'move')}
                        onPointerMove={handleClipMove}
                        onPointerUp={handleClipEnd}
                        onPointerCancel={handleClipEnd}
                      >
                        <span className="pointer-events-none min-w-0 flex-1 truncate pl-1.5 pr-2">{summary}</span>
                        <span
                          className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize bg-white/15 hover:bg-white/40"
                          title="拖动调整时长"
                          onPointerDown={(event) => startClipDrag(event, clip, 'resize')}
                          onPointerMove={handleClipMove}
                          onPointerUp={handleClipEnd}
                          onPointerCancel={handleClipEnd}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {scene.characters.length === 0 && (
              <div className="px-3 py-1 text-[11px] text-muted" style={{ paddingLeft: LABEL_W + 8 }}>
                还没有人物实例：在左侧素材面板添加人物，或直接用上方全局轨道的 ＋ 添加旁白对白 / 字幕 / 音频。
              </div>
            )}

            {/* 播放头竖线（贯穿所有轨道） */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-[5] w-[1.5px] -translate-x-1/2 bg-accent"
              style={{ left: LABEL_W + frame * pxPerFrame }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
