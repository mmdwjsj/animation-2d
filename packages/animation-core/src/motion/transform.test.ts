import { describe, expect, it } from 'vitest';
import { sampleTransformClip } from './transform';

const baseClip = {
  startFrame: 10,
  keyframes: [
    { frame: 0, property: 'depth', value: -600, easing: 'easeIn' },
    { frame: 20, property: 'depth', value: 600, easing: 'linear' },
    { frame: 0, property: 'x', value: 100, easing: 'linear' },
    { frame: 40, property: 'x', value: 500, easing: 'linear' },
  ],
};

describe('sampleTransformClip：实例级变换关键帧采样', () => {
  it('Clip 开始之前或帧号非法时返回空对象（沿用实例基础值）', () => {
    expect(sampleTransformClip(baseClip, 9)).toEqual({});
    expect(sampleTransformClip(baseClip, Number.NaN)).toEqual({});
    expect(sampleTransformClip(baseClip, Number.POSITIVE_INFINITY)).toEqual({});
    expect(sampleTransformClip({ startFrame: 0, keyframes: [] }, 0)).toEqual({});
  });

  it('首个关键帧之前保持首值，末个关键帧之后保持末值', () => {
    const clip = {
      startFrame: 0,
      keyframes: [
        { frame: 5, property: 'depth', value: 120 },
        { frame: 10, property: 'depth', value: 600 },
      ],
    };
    expect(sampleTransformClip(clip, 0)).toEqual({ depth: 120 });
    expect(sampleTransformClip(clip, 5)).toEqual({ depth: 120 });
    expect(sampleTransformClip(clip, 10)).toEqual({ depth: 600 });
    expect(sampleTransformClip(clip, 999)).toEqual({ depth: 600 });
  });

  it('多属性通道独立插值，段间缓动取起始关键帧（depth easeIn / x linear）', () => {
    // 全局帧 20 → 局部帧 10：depth 半程 easeIn = 0.25；x 半程 linear = 0.25
    expect(sampleTransformClip(baseClip, 10 + 10)).toEqual({ depth: -300, x: 200 });
    // 局部帧 5：depth 比例 0.25 → easeIn 0.0625；x 比例 0.125
    expect(sampleTransformClip(baseClip, 15)).toEqual({ depth: -525, x: 150 });
  });

  it('未写 easing 的关键帧按 linear 处理；后段使用后段起始关键帧的缓动', () => {
    const clip = {
      startFrame: 0,
      keyframes: [
        { frame: 0, property: 'y', value: 0 },
        { frame: 10, property: 'y', value: 100 },
      ],
    };
    expect(sampleTransformClip(clip, 5)).toEqual({ y: 50 });
    const eased = {
      startFrame: 0,
      keyframes: [
        { frame: 0, property: 'y', value: 0, easing: 'linear' },
        { frame: 10, property: 'y', value: 0, easing: 'easeOut' },
        { frame: 20, property: 'y', value: 100, easing: 'linear' },
      ],
    };
    // 局部帧 15：第二段 ratio 0.5 → easeOut 0.75
    expect(sampleTransformClip(eased, 15)).toEqual({ y: 75 });
  });

  it('支持 scale 与 rotation 轨道，且各属性互不影响', () => {
    const clip = {
      startFrame: 4,
      keyframes: [
        { frame: 0, property: 'scale', value: 1, easing: 'linear' },
        { frame: 8, property: 'scale', value: 2, easing: 'linear' },
        { frame: 0, property: 'rotation', value: 0, easing: 'linear' },
        { frame: 8, property: 'rotation', value: 90, easing: 'linear' },
      ],
    };
    expect(sampleTransformClip(clip, 4 + 4)).toEqual({ scale: 1.5, rotation: 45 });
    expect(sampleTransformClip(clip, 4 + 8)).toEqual({ scale: 2, rotation: 90 });
  });

  it('同帧重复关键帧稳定排序：恰好该帧取先出现者，之后取末值', () => {
    const clip = {
      startFrame: 0,
      keyframes: [
        { frame: 5, property: 'x', value: 20 },
        { frame: 5, property: 'x', value: 10 },
      ],
    };
    expect(sampleTransformClip(clip, 5)).toEqual({ x: 20 });
    expect(sampleTransformClip(clip, 6)).toEqual({ x: 10 });
  });

  it('按帧号排序而非输入顺序，并忽略未知属性与非有限值', () => {
    const clip = {
      startFrame: 0,
      keyframes: [
        { frame: 10, property: 'depth', value: 300 },
        { frame: 0, property: 'depth', value: 0, easing: 'linear' },
        { frame: 0, property: 'opacity', value: 1 },
        { frame: 0, property: 'X', value: 50 },
        { frame: 0, property: 'y', value: Number.NaN },
      ],
    };
    expect(sampleTransformClip(clip, 5)).toEqual({ depth: 150 });
    expect(sampleTransformClip(clip, 0)).toEqual({ depth: 0 });
    expect(sampleTransformClip(clip, 20)).toEqual({ depth: 300 });
  });

  it('非有限 startFrame 或负局部帧返回空对象', () => {
    const clip = { startFrame: 10, keyframes: [{ frame: 0, property: 'depth', value: 100 }] };
    expect(sampleTransformClip(clip, 0)).toEqual({});
    expect(sampleTransformClip({ startFrame: Number.NaN, keyframes: clip.keyframes }, 10)).toEqual({});
  });
});
