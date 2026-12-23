import { describe, expect, it } from 'vitest';
import { RIG_BONE_TEMPLATE_IDS, buildRigBoneTemplate } from './rigTemplate';
import { rigBoneSchema, type RigBone } from './schemas/characterAsset';

const base = { width: 600, height: 1000, anchorX: 300, anchorY: 1000 };

describe('buildRigBoneTemplate 常用骨骼模板', () => {
  it('空骨骼时补齐完整模板并保持合法父子关系', () => {
    const bones = buildRigBoneTemplate(base, []);
    expect(bones.map((bone) => bone.boneId)).toEqual([...RIG_BONE_TEMPLATE_IDS]);
    expect(bones.every((bone) => rigBoneSchema.safeParse(bone).success)).toBe(true);
    const byId = new Map(bones.map((bone) => [bone.boneId, bone]));
    expect(byId.get('root')?.parentId).toBeNull();
    expect(byId.get('torso')?.parentId).toBe('root');
    expect(byId.get('left_forearm')?.parentId).toBe('left_upper_arm');
    expect(byId.get('right_foot')?.parentId).toBe('right_lower_leg');
    const ids = new Set(bones.map((bone) => bone.boneId));
    for (const bone of bones) {
      if (bone.parentId !== null) expect(ids.has(bone.parentId)).toBe(true);
    }
  });

  it('只补充缺失骨骼，不覆盖已有骨骼', () => {
    const existing: RigBone[] = [
      { boneId: 'root', name: '自定义根', parentId: null, x: 10, y: 20, rotation: 5, scaleX: 1, scaleY: 1 },
      { boneId: 'torso', name: '自定义躯干', parentId: 'root', x: 0, y: -200, rotation: 0, scaleX: 1, scaleY: 1 },
    ];
    const added = buildRigBoneTemplate(base, existing);
    expect(added.some((bone) => bone.boneId === 'root' || bone.boneId === 'torso')).toBe(false);
    expect(added).toHaveLength(RIG_BONE_TEMPLATE_IDS.length - 2);
    expect(added.find((bone) => bone.boneId === 'head')?.parentId).toBe('neck');
  });

  it('已有躯干但缺少 root 时新增 root，缺失父级置空', () => {
    const existing: RigBone[] = [
      { boneId: 'torso', name: '躯干', parentId: 'root', x: 0, y: -260, rotation: 0, scaleX: 1, scaleY: 1 },
    ];
    const added = buildRigBoneTemplate(base, existing);
    expect(added.find((bone) => bone.boneId === 'root')?.parentId).toBeNull();
    expect(added.find((bone) => bone.boneId === 'torso')).toBeUndefined();
  });
});
