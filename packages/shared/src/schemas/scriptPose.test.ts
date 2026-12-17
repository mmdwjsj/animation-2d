import { describe, expect, it } from 'vitest';
import {
  characterEditorDescriptorSchema,
  createEmptyLayeredPosture,
  withSyncedPoses,
  type CharacterEditorDescriptor,
} from './characterEditor';
import { createDefaultPoseCategories } from './characterPose';
import {
  defaultScriptPose,
  poseOptionsHint,
  postureOfPoseId,
  resolveScriptPose,
  scriptAvailablePoses,
  scriptPoseCatalogEntryOf,
  type ScriptPoseCatalogEntry,
} from './scriptPose';

/** 由真实人物描述符结构构造目录条目，验证纯函数依赖的是磁盘上的同一套数据契约。 */
function entryOf(
  poses: Array<Record<string, unknown> & { id: string; name: string }>,
  defaultPoseId: string | null = null,
): ScriptPoseCatalogEntry {
  const descriptor: CharacterEditorDescriptor = withSyncedPoses(
    characterEditorDescriptorSchema.parse({
      id: 'char-pose-script',
      name: '老王',
      mode: 'full_image',
      anchor: { x: 0.5, y: 1 },
      fullImage: {},
      layered: {
        standing: createEmptyLayeredPosture(),
        sitting: createEmptyLayeredPosture(),
      },
      poses: poses.map((pose, index) => ({
        categoryId: 'standing',
        enabled: true,
        sortOrder: index,
        anchor: { x: 180, y: 600 },
        anchorLabel: '脚底中心',
        assets: { fullImage: 'poses/x/full.png', layers: {} },
        ...pose,
      })),
      poseCategories: createDefaultPoseCategories(),
      defaultPoseId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
  );
  return scriptPoseCatalogEntryOf(descriptor);
}

const BASE_POSES = [
  { id: 'standing', name: '自然站立' },
  { id: 'sitting', name: '正常坐姿' },
  { id: 'crouch_observe', name: '蹲下观察' },
];

describe('V1.2.1 阶段七 · 剧本姿态目录契约（PRD 6.5.9）', () => {
  it(' descriptors 生成的目录含全部姿态，素材齐备者可用', () => {
    const entry = entryOf(BASE_POSES, 'standing');
    expect(entry.assetId).toBe('char-pose-script');
    expect(entry.options.map((option) => option.poseId)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
    ]);
    expect(scriptAvailablePoses(entry).map((option) => option.poseId)).toEqual(BASE_POSES.map((p) => p.id));
    expect(entry.options.find((option) => option.poseId === 'standing')?.isDefault).toBe(true);
  });

  it('姿态显示名称、稳定 ID、旧别名都能精确匹配，且不猜测', () => {
    const entry = entryOf(BASE_POSES, 'standing');
    expect(resolveScriptPose('自然站立', '老王', entry)).toMatchObject({ ok: true, poseId: 'standing' });
    expect(resolveScriptPose('crouch_observe', '老王', entry)).toMatchObject({ ok: true, poseId: 'crouch_observe' });
    expect(resolveScriptPose('站着', '老王', entry)).toMatchObject({ ok: true, poseId: 'standing' });
    expect(resolveScriptPose('坐姿', '老王', entry)).toMatchObject({ ok: true, poseId: 'sitting' });
    expect(resolveScriptPose(' 蹲下观察 ', '老王', entry)).toMatchObject({ ok: true, poseId: 'crouch_observe' });
    expect(resolveScriptPose('自然站', '老王', entry).failure).toBe('unknown');
  });

  it('未知姿态报错并给出该人物可用姿态列表，不静默回退', () => {
    const entry = entryOf(BASE_POSES, 'standing');
    const resolved = resolveScriptPose('躺着', '老王', entry);
    expect(resolved.ok).toBe(false);
    expect(resolved.poseId).toBeNull();
    expect(resolved.failure).toBe('unknown');
    expect(resolved.message).toContain('躺着');
    expect(resolved.message).toContain('自然站立（standing）');
    expect(resolved.message).toContain('蹲下观察（crouch_observe）');
    expect(resolved.message!.length).toBeLessThanOrEqual(300);
  });

  it('停用 / 素材缺失的姿态也报错并注明原因', () => {
    const entry = entryOf(
      [
        ...BASE_POSES,
        { id: 'kneel', name: '单膝跪地', enabled: false },
        { id: 'lie', name: '侧躺', assets: { fullImage: '', layers: {} } },
      ],
      'standing',
    );
    expect(resolveScriptPose('单膝跪地', '老王', entry)).toMatchObject({ ok: false, failure: 'disabled' });
    expect(resolveScriptPose('kneel', '老王', entry).message).toContain('已停用');
    expect(resolveScriptPose('侧躺', '老王', entry)).toMatchObject({ ok: false, failure: 'missing' });
    expect(resolveScriptPose('lie', '老王', entry).message).toContain('素材缺失');
    expect(scriptAvailablePoses(entry)).toHaveLength(3);
  });

  it('默认姿态优先；无默认时取第一个可用姿态并给出明确提示', () => {
    const withDefault = entryOf(BASE_POSES, 'sitting');
    expect(defaultScriptPose('老王', withDefault)).toMatchObject({
      poseId: 'sitting',
      source: 'default',
      message: null,
    });
    const noDefault = entryOf(BASE_POSES, null);
    // withSyncedPoses 会补一个默认姿态，这里显式构造真正没有默认配置的目录。
    const entry: ScriptPoseCatalogEntry = {
      ...noDefault,
      config: { ...noDefault.config, defaultPoseId: null },
      options: noDefault.options.map((option) => ({ ...option, isDefault: false })),
    };
    const fallback = defaultScriptPose('老王', entry);
    expect(fallback.poseId).toBe('standing');
    expect(fallback.source).toBe('first_available');
    expect(fallback.message).toContain('未配置默认姿态');
    expect(fallback.message).toContain('自然站立（standing）');
  });

  it('没有可用姿态时返回可读错误，不回退到 standing', () => {
    const entry: ScriptPoseCatalogEntry = entryOf(
      BASE_POSES.map((pose) => ({ ...pose, assets: { fullImage: '', layers: {} } })),
      'standing',
    );
    const fallback = defaultScriptPose('老王', entry);
    expect(fallback.poseId).toBeNull();
    expect(fallback.message).toContain('没有可用姿态');
    expect(poseOptionsHint(entry)).toContain('已声明姿态');
  });

  it('姿态列表文案限长且 V1.0 兼容投影只认 sitting 为坐姿', () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      id: `pose_${index}`,
      name: `姿态${index}`,
    }));
    const entry = entryOf(many, 'pose_0');
    expect(poseOptionsHint(entry).length).toBeLessThan(300);
    expect(postureOfPoseId('sitting')).toBe('sitting');
    expect(postureOfPoseId('crouch_observe')).toBe('standing');
  });
});
