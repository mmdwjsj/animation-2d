/**
 * 2.5D 伪深度：用平面仿射近似「沿屏幕法线移动」的透视观感。
 *
 * depth 是逻辑像素单位的前后偏移（正值靠近镜头、负值远离镜头），
 * 求值器把它确定性地折算为：
 *   - 近大远小：缩放倍率 D / (D − depth)；
 *   - 近低远高：纵向偏移 depth × DEPTH_Y_FACTOR；
 *   - 同层遮挡：排序键偏移 ±DEPTH_SORT_OFFSET（不跨越整数 zIndex，
 *     也不破坏交互的 behind/between/front 相对关系）。
 * 不引入透视矩阵，预览（Pixi）与导出（CSS matrix）继续共用 2D 仿射矩阵。
 */

/** depth 允许范围（逻辑像素），超出按边界截断、非有限值按 0 处理。 */
export const DEPTH_LIMIT = 1200;

/** 等效镜头距离（逻辑像素）：depth=+1200 → 2 倍，−1200 → 2/3 倍。 */
export const DEPTH_CAMERA_DISTANCE = 2400;

/** 每单位 depth 的纵向偏移系数：+1200 → +240px，−1200 → −240px。 */
export const DEPTH_Y_FACTOR = 0.2;

/** 同层内前后排序偏移上限（小于各 zIndex 间距与交互遮挡偏移的最小间隔）。 */
export const DEPTH_SORT_OFFSET = 0.04;

export function normalizeDepth(depth: number | undefined): number {
  if (typeof depth !== 'number' || !Number.isFinite(depth)) return 0;
  return Math.min(DEPTH_LIMIT, Math.max(-DEPTH_LIMIT, depth));
}

/** 近大远小缩放倍率：depth=0 → 1，+1200 → 2，−1200 → 2/3。 */
export function depthScaleFactor(depth: number | undefined): number {
  const value = normalizeDepth(depth);
  return DEPTH_CAMERA_DISTANCE / (DEPTH_CAMERA_DISTANCE - value);
}

/** 近低远高的纵向偏移（逻辑像素）：正值向下（靠近画面前景）。 */
export function depthVerticalOffset(depth: number | undefined): number {
  return normalizeDepth(depth) * DEPTH_Y_FACTOR;
}

/** 同层内前后排序偏移：正值更靠前；范围 [−0.04, +0.04]。 */
export function depthSortBias(depth: number | undefined): number {
  return (normalizeDepth(depth) / DEPTH_LIMIT) * DEPTH_SORT_OFFSET;
}
