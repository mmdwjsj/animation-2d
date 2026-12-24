import {
  characterPoseConfigSchema,
  createDefaultPoseCategories,
  scriptPoseCatalogEntrySchema,
  type ScriptPoseCatalog,
  type ScriptPoseCatalogEntry,
  type ScriptPoseOptions,
} from '@animation/shared';
import { describe, expect, it } from 'vitest';
import { parseScript } from './parseScript';

/** 最小目录构造：只依赖共享契约，不触碰文件系统与描述符兼容视图。 */
function pose(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'standing',
    name: '自然站立',
    categoryId: 'standing',
    enabled: true,
    sortOrder: 0,
    anchor: { x: 180, y: 600 },
    anchorLabel: '脚底中心',
    assets: { fullImage: 'poses/standing/full.png', layers: {} },
    ...overrides,
  };
}

function catalog(
  name: string,
  poses: Record<string, unknown>[],
  defaultPoseId: string | null = 'standing',
): ScriptPoseCatalog {
  const config = characterPoseConfigSchema.parse({
    categories: createDefaultPoseCategories(),
    poses,
    defaultPoseId,
  });
  const options = config.poses.map((item) => ({
    poseId: item.id,
    name: item.name,
    status: item.enabled && (item.assets.fullImage || Object.values(item.assets.layers).some(Boolean))
      ? 'available'
      : item.enabled
        ? 'missing'
        : 'disabled',
    reason: null,
    isDefault: config.defaultPoseId === item.id,
  }));
  const entry: ScriptPoseCatalogEntry = scriptPoseCatalogEntrySchema.parse({
    assetId: 'char-1',
    config,
    options,
  });
  return { [name]: entry };
}

const POSES = [
  pose(),
  pose({ id: 'sitting', name: '正常坐姿', categoryId: 'sitting', sortOrder: 1 }),
  pose({ id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching', sortOrder: 2 }),
];

const SCRIPT = (lines: string[]) => ['# 场景：客厅', '# 角色：老王', ...lines].join('\n');

describe('parseScript · V1.2.1 阶段七 剧本姿态名称/ID 解析（PRD 6.5.9 / 专项验收 10）', () => {
  it('按姿态显示名称与稳定 ID 精确解析，写入稳定 poseId', () => {
    const draft = parseScript(
      SCRIPT([
        '老王（自然站立）：你回来了？',
        '老王（sitting）：我在等你。',
        '老王（crouch_observe）：你在看什么？',
        '老王（蹲下观察）：我在找东西。',
      ]),
      { poseCatalog: catalog('老王', POSES) },
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
      'crouch_observe',
    ]);
    // V1.0 兼容投影：只有 sitting 姿态呈现坐姿，不破坏既有渲染。
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual([
      'standing',
      'sitting',
      'standing',
      'standing',
    ]);
    expect(draft.scenes[0].characters[0].initialPoseId).toBe('standing');
  });

  it('旧剧本别名「站着/站立/坐着/坐姿」映射到 standing / sitting', () => {
    const draft = parseScript(
      SCRIPT(['老王（站立）：一', '老王（坐着）：二', '老王（坐姿）：三', '老王（站着）：四']),
      { poseCatalog: catalog('老王', POSES) },
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'standing',
      'sitting',
      'sitting',
      'standing',
    ]);
  });

  it('自定义姿态 ID/显示名时，中/英/泰姿态别名按姿态类别映射且不丢失 poseId', () => {
    const customPoses = [
      pose({ id: 'pose-1', name: '站立姿态', categoryId: 'standing', sortOrder: 0 }),
      pose({ id: 'pose-2', name: '坐着姿态', categoryId: 'sitting', sortOrder: 1 }),
    ];
    const draft = parseScript(
      SCRIPT([
        '老王（坐着）：一',
        '老王（站着）：二',
        '老王（站立）：三',
        '老王（坐姿）：四',
        '老王（sitting）：五',
        '老王（Standing）：六',
        '老王（ยืน）：七',
        '老王（นั่ง）：八',
      ]),
      { poseCatalog: catalog('老王', customPoses, 'pose-1') },
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'pose-2',
      'pose-1',
      'pose-1',
      'pose-2',
      'pose-2',
      'pose-1',
      'pose-1',
      'pose-2',
    ]);
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual([
      'sitting',
      'standing',
      'standing',
      'sitting',
      'sitting',
      'standing',
      'standing',
      'sitting',
    ]);
    expect(draft.scenes[0].characters[0]).toMatchObject({
      initialPoseId: 'pose-2',
      initialPosture: 'sitting',
    });
  });

  it('姿态类别回退优先可用且配置为默认的同类姿态，默认姿态按类别投影 posture', () => {
    const poses = [
      pose({ id: 'pose-1', name: '站立姿态', categoryId: 'standing', sortOrder: 0 }),
      pose({ id: 'sit-disabled', name: '沙发坐姿', categoryId: 'sitting', sortOrder: 1, enabled: false }),
      pose({ id: 'pose-2', name: '坐着姿态', categoryId: 'sitting', sortOrder: 2 }),
    ];
    const draft = parseScript(SCRIPT(['老王：一', '老王（坐着）：二']), {
      poseCatalog: catalog('老王', poses, 'pose-2'),
    });
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual(['pose-2', 'pose-2']);
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual(['sitting', 'sitting']);
    expect(draft.scenes[0].characters[0]).toMatchObject({
      initialPoseId: 'pose-2',
      initialPosture: 'sitting',
    });
  });

  it('省略姿态时首次使用默认姿态，后续继承最近一次有效姿态，跨场景重置', () => {
    const poseCatalog = catalog('老王', POSES);
    const draft = parseScript(
      [
        '# 场景：客厅',
        '# 角色：老王',
        '老王：一',
        '老王（蹲下观察）：二',
        '老王：三',
        '# 场景：厨房',
        '# 角色：老王',
        '老王：四',
      ].join('\n'),
      { poseCatalog },
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'standing',
      'crouch_observe',
      'crouch_observe',
    ]);
    expect(draft.scenes[1].dialogues.map((d) => d.poseId)).toEqual(['standing']);
    expect(draft.scenes[1].characters[0].initialPoseId).toBe('standing');
  });

  it('没有默认姿态时使用第一个可用姿态，并在 warnings 中明确显示', () => {
    const poseCatalog = catalog('老王', POSES, null);
    const draft = parseScript(SCRIPT(['老王：你好']), { poseCatalog });
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues[0].poseId).toBe('standing');
    expect(draft.warnings.join(' ')).toContain('未配置默认姿态');
    expect(draft.warnings.join(' ')).toContain('自然站立（standing）');
    expect(draft.scenes[0].characters[0].initialPoseId).toBe('standing');
  });

  it('无效姿态报可读错误并列出可用姿态，不静默回退到站立', () => {
    const draft = parseScript(
      SCRIPT(['老王（sitting）：一', '老王（侧躺）：二', '老王：三']),
      { poseCatalog: catalog('老王', POSES) },
    );
    expect(draft.errors).toEqual([
      { line: 4, type: 'posture', message: expect.stringContaining('侧躺') },
    ]);
    expect(draft.errors[0].message).toContain('自然站立（standing）');
    expect(draft.errors[0].message).toContain('蹲下观察（crouch_observe）');
    // 错误姿态不污染继承链，也不写入悬空 poseId；解析错误阻断草稿导入。
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual(['sitting', undefined, 'sitting']);
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual(['sitting', 'sitting', 'sitting']);
  });

  it('停用 / 素材缺失姿态报错并注明原因；没有可用姿态时也报错', () => {
    const withIssues = catalog('老王', [
      ...POSES,
      pose({ id: 'kneel', name: '单膝跪地', categoryId: 'kneeling', sortOrder: 3, enabled: false }),
      pose({ id: 'lie', name: '侧躺', categoryId: 'lying', sortOrder: 4, assets: { fullImage: '', layers: {} } }),
    ]);
    const draft = parseScript(SCRIPT(['老王（单膝跪地）：一', '老王（侧躺）：二']), {
      poseCatalog: withIssues,
    });
    expect(draft.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(draft.errors[0].message).toContain('已停用');
    expect(draft.errors[1].message).toContain('素材缺失');

    const none = catalog('老王', [{ ...POSE_EMPTY('standing', '自然站立') }], 'standing');
    const emptyDraft = parseScript(SCRIPT(['老王：你好']), { poseCatalog: none });
    expect(emptyDraft.errors[0].type).toBe('posture');
    expect(emptyDraft.errors[0].message).toContain('没有可用姿态');
    expect(emptyDraft.scenes[0].dialogues[0].poseId).toBeUndefined();
  });

  it('无姿态目录注入时保持第一版严格规则，旧剧本结果完全不变', () => {
    const draft = parseScript(SCRIPT(['老王（坐着）：一', '老王（躺着）：二', '老王：三']));
    expect(draft.errors).toEqual([
      { line: 4, type: 'posture', message: expect.stringContaining('躺着') },
    ]);
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual(['sitting', 'sitting', 'sitting']);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'sitting',
      undefined,
      'sitting',
    ]);
  });

  it('输出仍通过 ScriptDraft Schema，姿态目录可序列化为解析预览选项', () => {
    const poseCatalog = catalog('老王', POSES);
    const draft = parseScript(SCRIPT(['老王（蹲下观察）：在找东西']), { poseCatalog });
    expect(() => parseScript(SCRIPT(['老王（蹲下观察）：在找东西']), { poseCatalog })).not.toThrow();
    const options: ScriptPoseOptions = Object.fromEntries(
      Object.entries(poseCatalog).map(([name, entry]) => [name, entry.options]),
    );
    expect(options['老王'].find((item) => item.poseId === 'crouch_observe')?.name).toBe('蹲下观察');
    expect(draft.scenes[0].dialogues[0].poseId).toBe('crouch_observe');
  });
});

function POSE_EMPTY(id: string, name: string): Record<string, unknown> {
  return pose({ id, name, assets: { fullImage: '', layers: {} } });
}
