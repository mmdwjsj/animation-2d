import { describe, expect, it } from 'vitest';
import type { RigMotion, RigMotionKeyframe } from '@animation/shared';
import {
  analyzeMotionTargets,
  motionTargetKey,
  remapMotionForRig,
  type MotionTargetRig,
} from './motionCopy';

function keyframe(partial: Partial<RigMotionKeyframe> & { targetId: string }): RigMotionKeyframe {
  return {
    frame: 0,
    targetType: 'bone',
    property: 'rotation',
    value: 0,
    easing: 'linear',
    ...partial,
  };
}

function makeMotion(partial: Partial<RigMotion> = {}): RigMotion {
  return {
    motionId: 'motion_1',
    name: '挥手',
    description: '示例动作',
    enabled: true,
    sortOrder: 1,
    durationFrames: 30,
    loop: false,
    startPoseId: null,
    endPoseId: null,
    keyframes: [],
    semantics: [],
    ...partial,
  };
}

const targetRig: MotionTargetRig = {
  bones: [
    { boneId: 'root', name: '根' },
    { boneId: 'arm', name: '手臂' },
    { boneId: 'other_arm', name: '手臂' },
  ],
  layers: [
    { layerId: 'body', name: '身体' },
    { layerId: 'face', name: '脸' },
  ],
  poses: [{ poseId: 'stand' }],
};

describe('analyzeMotionTargets', () => {
  it('按目标轨道聚合关键帧数与通道，exactMatch 只按类型 + ID 判断', () => {
    const motion = makeMotion({
      keyframes: [
        keyframe({ targetId: 'arm', property: 'rotation' }),
        keyframe({ targetId: 'arm', property: 'rotation', frame: 10, value: 30 }),
        keyframe({ targetId: 'arm', property: 'x' }),
        keyframe({ targetId: 'ghost_arm', property: 'rotation' }),
        keyframe({ targetType: 'layer', targetId: 'body', property: 'opacity', value: 1 }),
        keyframe({ targetType: 'layer', targetId: 'face', property: 'opacity', value: 1 }),
      ],
    });
    const summaries = analyzeMotionTargets(motion, targetRig);
    expect(summaries.map((item) => item.key)).toEqual([
      'bone:arm',
      'bone:ghost_arm',
      'layer:body',
      'layer:face',
    ]);
    const arm = summaries[0]!;
    expect(arm.keyframeCount).toBe(3);
    expect(arm.channels).toEqual(['rotation', 'x']);
    expect(arm.exactMatch).toBe(true);
    expect(summaries.find((item) => item.key === 'bone:ghost_arm')!.exactMatch).toBe(false);
    expect(summaries.find((item) => item.key === 'layer:face')!.exactMatch).toBe(true);
  });

  it('目标人物存在同名但不同 ID 的骨骼时不算精确匹配', () => {
    const summary = analyzeMotionTargets(
      makeMotion({ keyframes: [keyframe({ targetId: 'arm', property: 'rotation' })] }),
      { bones: [{ boneId: 'arm_copy', name: 'arm' }], layers: [] },
    );
    expect(summary[0]!.exactMatch).toBe(false);
  });
});

describe('remapMotionForRig', () => {
  it('精确匹配的目标直接保留，缺失目标未处理时报告 unresolved 且不按名称自动映射', () => {
    const motion = makeMotion({
      keyframes: [
        keyframe({ targetId: 'arm', property: 'rotation', value: 15 }),
        keyframe({ targetId: 'ghost_arm', property: 'rotation', value: 30 }),
        keyframe({ targetType: 'layer', targetId: 'body', property: 'opacity', value: 0.5 }),
      ],
    });
    const result = remapMotionForRig({
      motion,
      targetRig,
      mapping: {},
      newMotionId: 'motion_2',
      sortOrder: 5,
    });
    expect(result.unresolvedTargets).toEqual([
      { key: 'bone:ghost_arm', targetType: 'bone', targetId: 'ghost_arm', keyframeCount: 1 },
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.motion.motionId).toBe('motion_2');
    expect(result.motion.sortOrder).toBe(5);
    expect(result.motion.keyframes.map((item) => item.targetId)).toEqual(['arm', 'body']);
  });

  it('显式映射可改绑到目标骨骼/图层，null 表示移除轨道，无效或类型不符视为未处理', () => {
    const motion = makeMotion({
      keyframes: [
        keyframe({ targetId: 'arm', property: 'rotation', value: 10 }),
        keyframe({ targetId: 'ghost_arm', property: 'rotation', value: 20 }),
        keyframe({ targetType: 'layer', targetId: 'ghost_layer', property: 'opacity', value: 1 }),
      ],
    });
    const mapped = remapMotionForRig({
      motion,
      targetRig,
      mapping: { 'bone:arm': 'arm', 'bone:ghost_arm': 'other_arm', 'layer:ghost_layer': 'face' },
      newMotionId: 'motion_3',
      sortOrder: 1,
    });
    expect(mapped.unresolvedTargets).toEqual([]);
    expect(mapped.motion.keyframes.map((item) => `${item.targetType}:${item.targetId}`)).toEqual([
      'bone:arm',
      'bone:other_arm',
      'layer:face',
    ]);
    expect(mapped.targets.find((item) => item.key === 'bone:ghost_arm')).toMatchObject({
      status: 'mapped',
      mappedTo: 'other_arm',
    });

    const removed = remapMotionForRig({
      motion,
      targetRig,
      mapping: { 'bone:arm': 'arm', 'bone:ghost_arm': null, 'layer:ghost_layer': null },
      newMotionId: 'motion_4',
      sortOrder: 1,
    });
    expect(removed.unresolvedTargets).toEqual([]);
    expect(removed.motion.keyframes.map((item) => item.targetId)).toEqual(['arm']);

    const invalid = remapMotionForRig({
      motion,
      targetRig,
      mapping: { 'bone:arm': 'arm', 'bone:ghost_arm': 'body', 'layer:ghost_layer': 'nope' },
      newMotionId: 'motion_5',
      sortOrder: 1,
    });
    expect(invalid.unresolvedTargets.map((item) => item.key)).toEqual(['bone:ghost_arm', 'layer:ghost_layer']);
  });

  it('多个源轨道映射到同一目标同一属性时报告冲突，不同属性不冲突', () => {
    const motion = makeMotion({
      keyframes: [
        keyframe({ targetId: 'arm', property: 'rotation', value: 10 }),
        keyframe({ targetId: 'ghost_arm', property: 'rotation', value: 20 }),
      ],
    });
    const conflict = remapMotionForRig({
      motion,
      targetRig,
      mapping: { 'bone:ghost_arm': 'other_arm' },
      newMotionId: 'motion_6',
      sortOrder: 1,
    });
    // exactMatch 的 arm 固定映射到 arm，不会与 other_arm 冲突
    expect(conflict.conflicts).toEqual([]);

    const sameTarget = remapMotionForRig({
      motion: makeMotion({
        keyframes: [
          keyframe({ targetId: 'ghost_a', property: 'rotation', value: 10 }),
          keyframe({ targetId: 'ghost_b', property: 'rotation', value: 20 }),
        ],
      }),
      targetRig,
      mapping: { 'bone:ghost_a': 'arm', 'bone:ghost_b': 'arm' },
      newMotionId: 'motion_7',
      sortOrder: 1,
    });
    expect(sameTarget.conflicts).toEqual([{ targetType: 'bone', targetId: 'arm', channels: ['rotation'] }]);

    const differentProps = remapMotionForRig({
      motion: makeMotion({
        keyframes: [
          keyframe({ targetId: 'ghost_a', property: 'rotation', value: 10 }),
          keyframe({ targetId: 'ghost_b', property: 'x', value: 20 }),
        ],
      }),
      targetRig,
      mapping: { 'bone:ghost_a': 'arm', 'bone:ghost_b': 'arm' },
      newMotionId: 'motion_8',
      sortOrder: 1,
    });
    expect(differentProps.conflicts).toEqual([]);
  });

  it('目标不存在起止姿态时清空并记录，存在时保留', () => {
    const motion = makeMotion({
      startPoseId: 'stand',
      endPoseId: 'wave_end',
      keyframes: [keyframe({ targetId: 'arm', property: 'rotation' })],
    });
    const result = remapMotionForRig({
      motion,
      targetRig,
      mapping: {},
      newMotionId: 'motion_9',
      sortOrder: 1,
    });
    expect(result.motion.startPoseId).toBe('stand');
    expect(result.motion.endPoseId).toBeNull();
    expect(result.clearedPoseRefs).toEqual(['endPoseId']);
  });

  it('保留时长/循环/语义/说明等元数据并应用新名称', () => {
    const motion = makeMotion({
      durationFrames: 45,
      loop: true,
      description: '保留说明',
      semantics: ['wave'],
      startPoseId: 'stand',
      endPoseId: null,
    });
    const result = remapMotionForRig({
      motion,
      targetRig,
      mapping: {},
      newMotionId: 'motion_10',
      name: '挥手（复制）',
      sortOrder: 7,
    });
    expect(result.motion).toMatchObject({
      motionId: 'motion_10',
      name: '挥手（复制）',
      sortOrder: 7,
      durationFrames: 45,
      loop: true,
      description: '保留说明',
      semantics: ['wave'],
    });
    expect(motionTargetKey('layer', 'face')).toBe('layer:face');
  });
});
