import { describe, expect, it } from 'vitest';
import {
  DEPTH_LIMIT,
  DEPTH_SORT_OFFSET,
  depthScaleFactor,
  depthSortBias,
  depthVerticalOffset,
  normalizeDepth,
} from './depth';

describe('2.5D 伪深度折算', () => {
  it('normalizeDepth：缺省/非有限值按 0，超出范围截断到 ±1200', () => {
    expect(normalizeDepth(undefined)).toBe(0);
    expect(normalizeDepth(Number.NaN)).toBe(0);
    expect(normalizeDepth(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeDepth(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(normalizeDepth(5000)).toBe(DEPTH_LIMIT);
    expect(normalizeDepth(-5000)).toBe(-DEPTH_LIMIT);
    expect(normalizeDepth(300)).toBe(300);
  });

  it('depthScaleFactor：近大远小（0→1，+1200→2，−1200→2/3）', () => {
    expect(depthScaleFactor(0)).toBe(1);
    expect(depthScaleFactor(undefined)).toBe(1);
    expect(depthScaleFactor(1200)).toBeCloseTo(2, 10);
    expect(depthScaleFactor(-1200)).toBeCloseTo(2 / 3, 10);
    expect(depthScaleFactor(600)).toBeCloseTo(4 / 3, 10);
    expect(depthScaleFactor(-600)).toBeCloseTo(0.8, 10);
    expect(depthScaleFactor(99999)).toBeCloseTo(2, 10);
  });

  it('depthVerticalOffset：近低远高（±1200 → ±240）', () => {
    expect(depthVerticalOffset(0)).toBe(0);
    expect(depthVerticalOffset(1200)).toBeCloseTo(240, 10);
    expect(depthVerticalOffset(-1200)).toBeCloseTo(-240, 10);
    expect(depthVerticalOffset(600)).toBeCloseTo(120, 10);
    expect(depthVerticalOffset(99999)).toBeCloseTo(240, 10);
  });

  it('depthSortBias：同层排序偏移单调且不超出 ±0.04', () => {
    expect(depthSortBias(0)).toBe(0);
    expect(depthSortBias(1200)).toBeCloseTo(DEPTH_SORT_OFFSET, 10);
    expect(depthSortBias(-1200)).toBeCloseTo(-DEPTH_SORT_OFFSET, 10);
    expect(depthSortBias(1)).toBeGreaterThan(0);
    expect(depthSortBias(600)).toBeGreaterThan(depthSortBias(300));
    expect(depthSortBias(99999)).toBeLessThanOrEqual(DEPTH_SORT_OFFSET);
    expect(depthSortBias(-99999)).toBeGreaterThanOrEqual(-DEPTH_SORT_OFFSET);
  });
});
