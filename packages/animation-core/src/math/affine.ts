/**
 * 2D 仿射矩阵（与 CSS `matrix(a, b, c, d, tx, ty)`、PixiJS Matrix 完全一致的约定）。
 *
 * 坐标系：逻辑画布 1080×1920，x 向右、y 向下、原点左上角；
 * 旋转正方向为屏幕上的顺时针（角度制）。所有模块共用这一套实现，
 * 预览（CSS/Pixi）与 Remotion 导出（CSS matrix）读取同一份计算结果。
 *
 * | a c tx |
 * | b d ty |
 * | 0 0 1  |
 */
export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const IDENTITY_MATRIX: AffineMatrix = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

const DEG_TO_RAD = Math.PI / 180;

/** 矩阵乘法 m1 × m2：先应用 m2，再应用 m1。 */
export function multiply(m1: AffineMatrix, m2: AffineMatrix): AffineMatrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

export function multiplyAll(...matrices: AffineMatrix[]): AffineMatrix {
  return matrices.reduce((acc, item) => multiply(acc, item), IDENTITY_MATRIX);
}

export function translation(x: number, y: number): AffineMatrix {
  return { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
}

/** 顺时针旋转（角度制）。 */
export function rotation(degrees: number): AffineMatrix {
  const rad = degrees * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { a: cos, b: sin, c: -sin, d: cos, tx: 0, ty: 0 };
}

export function scaling(scaleX: number, scaleY: number = scaleX): AffineMatrix {
  return { a: scaleX, b: 0, c: 0, d: scaleY, tx: 0, ty: 0 };
}

/** T(x,y) · R(rot) · S(sx,sy)：先缩放、再旋转、再平移。 */
export function composeTRS(x: number, y: number, degrees: number, scaleX: number = 1, scaleY: number = 1): AffineMatrix {
  const rad = degrees * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    a: cos * scaleX,
    b: sin * scaleX,
    c: -sin * scaleY,
    d: cos * scaleY,
    tx: x,
    ty: y,
  };
}

export function applyMatrix(m: AffineMatrix, point: Point2D): Point2D {
  return {
    x: m.a * point.x + m.c * point.y + m.tx,
    y: m.b * point.x + m.d * point.y + m.ty,
  };
}

export function applyVector(m: AffineMatrix, x: number, y: number): Point2D {
  return {
    x: m.a * x + m.c * y,
    y: m.b * x + m.d * y,
  };
}

/** 只取线性部分的旋转：把方向向量 (x,y) 按角度旋转。 */
export function rotateVector(x: number, y: number, degrees: number): Point2D {
  return applyVector(rotation(degrees), x, y);
}

/** 逆矩阵；奇异矩阵（行列式为 0）返回单位矩阵，避免产生 NaN 污染渲染。 */
export function invertMatrix(m: AffineMatrix): AffineMatrix {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return IDENTITY_MATRIX;
  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  return {
    a,
    b,
    c,
    d,
    tx: -(a * m.tx + c * m.ty),
    ty: -(b * m.tx + d * m.ty),
  };
}

export function matrixEquals(m1: AffineMatrix, m2: AffineMatrix, epsilon = 1e-6): boolean {
  return (
    Math.abs(m1.a - m2.a) <= epsilon &&
    Math.abs(m1.b - m2.b) <= epsilon &&
    Math.abs(m1.c - m2.c) <= epsilon &&
    Math.abs(m1.d - m2.d) <= epsilon &&
    Math.abs(m1.tx - m2.tx) <= epsilon &&
    Math.abs(m1.ty - m2.ty) <= epsilon
  );
}

export function isFiniteMatrix(m: AffineMatrix): boolean {
  return (
    Number.isFinite(m.a) &&
    Number.isFinite(m.b) &&
    Number.isFinite(m.c) &&
    Number.isFinite(m.d) &&
    Number.isFinite(m.tx) &&
    Number.isFinite(m.ty)
  );
}

export function formatCssMatrix(m: AffineMatrix): string {
  return `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${m.tx}, ${m.ty})`;
}
