import { describe, expect, it } from 'vitest';
import {
  IDENTITY_MATRIX,
  applyMatrix,
  applyVector,
  composeTRS,
  formatCssMatrix,
  invertMatrix,
  isFiniteMatrix,
  matrixEquals,
  multiply,
  multiplyAll,
  rotateVector,
  rotation,
  scaling,
  translation,
} from './affine';

const EPS = 1e-6;

describe('affine 2D 矩阵', () => {
  it('multiply 先应用右矩阵再应用左矩阵', () => {
    const m = multiply(translation(10, 20), rotation(90));
    const p = applyMatrix(m, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(10, 5);
    expect(p.y).toBeCloseTo(21, 5);
  });

  it('rotation 为屏幕顺时针（y 向下）', () => {
    expect(rotateVector(1, 0, 90).x).toBeCloseTo(0, 6);
    expect(rotateVector(1, 0, 90).y).toBeCloseTo(1, 6);
    expect(rotateVector(0, 1, 90).x).toBeCloseTo(-1, 6);
  });

  it('composeTRS = T · R · S', () => {
    const m = composeTRS(100, 50, 90, 2, 3);
    const p = applyMatrix(m, { x: 1, y: 1 });
    // S: (2,3) → R90: (-3,2) → T: (97,52)
    expect(p.x).toBeCloseTo(97, 5);
    expect(p.y).toBeCloseTo(52, 5);
  });

  it('applyVector 忽略平移', () => {
    const v = applyVector(translation(100, 200), 3, 4);
    expect(v).toEqual({ x: 3, y: 4 });
  });

  it('invertMatrix 还原任意仿射变换', () => {
    const m = composeTRS(10, 20, 33, 2, 1.5);
    const inv = invertMatrix(m);
    expect(matrixEquals(multiply(m, inv), IDENTITY_MATRIX)).toBe(true);
    expect(matrixEquals(multiply(inv, m), IDENTITY_MATRIX)).toBe(true);
    const point = { x: 7, y: -3 };
    const roundTrip = applyMatrix(inv, applyMatrix(m, point));
    expect(roundTrip.x).toBeCloseTo(point.x, 6);
    expect(roundTrip.y).toBeCloseTo(point.y, 6);
  });

  it('奇异矩阵求逆返回单位矩阵，不产生 NaN', () => {
    const inv = invertMatrix(scaling(0, 0));
    expect(inv).toEqual(IDENTITY_MATRIX);
    expect(isFiniteMatrix(inv)).toBe(true);
  });

  it('multiplyAll 与 formatCssMatrix', () => {
    const m = multiplyAll(translation(5, 6), scaling(2), translation(-1, -1));
    const p = applyMatrix(m, { x: 1, y: 1 });
    expect(p.x).toBeCloseTo(5, 6);
    expect(p.y).toBeCloseTo(6, 6);
    const css = formatCssMatrix(IDENTITY_MATRIX);
    expect(css).toBe('matrix(1, 0, 0, 1, 0, 0)');
  });

  it('matrixEquals 带容差', () => {
    expect(matrixEquals({ ...IDENTITY_MATRIX, a: 1 + 1e-8 }, IDENTITY_MATRIX)).toBe(true);
    expect(matrixEquals({ ...IDENTITY_MATRIX, a: 1 + 1e-3 }, IDENTITY_MATRIX, EPS)).toBe(false);
  });
});
