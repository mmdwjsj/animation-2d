import { describe, expect, it } from 'vitest';
import {
  applyEasing,
  detectMotionConflicts,
  motionChannelKey,
  motionChannels,
  motionCompatibleWithRig,
  sampleMotion,
  type MotionClipLike,
} from './motion';
import type { RigMotionLike } from '../timeline/types';

const motion: RigMotionLike = {
  motionId: 'wave',
  name: '挥手',
  enabled: true,
  durationFrames: 10,
  loop: false,
  startPoseId: null,
  endPoseId: null,
  keyframes: [
    { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
    { frame: 10, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 90, easing: 'linear' },
    { frame: 2, targetType: 'layer', targetId: 'body', property: 'opacity', value: 0.2, easing: 'linear' },
    { frame: 6, targetType: 'layer', targetId: 'body', property: 'opacity', value: 1, easing: 'easeIn' },
  ],
};

describe('applyEasing', () => {
  it('线性与三种基础缓动', () => {
    expect(applyEasing(0.5, 'linear')).toBeCloseTo(0.5, 6);
    expect(applyEasing(0.5, 'easeIn')).toBeCloseTo(0.25, 6);
    expect(applyEasing(0.5, 'easeOut')).toBeCloseTo(0.75, 6);
    expect(applyEasing(0.25, 'easeInOut')).toBeCloseTo(0.125, 6);
    expect(applyEasing(0.75, 'easeInOut')).toBeCloseTo(0.875, 6);
    expect(applyEasing(-1, 'linear')).toBe(0);
    expect(applyEasing(2, 'easeOut')).toBe(1);
  });
});

describe('sampleMotion 关键帧采样', () => {
  it('按通道独立插值：首帧前保持首值，末帧后保持末值', () => {
    const start = sampleMotion(motion, { localFrame: 0 });
    expect(start.values['bone:arm:rotation']).toBe(0);
    expect(start.values['layer:body:opacity']).toBe(0.2); // 首帧前（frame 0 < 2）保持首值
    const mid = sampleMotion(motion, { localFrame: 5 });
    expect(mid.values['bone:arm:rotation']).toBeCloseTo(45, 6);
    // opacity 段 [2,6)，ratio=0.75，缓动取「起始关键帧」的 linear
    expect(mid.values['layer:body:opacity']).toBeCloseTo(0.8, 6);
    const after = sampleMotion(motion, { localFrame: 8 });
    expect(after.values['bone:arm:rotation']).toBeCloseTo(72, 6);
    expect(after.values['layer:body:opacity']).toBe(1);
  });

  it('段间缓动取起始关键帧的 easing', () => {
    const eased: RigMotionLike = {
      ...motion,
      keyframes: [
        { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'easeIn' },
        { frame: 10, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 100, easing: 'linear' },
      ],
    };
    expect(sampleMotion(eased, { localFrame: 5 }).values['bone:arm:rotation']).toBeCloseTo(25, 6);
    expect(sampleMotion(eased, { localFrame: 10 }).values['bone:arm:rotation']).toBe(100);
  });

  it('once 模式超过时长停在末帧并标记 finished', () => {
    const done = sampleMotion(motion, { localFrame: 25 });
    expect(done.finished).toBe(true);
    expect(done.sourceFrame).toBe(10);
    expect(done.values['bone:arm:rotation']).toBe(90);
  });

  it('loop 模式按源帧取模并记录循环次数', () => {
    const looped: RigMotionLike = { ...motion, loop: true };
    const sel = sampleMotion(looped, { localFrame: 25 });
    expect(sel.loops).toBe(2);
    expect(sel.sourceFrame).toBe(5);
    expect(sel.finished).toBe(false);
    expect(sel.values['bone:arm:rotation']).toBeCloseTo(45, 6);
    const exact = sampleMotion(looped, { localFrame: 20 });
    expect(exact.loops).toBe(2);
    expect(exact.sourceFrame).toBe(0);
    expect(exact.values['bone:arm:rotation']).toBe(0);
  });

  it('speed 线性缩放采样时间；Clip 可覆盖 loop 设置', () => {
    const fast = sampleMotion(motion, { localFrame: 2, speed: 2 });
    expect(fast.sourceFrame).toBe(4);
    expect(fast.values['bone:arm:rotation']).toBeCloseTo(36, 6);
    const looped: RigMotionLike = { ...motion, loop: true };
    const forcedOnce = sampleMotion(looped, { localFrame: 12, loop: false });
    expect(forcedOnce.finished).toBe(true);
    expect(forcedOnce.values['bone:arm:rotation']).toBe(90);
  });

  it('通道键与通道集合', () => {
    expect(motionChannelKey('bone', 'arm', 'rotation')).toBe('bone:arm:rotation');
    expect([...motionChannels(motion)].sort()).toEqual(['bone:arm:rotation', 'layer:body:opacity']);
  });
});

describe('detectMotionConflicts 冲突检测', () => {
  const base = (partial: Partial<MotionClipLike> & { clipId: string }): MotionClipLike => ({
    characterInstanceId: 'c1',
    motionId: 'wave',
    startFrame: 0,
    durationFrames: 20,
    ...partial,
  });
  const second: RigMotionLike = {
    motionId: 'walk',
    name: '走',
    enabled: true,
    durationFrames: 20,
    loop: true,
    startPoseId: null,
    endPoseId: null,
    keyframes: [
      { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
      { frame: 10, targetType: 'bone', targetId: 'leg', property: 'rotation', value: 30, easing: 'linear' },
    ],
  };
  const motionsById = { wave: motion, walk: second };

  it('同一角色重叠 Clip 报 motion_overlap，并定位到相同通道', () => {
    const conflicts = detectMotionConflicts([base({ clipId: 'a' }), base({ clipId: 'b', motionId: 'walk', startFrame: 10, durationFrames: 20 })], motionsById);
    const overlap = conflicts.find((item) => item.code === 'motion_overlap');
    expect(overlap).toBeDefined();
    expect(overlap!.startFrame).toBe(10);
    expect(overlap!.endFrame).toBe(20);
    expect(overlap!.clipIds).toEqual(['a', 'b']);
    const channel = conflicts.find((item) => item.code === 'motion_channel_conflict');
    expect(channel).toBeDefined();
    expect(channel!.channels).toEqual(['bone:arm:rotation']);
  });

  it('无共用通道时只报重叠，不报通道冲突', () => {
    const legOnly: RigMotionLike = { ...second, motionId: 'legOnly', keyframes: [{ frame: 0, targetType: 'bone', targetId: 'leg', property: 'rotation', value: 0, easing: 'linear' }] };
    const conflicts = detectMotionConflicts([base({ clipId: 'a' }), base({ clipId: 'b', motionId: 'legOnly', startFrame: 5, durationFrames: 20 })], { wave: motion, legOnly });
    expect(conflicts.map((item) => item.code)).toEqual(['motion_overlap']);
  });

  it('首尾相接或不同角色不算冲突', () => {
    expect(detectMotionConflicts([base({ clipId: 'a' }), base({ clipId: 'b', startFrame: 20 })], motionsById)).toEqual([]);
    expect(
      detectMotionConflicts(
        [base({ clipId: 'a' }), base({ clipId: 'b', characterInstanceId: 'c2', motionId: 'wave' })],
        motionsById,
      ),
    ).toEqual([]);
  });

  it('引用不存在的动作报 clip_resource_missing', () => {
    const conflicts = detectMotionConflicts([base({ clipId: 'a', motionId: 'ghost' })], motionsById);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].code).toBe('clip_resource_missing');
    expect(conflicts[0].clipIds).toEqual(['a']);
  });

  it('motionCompatibleWithRig 校验全部关键帧目标', () => {
    const bone = { boneId: 'arm', name: '手臂', parentId: null, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
    const layer = { layerId: 'body', name: '身体', file: 'files/body.png', width: 10, height: 10, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, boneId: null, zIndex: 0, visible: true, mouthSlot: null };
    const rig = { bones: [bone], layers: [layer] };
    expect(motionCompatibleWithRig(motion, rig)).toEqual({ ok: true, missingTargets: [] });
    const result = motionCompatibleWithRig(
      { keyframes: [{ frame: 0, targetType: 'bone', targetId: 'ghost', property: 'rotation', value: 0, easing: 'linear' }] },
      rig,
    );
    expect(result).toEqual({ ok: false, missingTargets: ['bone:ghost'] });
  });
});
