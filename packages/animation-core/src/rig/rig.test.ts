import { describe, expect, it } from 'vitest';
import { applyMatrix, isFiniteMatrix } from '../math/affine';
import {
  computeBoneWorldMatrices,
  computeRestBoneWorldMatrices,
  resolveBoneLocals,
  resolveRigLayers,
  validateBoneTree,
  validateMotionTargets,
  validateRigProfile,
} from './rig';

// 结构类型（与 shared 推断类型对齐）
interface BoneInput {
  boneId: string;
  name?: string;
  parentId: string | null;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}
interface LayerInput {
  layerId: string;
  name?: string;
  file: string;
  width: number;
  height: number;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  boneId: string | null;
  zIndex: number;
  visible: boolean;
  role?: string;
  mouthSlot: 'closed' | 'open_small' | 'open_large' | null;
}
interface MotionInput {
  motionId: string;
  name?: string;
  enabled?: boolean;
  durationFrames: number;
  loop: boolean;
  startPoseId?: string | null;
  endPoseId?: string | null;
  keyframes: Array<{ frame: number; targetType: 'bone' | 'layer'; targetId: string; property: string; value: number; easing: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' }>;
}

const root: BoneInput = { boneId: 'root', name: '根', parentId: null, x: 100, y: 500, rotation: 0, scaleX: 1, scaleY: 1 };
const arm: BoneInput = { boneId: 'arm', name: '手臂', parentId: 'root', x: 50, y: 0, rotation: 90, scaleX: 1, scaleY: 1 };

function layer(partial: Partial<LayerInput> & { layerId: string }): LayerInput {
  return {
    file: `files/${partial.layerId}.png`,
    width: 200,
    height: 400,
    x: 300,
    y: 700,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    boneId: null,
    zIndex: 1,
    visible: true,
    mouthSlot: null,
    ...partial,
  };
}

describe('rig 骨骼世界矩阵', () => {
  it('子骨骼世界矩阵 = 父世界 × 自身局部 TRS', () => {
    const locals = resolveBoneLocals([root, arm]);
    const world = computeBoneWorldMatrices([root, arm], locals);
    const armWorld = world.get('arm')!;
    // 骨骼局部点 (1,0)：arm(T(50,0)·R90) → (50,1)；root(T(100,500)) → (150,501)
    const p = applyMatrix(armWorld, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(150, 5);
    expect(p.y).toBeCloseTo(501, 5);
  });

  it('RigPose 覆盖骨骼局部变换，未命中骨架上报告错误', () => {
    const issues: Parameters<typeof resolveBoneLocals>[3] = [];
    const locals = resolveBoneLocals(
      [root, arm],
      { poseId: 'p', name: '姿态', overrides: [{ boneId: 'arm', rotation: 0 }, { boneId: 'ghost', rotation: 45 }], layerVisibility: {} },
      null,
      issues,
    );
    expect(locals.get('arm')!.rotation).toBe(0);
    const world = computeBoneWorldMatrices([root, arm], locals);
    const p = applyMatrix(world.get('arm')!, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(151, 5);
    expect(p.y).toBeCloseTo(500, 5);
    expect(issues.some((item) => item.code === 'rig_pose_bone_missing' && item.targetId === 'ghost')).toBe(true);
  });

  it('骨骼动作值按通道覆盖局部变换', () => {
    const locals = resolveBoneLocals([root, arm], null, { 'bone:arm:rotation': 180, 'layer:x:1': 99 });
    expect(locals.get('arm')!.rotation).toBe(180);
    const world = computeBoneWorldMatrices([root, arm], locals);
    const p = applyMatrix(world.get('arm')!, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(149, 5);
    expect(p.y).toBeCloseTo(500, 5);
  });

  it('validateBoneTree 报告重复 ID、悬空父骨骼与循环依赖', () => {
    const missingParent = validateBoneTree([{ ...root, parentId: 'nope' }]);
    expect(missingParent.map((item) => item.code)).toContain('rig_bone_missing');

    const cycle = validateBoneTree([
      { ...root, boneId: 'a', parentId: 'b' },
      { ...root, boneId: 'b', parentId: 'a' },
    ]);
    expect(cycle.some((item) => item.code === 'rig_bone_cycle')).toBe(true);

    const duplicate = validateBoneTree([root, { ...root }]);
    expect(duplicate.some((item) => item.code === 'rig_bone_missing' && item.message.includes('重复'))).toBe(true);
  });

  it('成环或父骨骼缺失时矩阵仍有限，不死循环', () => {
    const bones = [
      { ...root, boneId: 'a', parentId: 'b' },
      { ...root, boneId: 'b', parentId: 'a' },
      { ...root, boneId: 'c', parentId: 'missing' },
    ];
    const world = computeBoneWorldMatrices(bones, resolveBoneLocals(bones));
    for (const matrix of world.values()) expect(isFiniteMatrix(matrix)).toBe(true);
  });
});

describe('resolveRigLayers 图层绑定与渲染状态', () => {
  it('rest 状态下绑定骨骼的图层与直接摆放一致（rigMatrix = rest 位置）', () => {
    const layers = [layer({ layerId: 'body', boneId: 'root', x: 300, y: 700, width: 200, height: 400 })];
    const result = resolveRigLayers({ bones: [root], layers });
    expect(result.issues).toEqual([]);
    const body = result.layers[0];
    // 图层左上角 = 中心 − (w/2, h/2) = (300−100, 700−200) = (200, 500)
    expect(body.rigMatrix.tx).toBeCloseTo(200, 5);
    expect(body.rigMatrix.ty).toBeCloseTo(500, 5);
    expect(body.visible).toBe(true);
    expect(body.opacity).toBe(1);
  });

  it('骨骼运动后绑定图层随骨骼刚性变换，未绑定图层保持静态', () => {
    const layers = [
      layer({ layerId: 'body', boneId: 'root', x: 300, y: 700 }),
      layer({ layerId: 'static', boneId: null, x: 300, y: 700 }),
    ];
    const pose = { poseId: 'p', name: '姿态', overrides: [{ boneId: 'root', x: 140, y: 500 }], layerVisibility: {} };
    const result = resolveRigLayers({ bones: [root], layers, pose });
    const body = result.layers.find((item) => item.layerId === 'body')!;
    const still = result.layers.find((item) => item.layerId === 'static')!;
    expect(body.rigMatrix.tx).toBeCloseTo(240, 5); // 200 + 40
    expect(body.rigMatrix.ty).toBeCloseTo(500, 5);
    expect(still.rigMatrix.tx).toBeCloseTo(200, 5);
  });

  it('图层动作通道覆盖 x/y/rotation 与 opacity；嘴型槽位与姿态可见性筛选', () => {
    const layers = [
      layer({ layerId: 'body', boneId: null, x: 300, y: 700 }),
      layer({ layerId: 'mouth', boneId: null, mouthSlot: 'open_small', zIndex: 5 }),
      layer({ layerId: 'hidden', boneId: null }),
    ];
    const pose = { poseId: 'p', name: '姿态', overrides: [], layerVisibility: { hidden: false } };
    const result = resolveRigLayers({
      bones: [root],
      layers,
      pose,
      mouthState: 'open_small',
      motionValues: { 'layer:body:x': 350, 'layer:body:opacity': 0.5 },
    });
    const body = result.layers.find((item) => item.layerId === 'body')!;
    expect(body.rigMatrix.tx).toBeCloseTo(250, 5);
    expect(body.opacity).toBe(0.5);
    expect(result.layers.find((item) => item.layerId === 'mouth')!.visible).toBe(true);
    expect(result.layers.find((item) => item.layerId === 'hidden')!.visible).toBe(false);
    const closed = resolveRigLayers({ bones: [root], layers, mouthState: 'closed' });
    expect(closed.layers.find((item) => item.layerId === 'mouth')!.visible).toBe(false);
  });

  it('绑定不存在的骨骼报告 rig_layer_binding_invalid', () => {
    const result = resolveRigLayers({ bones: [root], layers: [layer({ layerId: 'body', boneId: 'ghost' })] });
    expect(result.issues.some((item) => item.code === 'rig_layer_binding_invalid' && item.targetId === 'body')).toBe(true);
  });

  it('computeRestBoneWorldMatrices 忽略姿态', () => {
    const rest = computeRestBoneWorldMatrices([root, arm]);
    const p = applyMatrix(rest.get('root')!, { x: 0, y: 0 });
    expect(p.x).toBeCloseTo(100, 6);
    expect(p.y).toBeCloseTo(500, 6);
  });
});

describe('validateMotionTargets 动作目标校验', () => {
  it('缺失骨骼/图层目标逐条去重上报', () => {
    const motion: MotionInput = {
      motionId: 'm1',
      name: '挥手',
      durationFrames: 10,
      loop: false,
      keyframes: [
        { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
        { frame: 5, targetType: 'bone', targetId: 'ghostBone', property: 'rotation', value: 30, easing: 'linear' },
        { frame: 8, targetType: 'bone', targetId: 'ghostBone', property: 'x', value: 10, easing: 'linear' },
        { frame: 10, targetType: 'layer', targetId: 'ghostLayer', property: 'opacity', value: 0.5, easing: 'linear' },
      ],
    };
    const issues = validateMotionTargets({
      motion,
      bones: [root, arm],
      layers: [layer({ layerId: 'body' })],
      clipId: 'clip1',
    });
    expect(issues.map((item) => item.targetId).sort()).toEqual(['ghostBone', 'ghostLayer']);
    expect(issues.every((item) => item.code === 'rig_motion_target_missing' && item.clipId === 'clip1')).toBe(true);
  });
});

describe('validateRigProfile 实时校验汇总', () => {
  it('同时报告循环依赖、无效图层绑定、姿态缺失骨骼与动作缺失目标', () => {
    const cyclic: BoneInput[] = [
      { boneId: 'a', parentId: 'b', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      { boneId: 'b', parentId: 'a', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    ];
    const issues = validateRigProfile({
      bones: cyclic,
      layers: [layer({ layerId: 'body', boneId: 'ghostBone' })],
      poses: [{ poseId: 'p1', name: '姿态', overrides: [{ boneId: 'ghostPoseBone', rotation: 10 }], layerVisibility: {} }],
      motions: [
        {
          motionId: 'm1',
          name: '动作',
          keyframes: [{ frame: 0, targetType: 'bone', targetId: 'ghostMotionBone', property: 'rotation', value: 0, easing: 'linear' }],
        },
      ],
    });
    expect(issues.some((item) => item.code === 'rig_bone_cycle')).toBe(true);
    expect(issues.some((item) => item.code === 'rig_layer_binding_invalid' && item.targetId === 'body')).toBe(true);
    expect(issues.some((item) => item.code === 'rig_pose_bone_missing' && item.targetId === 'ghostPoseBone')).toBe(true);
    expect(issues.some((item) => item.code === 'rig_motion_target_missing' && item.targetId === 'ghostMotionBone')).toBe(true);
  });

  it('合法 rig 无任何问题', () => {
    const issues = validateRigProfile({
      bones: [root, arm],
      layers: [layer({ layerId: 'body', boneId: 'arm' })],
      poses: [{ poseId: 'p1', name: '姿态', overrides: [{ boneId: 'arm', rotation: 10 }], layerVisibility: {} }],
      motions: [
        {
          motionId: 'm1',
          name: '动作',
          keyframes: [{ frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' }],
        },
      ],
    });
    expect(issues).toEqual([]);
  });
});
