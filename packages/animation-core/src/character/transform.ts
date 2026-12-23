/**
 * 嘴型状态（架构 7.4 / PRD 8.6）。
 *
 * 嘴型由两套确定性来源驱动：TTS 音频缓存包络（timeline/mouthEnvelope）或
 * 说话时的整数帧循环；两者都只依赖当前帧，不依赖上一帧。
 * 非对白驱动的动作（行走等）不会被自动当成说话。
 */
export type MouthState = 'closed' | 'open_small' | 'open_large';

/** 说话时嘴型循环的帧数；每 3 帧切换一次状态（30 FPS 下约 0.1 秒）。 */
export const MOUTH_CYCLE_FRAMES = 9;

function normalizeCycleFrame(frame: number): number {
  if (!Number.isFinite(frame)) return 0;
  return Math.max(0, Math.floor(frame));
}

/**
 * 无包络时的确定性嘴型循环：周期内 0 闭嘴、1 小张嘴、2 大张嘴。
 */
export function mouthStateAtFrame(
  frame: number,
  speaking: boolean,
  cycleFrames: number = MOUTH_CYCLE_FRAMES,
): MouthState {
  if (!speaking) return 'closed';
  const cycle = Math.max(3, Math.floor(cycleFrames));
  const position = normalizeCycleFrame(frame) % cycle;
  const ratio = position / cycle;
  const step = Math.floor(ratio * 3);
  if (step <= 0) return 'closed';
  if (step === 1) return 'open_small';
  return 'open_large';
}
