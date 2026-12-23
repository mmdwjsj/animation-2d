import { useEffect, useMemo, useState } from 'react';
import { ratToNumber, sequenceFrameDurations, sequenceFrameRange } from '@animation/animation-core';
import type { ImageSequence } from '@animation/shared';
import Button from '../../components/Button';
import { SelectField } from '../../components/fields';

const PREVIEW_SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2, 4].map((value) => ({
  value: String(value),
  label: `${value}x`,
}));

interface SequencePreviewProps {
  sequence: ImageSequence;
  fileUrl: (file: string) => string;
  /** 设置了 endPoseId 时，once 播放结束后预览该姿态图。 */
  endPoseImage?: string | null;
  endPoseName?: string | null;
}

/**
 * 图片序列播放预览（PRD 4.2）：按裁剪范围、逐帧时长/fps、循环模式与预览速度倍率模拟播放。
 * 仅用于编辑器内检查节奏；运行时仍由 animation-core 的 selectSequenceFrame 按项目帧号求值。
 */
export default function SequencePreview({ sequence, fileUrl, endPoseImage, endPoseName }: SequencePreviewProps) {
  const range = useMemo(
    () => sequenceFrameRange(sequence),
    [sequence.frames.length, sequence.trimStartFrame, sequence.trimEndFrame],
  );
  const durations = useMemo(
    () => sequenceFrameDurations(sequence, 30).map((item) => ratToNumber(item) * 1000),
    [sequence.frames, sequence.fps, sequence.trimStartFrame, sequence.trimEndFrame],
  );
  const totalMs = useMemo(() => durations.reduce((sum, item) => sum + item, 0), [durations]);

  const [frameIndex, setFrameIndex] = useState(range.start);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);
  const [speed, setSpeed] = useState('1');

  useEffect(() => {
    setFrameIndex(range.start);
    setPlaying(false);
    setFinished(false);
  }, [sequence.sequenceId]);

  useEffect(() => {
    setFinished(false);
    setFrameIndex((prev) => (prev < range.start || prev > range.end ? range.start : prev));
  }, [range.start, range.end]);

  // 结构变化（帧数减少等）导致播放位置越界时回到起点
  useEffect(() => {
    if (playing && (frameIndex < range.start || frameIndex > range.end)) {
      setFrameIndex(range.start);
    }
  }, [playing, frameIndex, range.start, range.end]);

  useEffect(() => {
    if (!playing) return;
    const offset = frameIndex - range.start;
    const durationMs = durations[offset] ?? 1000 / 30;
    const delay = Math.max(16, durationMs / Math.max(0.01, Number(speed) || 1));
    const timer = setTimeout(() => {
      const next = frameIndex + 1;
      if (next > range.end) {
        if (sequence.loopMode === 'loop') {
          setFrameIndex(range.start);
        } else {
          setFinished(true);
          setPlaying(false);
        }
      } else {
        setFrameIndex(next);
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [playing, frameIndex, range.start, range.end, durations, speed, sequence.loopMode]);

  const safeIndex = Math.min(Math.max(frameIndex, range.start), Math.max(range.start, range.end));
  const currentFrame = sequence.frames[safeIndex];
  const offset = safeIndex - range.start;
  const elapsedMs = durations.slice(0, Math.max(0, offset)).reduce((sum, item) => sum + item, 0);
  const showEndPose = finished && sequence.loopMode === 'once' && Boolean(sequence.endPoseId) && Boolean(endPoseImage);

  const restart = (autoPlay: boolean): void => {
    setFrameIndex(range.start);
    setFinished(false);
    setPlaying(autoPlay);
  };

  const togglePlay = (): void => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (sequence.loopMode !== 'loop' && (finished || safeIndex >= range.end)) {
      setFrameIndex(range.start);
    }
    setFinished(false);
    setPlaying(true);
  };

  const safeWidth = sequence.width > 0 ? sequence.width : 1;
  const safeHeight = sequence.height > 0 ? sequence.height : 1;

  return (
    <div className="space-y-2">
      <div className="relative flex h-[260px] items-center justify-center overflow-hidden rounded border border-line bg-page">
        {showEndPose && endPoseImage ? (
          <img src={endPoseImage} alt="结束姿态" draggable={false} className="h-full w-full select-none object-contain" />
        ) : currentFrame ? (
          <>
            <img
              src={fileUrl(currentFrame.image)}
              alt={`预览第 ${safeIndex + 1} 帧`}
              draggable={false}
              className="h-full w-full select-none object-contain"
            />
            <span
              className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-accent/20"
              style={{
                left: `${Math.min(100, Math.max(0, (sequence.anchorX / safeWidth) * 100))}%`,
                top: `${Math.min(100, Math.max(0, (sequence.anchorY / safeHeight) * 100))}%`,
              }}
            />
          </>
        ) : (
          <span className="text-xs text-muted">序列没有可播放的帧</span>
        )}
        <span className="pointer-events-none absolute left-2 top-2 rounded border border-line bg-panel/90 px-1.5 py-0.5 text-[10px] text-ink">
          {showEndPose
            ? `播放结束 → 结束姿态「${endPoseName ?? sequence.endPoseId ?? ''}」`
            : `第 ${safeIndex + 1} 帧 · 裁剪内第 ${offset + 1}/${range.count} 帧`}
        </span>
        <span className="pointer-events-none absolute bottom-2 left-2 rounded border border-line bg-panel/90 px-1.5 py-0.5 text-[10px] text-muted">
          {(elapsedMs / 1000).toFixed(2)}s / {(totalMs / 1000).toFixed(2)}s
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Button variant="primary" className="h-8 px-3 text-xs" onClick={togglePlay} disabled={range.count === 0}>
          {playing ? '暂停' : '播放预览'}
        </Button>
        <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => restart(true)} disabled={range.count === 0}>
          从头播放
        </Button>
        <Button variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => restart(false)} disabled={range.count === 0}>
          停止
        </Button>
        <SelectField className="w-24" label="预览速度" value={speed} onChange={setSpeed} options={PREVIEW_SPEED_OPTIONS} />
        <p className="mb-1 text-[11px] text-muted">
          循环方式：{sequence.loopMode === 'loop' ? '循环播放' : '播放一次并保持末帧'} · 裁剪范围：第 {range.start + 1}–{range.end + 1} 帧（{range.count} 帧）
        </p>
      </div>
    </div>
  );
}
