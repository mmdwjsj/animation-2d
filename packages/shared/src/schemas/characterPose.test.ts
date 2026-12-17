import { describe, expect, it } from 'vitest';
import {
  BUILTIN_POSE_CATEGORY_IDS,
  DEFAULT_POSE_CATEGORIES,
  POSE_TECHNICAL_LIMIT,
  availablePoses,
  characterPoseConfigSchema,
  createDefaultPoseConfig,
  findPose,
  missingPoseAssets,
  normalizePoseId,
  poseIdFromPosture,
  sortedPoses,
} from './characterPose';
import {
  characterEditorDescriptorSchema,
  poseConfigOf,
  withSyncedPoses,
  type CharacterEditorDescriptor,
} from './characterEditor';

function makePose(id: string, categoryId = 'standing', extra: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    categoryId,
    enabled: true,
    sortOrder: 0,
    anchor: { x: 10, y: 20 },
    assets: { fullImage: '', layers: {} },
    ...extra,
  };
}

function baseDescriptor(): CharacterEditorDescriptor {
  return characterEditorDescriptorSchema.parse({
    id: 'char-test',
    name: '测试人物',
    mode: 'full_image',
    version: 0,
    scale: 1,
    description: '',
    anchor: { x: 0.5, y: 1 },
    fullImage: { standing: null, sitting: null },
    layered: {
      standing: emptyPosture(),
      sitting: emptyPosture(),
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

function emptyPosture() {
  return {
    size: { width: 360, height: 600 },
    anchor: { x: 180, y: 600 },
    anchorLabel: '脚底中心',
    layers: [
      { role: 'body', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 0, visible: true, scale: 1 },
      { role: 'head', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 1, visible: true, scale: 1 },
      { role: 'eyes', variant: 'open', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 2, visible: true, scale: 1 },
      { role: 'eyes', variant: 'closed', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 3, visible: true, scale: 1 },
      { role: 'mouth', variant: 'closed', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 4, visible: true, scale: 1 },
      { role: 'mouth', variant: 'open_small', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 5, visible: true, scale: 1 },
      { role: 'mouth', variant: 'open_large', file: '', box: { x: 0, y: 0, width: 360, height: 600 }, zIndex: 6, visible: true, scale: 1 },
    ],
  };
}

describe('V1.2.1 姿态数据契约', () => {
  it('六大基础类别是默认模板数据，不是封闭枚举', () => {
    expect(DEFAULT_POSE_CATEGORIES).toHaveLength(6);
    expect(BUILTIN_POSE_CATEGORY_IDS).toEqual([
      'standing', 'sitting', 'crouching', 'kneeling', 'lying', 'bending_leaning',
    ]);
    expect(DEFAULT_POSE_CATEGORIES.every((item) => item.builtin)).toBe(true);
    const config = createDefaultPoseConfig();
    expect(config.poses.map((pose) => pose.id)).toEqual(['standing', 'sitting']);
    expect(config.defaultPoseId).toBe('standing');
  });

  it('姿态数量可动态扩展，不受 2 种 / 6 种限制', () => {
    const config = createDefaultPoseConfig();
    const custom = { id: 'acrobatic', name: '杂技类', description: '', builtin: false, sortOrder: 6 };
    const poses = [
      ...config.poses,
      ...Array.from({ length: 12 }, (_, index) => makePose(`custom_pose_${index + 1}`, index % 2 ? 'crouching' : 'acrobatic')),
    ];
    const parsed = characterPoseConfigSchema.parse({
      categories: [...config.categories, custom],
      poses,
      defaultPoseId: 'standing',
    });
    expect(parsed.poses).toHaveLength(14);
    expect(parsed.categories.find((item) => item.id === 'acrobatic')?.name).toBe('杂技类');
    expect(sortedPoses(parsed)).toHaveLength(14);
  });

  it('只限制技术安全上限，并拒绝重复 ID / 悬空类别 / 破坏默认类别', () => {
    const config = createDefaultPoseConfig();
    expect(() => characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: Array.from({ length: POSE_TECHNICAL_LIMIT + 1 }, (_, i) => makePose(`p${i}`)),
      defaultPoseId: null,
    })).toThrow(/技术安全上限/);
    expect(() => characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: [makePose('dup'), makePose('dup')],
      defaultPoseId: null,
    })).toThrow(/姿态 ID 重复/);
    expect(() => characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: [makePose('p', 'unknown_category')],
      defaultPoseId: null,
    })).toThrow(/不存在的类别/);
    expect(() => characterPoseConfigSchema.parse({
      categories: config.categories.filter((item) => item.id !== 'lying'),
      poses: [],
      defaultPoseId: null,
    })).toThrow(/六大默认姿态类别/);
    expect(() => characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: [makePose('p')],
      defaultPoseId: 'missing',
    })).toThrow(/默认姿态/);
  });

  it('姿态 ID 稳定、旧别名精确匹配，未知姿态绝不静默回退', () => {
    const config = createDefaultPoseConfig();
    const withCustom = characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: [...config.poses, makePose('crouching_observe', 'crouching', { name: '蹲下观察' })],
      defaultPoseId: 'standing',
    });
    expect(normalizePoseId('crouching_observe', withCustom)).toBe('crouching_observe');
    expect(normalizePoseId('蹲下观察', withCustom)).toBe('crouching_observe');
    expect(normalizePoseId('站着', withCustom)).toBe('standing');
    expect(normalizePoseId('站立', withCustom)).toBe('standing');
    expect(normalizePoseId('坐着', withCustom)).toBe('sitting');
    expect(normalizePoseId('坐姿', withCustom)).toBe('sitting');
    expect(normalizePoseId('不存在的姿态', withCustom)).toBeNull();
    expect(normalizePoseId('  ', withCustom)).toBeNull();
    expect(poseIdFromPosture('standing', config)).toBe('standing');
    expect(poseIdFromPosture('sitting', config)).toBe('sitting');
    expect(findPose(config, 'sitting')?.categoryId).toBe('sitting');
    expect(findPose(config, 'nope')).toBeNull();
  });

  it('可用姿态与缺失检查定位到具体素材节点', () => {
    const config = createDefaultPoseConfig();
    const ready = characterPoseConfigSchema.parse({
      categories: config.categories,
      poses: config.poses.map((pose) =>
        pose.id === 'standing'
          ? { ...pose, assets: { fullImage: 'standing.png', layers: { body: 'standing/body.png' } } }
          : pose,
      ),
      defaultPoseId: 'standing',
    });
    expect(availablePoses(ready, 'full_image').map((p) => p.id)).toEqual(['standing']);
    expect(availablePoses(ready, 'layered').map((p) => p.id)).toEqual(['standing']);
    const missing = missingPoseAssets(ready, 'full_image');
    expect(missing).toEqual([{ poseId: 'sitting', node: 'fullImage', label: '坐着 · 完整人物图片' }]);
    expect(missingPoseAssets(ready, 'layered').some((item) => item.poseId === 'sitting' && item.node === 'body')).toBe(true);
  });
});

describe('V1.2.1 阶段一：旧描述符兼容迁移', () => {
  it('旧描述符自动派生 standing / sitting 两个姿态并投影真实素材节点', () => {
    const legacy = baseDescriptor();
    legacy.fullImage.standing = { file: 'standing.png', width: 320, height: 480 };
    legacy.layered.standing.layers[0].file = 'standing/body.png';
    legacy.layered.sitting.layers[2].file = 'sitting/eyes_open.png';
    const synced = withSyncedPoses(legacy);
    expect(synced.poses.map((pose) => pose.id)).toEqual(['standing', 'sitting']);
    expect(synced.poseCategories).toHaveLength(6);
    expect(synced.defaultPoseId).toBe('standing');
    const standing = synced.poses.find((pose) => pose.id === 'standing');
    expect(standing?.assets.fullImage).toBe('standing.png');
    expect(standing?.assets.layers.body).toBe('standing/body.png');
    expect(standing?.assets.layers['eyes:open']).toBe('');
    expect(standing?.defaultSize).toEqual({ width: 320, height: 480 });
    const sitting = synced.poses.find((pose) => pose.id === 'sitting');
    expect(sitting?.assets.layers['eyes:open']).toBe('sitting/eyes_open.png');
    // 兼容视图不被修改，旧素材文件不丢失。
    expect(synced.fullImage.standing?.file).toBe('standing.png');
    expect(synced.layered.standing.layers[0].file).toBe('standing/body.png');
    expect(poseConfigOf(legacy).poses).toHaveLength(2);
  });

  it('自定义姿态与自定义类别在同步后保留，默认类别不被破坏', () => {
    const descriptor = baseDescriptor();
    descriptor.poses = [
      ...createDefaultPoseConfig().poses,
      {
        id: 'waving', name: '举手', categoryId: 'custom_cat', description: '',
        enabled: false, sortOrder: 9,
        anchor: { x: 100, y: 200 }, anchorLabel: '自定义',
        assets: { fullImage: 'waving.png', layers: {}, layerGeometry: {} },
      },
    ];
    descriptor.poseCategories = [
      ...DEFAULT_POSE_CATEGORIES.slice(0, 3),
      { id: 'custom_cat', name: '自定义类', description: '', builtin: false, sortOrder: 9 },
    ];
    descriptor.defaultPoseId = 'sitting';
    const synced = withSyncedPoses(descriptor);
    expect(synced.poseCategories).toHaveLength(7);
    expect(BUILTIN_POSE_CATEGORY_IDS.every((id) => synced.poseCategories.some((item) => item.id === id))).toBe(true);
    expect(synced.poseCategories.find((item) => item.id === 'custom_cat')?.name).toBe('自定义类');
    expect(synced.poses.find((pose) => pose.id === 'waving')?.assets.fullImage).toBe('waving.png');
    expect(synced.poses.find((pose) => pose.id === 'waving')?.enabled).toBe(false);
    expect(synced.defaultPoseId).toBe('sitting');
  });

  it('同步幂等，重复执行不新增姿态也不改动素材', () => {
    const descriptor = baseDescriptor();
    const once = withSyncedPoses(descriptor);
    const twice = withSyncedPoses(once);
    expect(twice.poses).toEqual(once.poses);
    expect(twice.poseCategories).toEqual(once.poseCategories);
    expect(twice.defaultPoseId).toBe(once.defaultPoseId);
  });
});
