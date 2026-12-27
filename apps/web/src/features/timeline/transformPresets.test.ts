import { describe, expect, it } from 'vitest';
import {
  starterDepthKeyframes,
  transformDefaultsFor,
  transformPresetKeyframes,
  TRANSFORM_PRESETS,
} from './transformPresets';

const defaults = transformDefaultsFor({ x: 540, y: 1600, rotation: 0, depth: 0, scale: 0.5 });

describe('变换 Clip 的前端辅助函数', () => {
  it('transformDefaultsFor 对空目标使用 0 / 1 默认值，并保留实例深度与缩放', () => {
    expect(transformDefaultsFor(null)).toEqual({ x: 0, y: 0, scale: 1, rotation: 0, depth: 0 });
    expect(transformDefaultsFor(undefined)).toEqual({ x: 0, y: 0, scale: 1, rotation: 0, depth: 0 });
    expect(transformDefaultsFor({ x: 600, y: 1500, rotation: 30 })).toEqual({
      x: 600,
      y: 1500,
      scale: 1,
      rotation: 30,
      depth: 0,
    });
    expect(defaults).toEqual({ x: 540, y: 1600, scale: 0.5, rotation: 0, depth: 0 });
  });

  it('starterDepthKeyframes 在首尾帧生成同值深度关键帧，单帧 Clip 只生成一条', () => {
    expect(starterDepthKeyframes(31, 120)).toEqual([
      { frame: 0, property: 'depth', value: 120, easing: 'linear' },
      { frame: 30, property: 'depth', value: 120, easing: 'linear' },
    ]);
    expect(starterDepthKeyframes(1, -300)).toEqual([{ frame: 0, property: 'depth', value: -300, easing: 'linear' }]);
    expect(starterDepthKeyframes(0, 50)).toEqual([{ frame: 0, property: 'depth', value: 50, easing: 'linear' }]);
  });

  it('由远到近 / 由近到远预设生成深度首尾关键帧', () => {
    expect(transformPresetKeyframes('depth-in', 29, defaults)).toEqual([
      { frame: 0, property: 'depth', value: -600, easing: 'linear' },
      { frame: 29, property: 'depth', value: 600, easing: 'linear' },
    ]);
    expect(transformPresetKeyframes('depth-out', 29, defaults)).toEqual([
      { frame: 0, property: 'depth', value: 600, easing: 'linear' },
      { frame: 29, property: 'depth', value: -600, easing: 'linear' },
    ]);
  });

  it('左右平移预设相对目标基础 X 生成位移首尾关键帧', () => {
    expect(transformPresetKeyframes('pan-right', 19, defaults)).toEqual([
      { frame: 0, property: 'x', value: 300, easing: 'linear' },
      { frame: 19, property: 'x', value: 780, easing: 'linear' },
    ]);
    expect(transformPresetKeyframes('pan-left', 19, defaults)).toEqual([
      { frame: 0, property: 'x', value: 780, easing: 'linear' },
      { frame: 19, property: 'x', value: 300, easing: 'linear' },
    ]);
  });

  it('末帧为 0 或负值时只返回帧 0 的起始值关键帧，并暴露全部预设标签', () => {
    expect(transformPresetKeyframes('depth-in', -5, defaults)).toEqual([
      { frame: 0, property: 'depth', value: -600, easing: 'linear' },
    ]);
    expect(TRANSFORM_PRESETS.map((item) => item.label)).toEqual(['由远到近', '由近到远', '从左到右', '从右到左']);
  });
});
