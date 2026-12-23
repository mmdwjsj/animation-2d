import { describe, expect, it } from 'vitest';
import {
  ratAdd,
  ratDiv,
  rational,
  ratMul,
  ratToNumber,
  selectSequenceFrame,
  sequenceFrameDurations,
  sequenceFrameRange,
  sequenceTotalMs,
} from './sequence';

const framesEqual = (count: number, duration?: number) =>
  Array.from({ length: count }, () => ({ image: 'files/f.png', ...(duration !== undefined ? { duration } : {}) }));

describe('selectSequenceFrame 绝对时间选帧', () => {
  it('有理数把十进制精确表示（0.1 = 1/10）', () => {
    expect(rational(0.1)).toEqual({ n: 1n, d: 10n });
    expect(rational(-2.5)).toEqual({ n: -5n, d: 2n });
    expect(ratToNumber(ratDiv(rational(1), rational(3)))).toBeCloseTo(1 / 3, 12);
    const sum = ratAdd(ratMul(rational(0.1), rational(3)), rational(0.7));
    expect(ratToNumber(sum)).toBeCloseTo(1, 12);
  });

  it('缺省帧时长 = 1 / 项目 fps', () => {
    const durations = sequenceFrameDurations({ frames: framesEqual(3), fps: undefined }, 30);
    expect(durations).toEqual([
      { n: 1n, d: 30n },
      { n: 1n, d: 30n },
      { n: 1n, d: 30n },
    ]);
    expect(sequenceTotalMs({ frames: framesEqual(3), fps: undefined }, 30)).toBeCloseTo(100, 9);
  });

  it('显式 duration(ms) 优先于序列 fps', () => {
    const sequence = { frames: [{ image: 'a', duration: 100 }, { image: 'b', duration: 50 }, { image: 'c', duration: 100 }], fps: 30, loopMode: 'loop' as const };
    const total = sequenceTotalMs(sequence, 30);
    expect(total).toBeCloseTo(250, 9);
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 0 }).frameIndex).toBe(0);
    // 1 帧 = 33.33ms → 仍在 0..100ms 区间
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 1 }).frameIndex).toBe(0);
    // 3 帧 = 100ms → 精确落在第二帧起点
    const at100 = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 3 });
    expect(at100.frameIndex).toBe(1);
    expect(at100.loops).toBe(0);
    // 4 帧 = 133.33ms → 第二帧 [100,150)
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 4 }).frameIndex).toBe(1);
    // 5 帧 = 166.67ms → 第三帧 [150,250)
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 5 }).frameIndex).toBe(2);
  });

  it('loop 模式按总时长取模（有理数精确边界不漂移）', () => {
    // 3 帧 × 100ms = 300ms；30fps 下第 9 帧 = 300ms → 恰好第二轮起点
    const sequence = { frames: framesEqual(3, 100), fps: 30, loopMode: 'loop' as const };
    const sel = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 9 });
    expect(sel.loops).toBe(1);
    expect(sel.frameIndex).toBe(0);
    expect(sel.elapsedMs).toBeCloseTo(0, 9);
    const sel2 = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 22 });
    // 22 帧 = 733.333ms → 733.33 − 600 = 133.33ms → 第二帧
    expect(sel2.loops).toBe(2);
    expect(sel2.frameIndex).toBe(1);
    expect(sel2.finished).toBe(false);
  });

  it('once 模式播完后停在最后一帧并标记 finished', () => {
    const sequence = { frames: framesEqual(3, 100), fps: 30, loopMode: 'once' as const };
    const sel = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 12 });
    expect(sel.frameIndex).toBe(2);
    expect(sel.finished).toBe(true);
    expect(sel.loops).toBe(0);
    const selLate = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 900 });
    expect(selLate.frameIndex).toBe(2);
    expect(selLate.finished).toBe(true);
  });

  it('序列自身 fps 决定帧时长', () => {
    const sequence = { frames: framesEqual(3), fps: 10, loopMode: 'once' as const };
    // 10fps → 每帧 100ms；30fps 项目帧 3 帧 = 100ms
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 2 }).frameIndex).toBe(0);
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 3 }).frameIndex).toBe(1);
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 6 }).frameIndex).toBe(2);
  });

  it('speed 线性缩放源时间轴', () => {
    const sequence = { frames: framesEqual(3), fps: 10, loopMode: 'loop' as const };
    // 2 倍速：30fps 下 1 帧 = 66.67ms 源时间
    const sel = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 2, speed: 2 });
    expect(sel.frameIndex).toBe(1);
    // 1.5 倍速：2 帧 = 100ms 源时间 → 第二帧起点
    expect(selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 2, speed: 1.5 }).frameIndex).toBe(1);
  });

  it('clipStartFrame 偏移只影响经过时间；任意跳帧结果一致', () => {
    const sequence = { frames: framesEqual(4), fps: 10, loopMode: 'loop' as const };
    const a = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 30, currentFrame: 33 });
    expect(a.localFrame).toBe(3);
    expect(a.frameIndex).toBe(1);
    const b = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 30, currentFrame: 33 });
    expect(b).toEqual(a);
    // 从前一帧之后跳到同一帧，不依赖逐帧累加
    // 4 帧 × 1/10 s = 0.4 s 一轮；局部 33 帧 = 1.1 s → 2 轮 + 0.3 s → 第 4 帧
    const jumped = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 30, currentFrame: 63 });
    expect(jumped.localFrame).toBe(33);
    expect(jumped.loops).toBe(2);
    expect(jumped.frameIndex).toBe(3);
  });

  it('空序列直接 finished', () => {
    const sel = selectSequenceFrame({
      sequence: { frames: [], loopMode: 'loop' },
      projectFps: 30,
      clipStartFrame: 0,
      currentFrame: 10,
    });
    expect(sel.finished).toBe(true);
    expect(sel.frameIndex).toBe(0);
  });
});

describe('ImageSequence 起止帧裁剪（trimStartFrame / trimEndFrame）', () => {
  const frames = [0, 1, 2, 3].map((index) => ({ image: `files/f${index}.png`, duration: 100 }));

  it('sequenceFrameRange 钳制越界值并保证至少一帧', () => {
    expect(sequenceFrameRange({ frames })).toEqual({ start: 0, end: 3, count: 4 });
    expect(sequenceFrameRange({ frames, trimStartFrame: 1, trimEndFrame: 2 })).toEqual({ start: 1, end: 2, count: 2 });
    expect(sequenceFrameRange({ frames, trimStartFrame: 99, trimEndFrame: null })).toEqual({ start: 3, end: 3, count: 1 });
    expect(sequenceFrameRange({ frames, trimStartFrame: 2, trimEndFrame: 0 })).toEqual({ start: 2, end: 2, count: 1 });
    expect(sequenceFrameRange({ frames: [], trimStartFrame: 1 })).toEqual({ start: 0, end: -1, count: 0 });
  });

  it('裁剪后选帧返回完整 frames 的源索引，时长按裁剪范围计算', () => {
    const sequence = { frames, fps: 10, loopMode: 'once' as const, trimStartFrame: 1, trimEndFrame: 2 };
    expect(sequenceFrameDurations(sequence, 30)).toHaveLength(2);
    expect(sequenceTotalMs(sequence, 30)).toBeCloseTo(200, 9);

    const first = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 0 });
    expect(first.frameIndex).toBe(1);
    expect(first.totalMs).toBeCloseTo(200, 9);
    const at100 = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 3 });
    expect(at100.frameIndex).toBe(2);
    expect(at100.finished).toBe(false);
    const ended = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 6 });
    expect(ended.frameIndex).toBe(2);
    expect(ended.finished).toBe(true);
  });

  it('loop 模式在裁剪范围内循环', () => {
    const sequence = { frames, fps: 10, loopMode: 'loop' as const, trimStartFrame: 1, trimEndFrame: 2 };
    const wrapped = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 6 });
    expect(wrapped.frameIndex).toBe(1);
    expect(wrapped.loops).toBe(1);
    expect(wrapped.finished).toBe(false);
    const mid = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 4 });
    expect(mid.frameIndex).toBe(2);
  });

  it('裁剪越界时按有效范围回退，不产生越界索引', () => {
    const sequence = { frames, loopMode: 'loop' as const, trimStartFrame: 99, trimEndFrame: 50 };
    const sel = selectSequenceFrame({ sequence, projectFps: 30, clipStartFrame: 0, currentFrame: 40 });
    expect(sel.frameIndex).toBe(3);
  });
});
