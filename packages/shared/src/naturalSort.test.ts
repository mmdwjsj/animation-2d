import { describe, expect, it } from 'vitest';
import { naturalCompare, sortByNaturalName } from './naturalSort';

describe('naturalCompare 文件名自然排序', () => {
  it('数字段按数值大小比较（frame2 < frame10）', () => {
    const names = ['frame10.png', 'frame2.png', 'frame1.png', 'frame20.png'];
    expect(names.slice().sort(naturalCompare)).toEqual(['frame1.png', 'frame2.png', 'frame10.png', 'frame20.png']);
  });

  it('有多段数字时逐段比较', () => {
    expect(naturalCompare('walk_2_10.png', 'walk_2_9.png')).toBeGreaterThan(0);
    expect(naturalCompare('walk_3_1.png', 'walk_2_10.png')).toBeGreaterThan(0);
  });

  it('大小写不敏感且结果确定', () => {
    expect(naturalCompare('FrameA.png', 'frameb.png')).toBeLessThan(0);
    expect(naturalCompare('a.png', 'a.png')).toBe(0);
    expect(naturalCompare('a.png', 'a1.png')).toBeLessThan(0);
  });

  it('sortByNaturalName 返回副本并稳定保留同值顺序', () => {
    const files = [
      { name: 'f10.png', id: 1 },
      { name: 'f2.png', id: 2 },
      { name: 'f1.png', id: 3 },
    ];
    const sorted = sortByNaturalName(files, (item) => item.name);
    expect(sorted.map((item) => item.id)).toEqual([3, 2, 1]);
    expect(files.map((item) => item.id)).toEqual([1, 2, 3]);
  });
});
