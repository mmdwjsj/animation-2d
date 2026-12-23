import type { ImageSequenceLike } from './types';

/**
 * 图片序列选帧（PRD 4.4）：按绝对时间精确求值。
 *
 * 规则：
 * - 当前帧 → 经过时间 = (currentFrame − clipStartFrame) × speed / projectFps；
 * - 帧时长来自显式 duration（毫秒）或序列 fps（缺省用项目 fps）；
 * - 起止帧裁剪（trimStartFrame / trimEndFrame，0 基、含两端）只影响选帧与总时长，
 *   返回值 frameIndex 始终是完整 frames 数组中的源索引，供调用方取图；
 * - 时间累加使用有理数（BigInt 分数）比较，不做「逐帧累加再四舍五入」，
 *   因此任意跳帧、预览、Remotion 导出都得到完全相同的帧索引；
 * - loop 模式按总时长取模；once 模式播完后停在最后一帧并标记 finished，
 *   由调用方决定是否切换到显式 endPoseId。
 */

export interface Rational {
  n: bigint;
  d: bigint;
}

export function gcdBig(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export function normalizeRational(n: bigint, d: bigint): Rational {
  if (d === 0n) throw new Error('有理数分母不能为 0');
  let nn = n;
  let dd = d;
  if (dd < 0n) {
    nn = -nn;
    dd = -dd;
  }
  if (nn === 0n) return { n: 0n, d: 1n };
  const g = gcdBig(nn, dd);
  return { n: nn / g, d: dd / g };
}

function parseDecimalString(input: string): Rational {
  const text = input.trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new Error(`无法解析为有理数的数值：${input}`);
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] ?? '';
  const exponent = match[4] ? Number.parseInt(match[4], 10) : 0;
  let n = BigInt(intPart + fracPart) * sign;
  let d = 10n ** BigInt(fracPart.length);
  if (exponent > 0) n *= 10n ** BigInt(exponent);
  else if (exponent < 0) d *= 10n ** BigInt(-exponent);
  return normalizeRational(n, d);
}

/** 任意有限 number → 精确有理数（按其十进制表示转换，0.1 即 1/10 而非二进制近似）。 */
export function rational(value: number): Rational {
  if (!Number.isFinite(value)) throw new Error('非有限数值无法转为有理数');
  if (Number.isInteger(value)) return { n: BigInt(value), d: 1n };
  return parseDecimalString(value.toString());
}

export function ratAdd(a: Rational, b: Rational): Rational {
  return normalizeRational(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function ratSub(a: Rational, b: Rational): Rational {
  return normalizeRational(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function ratMul(a: Rational, b: Rational): Rational {
  return normalizeRational(a.n * b.n, a.d * b.d);
}

export function ratDiv(a: Rational, b: Rational): Rational {
  if (b.n === 0n) throw new Error('除数不能为 0');
  return normalizeRational(a.n * b.d, a.d * b.n);
}

export function ratCmp(a: Rational, b: Rational): number {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function ratFloor(a: Rational): bigint {
  const q = a.n / a.d;
  if (a.n < 0n && a.n % a.d !== 0n) return q - 1n;
  return q;
}

export function ratToNumber(a: Rational): number {
  return Number(a.n) / Number(a.d);
}

export interface SequenceFrameRange {
  /** 起始帧在完整 frames 中的源索引（0 基，含）。 */
  start: number;
  /** 结束帧在完整 frames 中的源索引（0 基，含）；空序列为 -1。 */
  end: number;
  /** 实际参与播放的帧数。 */
  count: number;
}

/** 解析起止帧裁剪并钳制到合法区间；空序列返回 { start: 0, end: -1, count: 0 }。 */
export function sequenceFrameRange(
  sequence: Pick<ImageSequenceLike, 'frames' | 'trimStartFrame' | 'trimEndFrame'>,
): SequenceFrameRange {
  const length = sequence.frames.length;
  if (length === 0) return { start: 0, end: -1, count: 0 };
  const rawStart = typeof sequence.trimStartFrame === 'number' && Number.isFinite(sequence.trimStartFrame) ? Math.floor(sequence.trimStartFrame) : 0;
  const start = Math.min(Math.max(0, rawStart), length - 1);
  const rawEnd =
    typeof sequence.trimEndFrame === 'number' && Number.isFinite(sequence.trimEndFrame)
      ? Math.floor(sequence.trimEndFrame)
      : length - 1;
  const end = Math.min(Math.max(start, rawEnd), length - 1);
  return { start, end, count: end - start + 1 };
}

/** 每帧持续秒数（按裁剪后的帧）：显式 duration(ms) 优先，其次序列 fps，最后项目 fps。 */
export function sequenceFrameDurations(
  sequence: Pick<ImageSequenceLike, 'frames' | 'fps' | 'trimStartFrame' | 'trimEndFrame'>,
  projectFps: number,
): Rational[] {
  const fpsBase = sequence.fps && sequence.fps > 0 ? sequence.fps : projectFps;
  const defaultDuration = ratDiv(rational(1), rational(fpsBase));
  const thousand = rational(1000);
  const range = sequenceFrameRange(sequence);
  return sequence.frames.slice(range.start, range.end + 1).map((frame) =>
    typeof frame.duration === 'number' && frame.duration > 0 ? ratDiv(rational(frame.duration), thousand) : defaultDuration,
  );
}

export interface SequenceSelection {
  /** 当前应显示的帧索引（完整 frames 数组的源索引，0 基）。 */
  frameIndex: number;
  /** 序列已播放的局部帧（相对 Clip 起点，已钳制到 ≥0 的整数帧）。 */
  localFrame: number;
  /** 含速度的已播放时长（毫秒，浮点仅供显示）。 */
  elapsedMs: number;
  /** 序列完整一轮的时长（毫秒，按裁剪范围）。 */
  totalMs: number;
  /** 已完成的完整循环次数（loop 模式）。 */
  loops: number;
  /** once 模式：已播放完毕（停在最后一帧）。 */
  finished: boolean;
}

export interface SelectSequenceFrameInput {
  sequence: Pick<ImageSequenceLike, 'frames' | 'fps' | 'loopMode' | 'trimStartFrame' | 'trimEndFrame'>;
  projectFps: number;
  clipStartFrame: number;
  currentFrame: number;
  speed?: number;
}

export function selectSequenceFrame(input: SelectSequenceFrameInput): SequenceSelection {
  const { sequence, clipStartFrame, currentFrame } = input;
  const projectFps = input.projectFps > 0 ? input.projectFps : 30;
  const speed = typeof input.speed === 'number' && input.speed > 0 ? input.speed : 1;
  const localFrame = Math.max(0, Math.floor(currentFrame) - Math.floor(clipStartFrame));
  const range = sequenceFrameRange(sequence);
  const durations = sequenceFrameDurations(sequence, projectFps);
  const count = durations.length;
  if (count === 0) {
    return { frameIndex: 0, localFrame, elapsedMs: 0, totalMs: 0, loops: 0, finished: true };
  }

  let total: Rational = { n: 0n, d: 1n };
  for (const item of durations) total = ratAdd(total, item);

  // elapsed = localFrame × speed / projectFps
  const elapsedRaw = ratMul(ratDiv(rational(localFrame), rational(projectFps)), rational(speed));

  let elapsed: Rational = elapsedRaw;
  let loops = 0;
  let finished = false;
  if (ratCmp(elapsedRaw, total) >= 0) {
    if (sequence.loopMode === 'loop') {
      const loopCount = ratFloor(ratDiv(elapsedRaw, total));
      loops = Number(loopCount);
      elapsed = ratSub(elapsedRaw, ratMul(total, { n: loopCount, d: 1n }));
      // 理论上 elapsed < total；防御浮点/大数边界
      if (ratCmp(elapsed, total) >= 0) elapsed = { n: 0n, d: 1n };
    } else {
      finished = true;
      // 停在最后一帧：elapsed 取「总时长 − 最后一帧时长」上界内的值，直接返回末帧。
      const lastIndex = count - 1;
      return {
        frameIndex: range.start + lastIndex,
        localFrame,
        elapsedMs: ratToNumber(ratSub(total, durations[lastIndex])) * 1000,
        totalMs: ratToNumber(total) * 1000,
        loops: 0,
        finished: true,
      };
    }
  }

  let cumulative: Rational = { n: 0n, d: 1n };
  let frameIndex = count - 1;
  for (let index = 0; index < count; index += 1) {
    const next = ratAdd(cumulative, durations[index]);
    if (ratCmp(elapsed, next) < 0) {
      frameIndex = index;
      break;
    }
    cumulative = next;
  }

  return {
    frameIndex: range.start + frameIndex,
    localFrame,
    elapsedMs: ratToNumber(elapsed) * 1000,
    totalMs: ratToNumber(total) * 1000,
    loops,
    finished,
  };
}

/** 序列总时长（毫秒，按裁剪范围），供 UI 展示。 */
export function sequenceTotalMs(
  sequence: Pick<ImageSequenceLike, 'frames' | 'fps' | 'trimStartFrame' | 'trimEndFrame'>,
  projectFps: number,
): number {
  const durations = sequenceFrameDurations(sequence, projectFps);
  let total: Rational = { n: 0n, d: 1n };
  for (const item of durations) total = ratAdd(total, item);
  return ratToNumber(total) * 1000;
}
