import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ApplyScriptResult,
  CharacterAsset,
  DialogueMatch,
  Project,
  ProjectStage,
  ScriptDraft,
  ScriptMatches,
  ScriptResponse,
  StageClip,
} from '@animation/shared';
import {
  api,
  createCharacterFixture,
  createGroup,
  createProject,
  createTestContext,
  errorOf,
  linkGroup,
  publishAsset,
  saveDescriptor,
  type CharacterFixture,
  type TestContext,
} from '../test/support';

const BASE_SCRIPT = [
  '# 场景：客厅',
  '# 角色：小明、小李',
  '小明（坐着）：你回来了？',
  '小李（站着）：我的蛋糕呢？',
  '小明：我不知道啊。',
].join('\n');

const CHANGED_SCRIPT = BASE_SCRIPT.replace('你回来了？', '你终于回来了？');

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function setupProject(
  ctx: TestContext,
  characterName = '小明',
  options: { defaultAnimationMode?: 'image' | 'rig'; publish?: boolean } = {},
): Promise<{ character: CharacterFixture; project: Project }> {
  const group = await createGroup(ctx.app, `${characterName}素材组`);
  const character = await createCharacterFixture(ctx.app, group.groupId, characterName, options);
  const project = await createProject(ctx.app, `${characterName}项目`);
  await linkGroup(ctx.app, project.id, group.groupId);
  return { character, project };
}

function matchedDialogue(overrides: Partial<DialogueMatch> & { dialogueId: string }): DialogueMatch {
  return {
    key: `街道|小明|${overrides.dialogueId}`,
    sceneId: 'scene-1',
    sceneName: '街道',
    characterName: '小明',
    text: '台词',
    sourceLine: 1,
    characterId: null,
    state: 'matched',
    reason: '',
    resource: null,
    manual: true,
    ...overrides,
  };
}

describe('剧本解析、匹配与应用到舞台', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('解析剧本：确定性 ID、姿态继承、目录姿态与旧别名，生成自动匹配与未匹配原因', async () => {
    const { character, project } = await setupProject(ctx);
    const parsed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: BASE_SCRIPT },
    );
    expect(parsed.status).toBe(200);
    const data = parsed.body.data;
    expect(data.original).toBe(BASE_SCRIPT);

    const draft = data.draft!;
    expect(draft.errors).toEqual([]);
    expect(draft.warnings).toEqual([]);
    expect(draft.scenes).toHaveLength(1);
    const scene = draft.scenes[0]!;
    expect(scene.id).toBe('scene-1');
    expect(scene.name).toBe('客厅');
    expect(scene.characters.map((item) => [item.id, item.name])).toEqual([
      ['char-1-1', '小明'],
      ['char-1-2', '小李'],
    ]);
    expect(scene.characters[0]).toMatchObject({ initialPosture: 'sitting', initialPoseId: 'sitting' });
    expect(scene.characters[1]).toMatchObject({ initialPosture: 'standing', initialPoseId: 'standing' });
    expect(
      scene.dialogues.map((item) => [item.id, item.characterId, item.text, item.poseId, item.posture, item.sequence]),
    ).toEqual([
      ['dlg-1-1', 'char-1-1', '你回来了？', 'sitting', 'sitting', 1],
      ['dlg-1-2', 'char-1-2', '我的蛋糕呢？', 'standing', 'standing', 2],
      ['dlg-1-3', 'char-1-1', '我不知道啊。', 'sitting', 'sitting', 3],
    ]);

    const matches = data.matches!;
    expect(matches.version).toBe(1);
    expect(matches.sourceTextHash).toMatch(/^[0-9a-f]{64}$/);
    expect(matches.semanticMappings).toEqual([]);
    expect(matches.characters).toEqual([
      { name: '小明', characterId: character.assetId, state: 'matched', reason: '' },
      { name: '小李', characterId: null, state: 'unmatched', reason: '未在已启用的人物素材中找到「小李」。' },
    ]);
    expect(matches.dialogues).toHaveLength(3);
    expect(matches.dialogues[0]).toMatchObject({
      key: '客厅|小明|你回来了？',
      dialogueId: 'dlg-1-1',
      sceneId: 'scene-1',
      sceneName: '客厅',
      characterName: '小明',
      text: '你回来了？',
      sourceLine: 3,
      characterId: character.assetId,
      state: 'matched',
      reason: '',
      manual: false,
      resource: { mode: 'image', kind: 'pose', resourceId: 'sitting', semantic: '' },
    });
    expect(matches.dialogues[1]).toMatchObject({
      key: '客厅|小李|我的蛋糕呢？',
      dialogueId: 'dlg-1-2',
      characterName: '小李',
      sourceLine: 4,
      characterId: null,
      state: 'unmatched',
      reason: '未在已启用的人物素材中找到「小李」。',
      resource: null,
      manual: false,
    });
    expect(matches.dialogues[2]).toMatchObject({
      dialogueId: 'dlg-1-3',
      characterId: character.assetId,
      state: 'matched',
      resource: { mode: 'image', kind: 'pose', resourceId: 'sitting', semantic: '' },
      manual: false,
    });

    const stored = await api<{ data: ScriptResponse }>(ctx.app, 'GET', `/api/projects/${project.id}/script`);
    expect(stored.status).toBe(200);
    expect(stored.body.data.original).toBe(BASE_SCRIPT);
    expect(stored.body.data.draft).toEqual(draft);
    expect(stored.body.data.matches?.dialogues).toHaveLength(3);
  });

  it('解析边界：省略姿态走默认姿态、无目录人物沿用旧规则、未知姿态报错、空剧本报错', async () => {
    const { character, project } = await setupProject(ctx);
    const defaultPose = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      {
        text: ['# 场景：客厅', '# 角色：小明', '小明：你回来了？', '小明（坐着）：嗯。'].join('\n'),
      },
    );
    expect(defaultPose.status).toBe(200);
    const firstDraft = defaultPose.body.data.draft!;
    expect(firstDraft.errors).toEqual([]);
    expect(firstDraft.warnings).toEqual([]);
    expect(firstDraft.scenes[0]?.dialogues[0]).toMatchObject({ poseId: 'standing', posture: 'standing' });
    expect(firstDraft.scenes[0]?.dialogues[1]).toMatchObject({ poseId: 'sitting', posture: 'sitting' });

    const catalogError = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: ['# 场景：客厅', '# 角色：小明', '小明（跳舞）：跳个舞吧？'].join('\n') },
    );
    expect(catalogError.status).toBe(200);
    const catalogDraft = catalogError.body.data.draft!;
    expect(catalogDraft.errors).toEqual([
      {
        line: 3,
        type: 'posture',
        message: '角色「小明」不支持姿态「跳舞」；可用姿态：站立（standing）、坐下（sitting）。',
      },
    ]);
    expect(catalogDraft.scenes[0]?.dialogues[0]?.poseId).toBeUndefined();
    expect(catalogError.body.data.matches?.dialogues[0]).toMatchObject({
      dialogueId: 'dlg-1-1',
      characterId: character.assetId,
      state: 'invalid',
      reason: '剧本中的姿态无法映射到人物「小明」（缺少姿态标识）。',
      resource: null,
    });

    const legacyError = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: ['# 场景：客厅', '# 角色：小李', '小李（跳舞）：喂。'].join('\n') },
    );
    expect(legacyError.body.data.draft?.errors[0]?.message).toBe(
      '不支持的姿态「跳舞」；第一版只支持「站着」「坐着」，泰文可写「ยืน」「นั่ง」，英文可写「standing」「sitting」。',
    );

    const empty = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: '   ' },
    );
    expect(empty.status).toBe(200);
    expect(empty.body.data.draft?.errors).toEqual([
      { line: 1, type: 'scene', message: '剧本为空，请先用「# 场景：客厅」声明场景并写入对白。' },
    ]);
    expect(empty.body.data.draft?.scenes).toEqual([]);

    const silentCharacter = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: ['# 场景：客厅', '# 角色：小明、小李', '小明：你回来了？'].join('\n') },
    );
    expect(silentCharacter.body.data.draft?.warnings).toEqual(['第 2 行：角色「小李」已声明但没有对白。']);

    const badRequest = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/parse`, { text: 123 });
    expect(badRequest.status).toBe(400);
    expect(errorOf(badRequest.body).message.startsWith('剧本解析请求不合法')).toBe(true);
  });

  it('手动匹配：保存后未变化节点被保留，台词变化后标记为待确认，语义映射不丢失', async () => {
    const { character, project } = await setupProject(ctx);
    const parsed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: BASE_SCRIPT },
    );
    const saved = parsed.body.data;
    const matches = clone(saved.matches!);
    const first = matches.dialogues[0]!;
    first.manual = true;
    first.state = 'matched';
    first.reason = '';
    first.resource = { mode: 'image', kind: 'pose', resourceId: 'standing', semantic: '' };
    matches.semanticMappings = [
      { semantic: 'walk', characterId: character.assetId, mode: 'image', kind: 'sequence', resourceId: 'walk' },
    ];

    const put = await api<{ data: ScriptResponse }>(ctx.app, 'PUT', `/api/projects/${project.id}/script`, {
      original: saved.original,
      draft: saved.draft,
      matches,
    });
    expect(put.status).toBe(200);
    expect(put.body.data.original).toBe(BASE_SCRIPT);
    expect(put.body.data.matches?.dialogues[0]).toMatchObject({
      manual: true,
      resource: { mode: 'image', kind: 'pose', resourceId: 'standing', semantic: '' },
    });
    expect(put.body.data.matches?.semanticMappings).toEqual(matches.semanticMappings);

    const reparsed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: BASE_SCRIPT },
    );
    const same = reparsed.body.data.matches!;
    expect(same.dialogues[0]).toMatchObject({
      dialogueId: 'dlg-1-1',
      manual: true,
      state: 'matched',
      reason: '',
      resource: { mode: 'image', kind: 'pose', resourceId: 'standing', semantic: '' },
    });
    expect(same.dialogues[1]).toMatchObject({ state: 'unmatched', resource: null, manual: false });
    expect(same.dialogues[2]).toMatchObject({
      state: 'matched',
      manual: false,
      resource: { mode: 'image', kind: 'pose', resourceId: 'sitting', semantic: '' },
    });
    expect(same.semanticMappings).toEqual(matches.semanticMappings);

    const changed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: CHANGED_SCRIPT },
    );
    const changedMatches = changed.body.data.matches!;
    expect(changedMatches.dialogues[0]).toMatchObject({
      key: '客厅|小明|你终于回来了？',
      dialogueId: 'dlg-1-1',
      text: '你终于回来了？',
      sourceLine: 3,
      characterId: character.assetId,
      state: 'needs_review',
      reason: '对应台词、场景或角色已变化，请确认原手动匹配是否仍然适用。',
      manual: true,
      resource: { mode: 'image', kind: 'pose', resourceId: 'standing', semantic: '' },
    });
    expect(changedMatches.dialogues[1]).toMatchObject({ dialogueId: 'dlg-1-2', state: 'unmatched' });
    expect(changedMatches.dialogues[2]).toMatchObject({
      dialogueId: 'dlg-1-3',
      key: '客厅|小明|我不知道啊。',
      state: 'matched',
      manual: false,
      resource: { mode: 'image', kind: 'pose', resourceId: 'sitting', semantic: '' },
    });
    expect(changedMatches.semanticMappings).toHaveLength(1);

    const stored = await api<{ data: ScriptResponse }>(ctx.app, 'GET', `/api/projects/${project.id}/script`);
    expect(stored.body.data.original).toBe(CHANGED_SCRIPT);
    expect(stored.body.data.matches?.dialogues[0]?.state).toBe('needs_review');
  });

  it('应用剧本的阻断条件：未确认、无草稿、解析错误、没有场景、缺少匹配结果、非法保存数据', async () => {
    const { project } = await setupProject(ctx);
    const noDraft = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/apply`, { confirmed: true });
    expect(noDraft.status).toBe(400);
    expect(errorOf(noDraft.body).message).toBe('尚无剧本解析草稿，请先解析剧本。');

    const unconfirmed = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/apply`, {});
    expect(unconfirmed.status).toBe(400);
    expect(errorOf(unconfirmed.body).code).toBe('VALIDATION_ERROR');
    expect(errorOf(unconfirmed.body).message.startsWith('应用剧本前必须确认覆盖当前舞台，已取消。')).toBe(true);

    await api(ctx.app, 'POST', `/api/projects/${project.id}/script/parse`, {
      text: ['# 场景：客厅', '# 角色：小明', '小明（跳舞）：你回来了？'].join('\n'),
    });
    const withErrors = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/apply`, { confirmed: true });
    expect(withErrors.status).toBe(400);
    expect(errorOf(withErrors.body).message).toBe('剧本存在 1 条解析错误，请先修正后再应用。');

    const emptyDraft: ScriptDraft = { scenes: [], errors: [], warnings: [] };
    const emptyMatches: ScriptMatches = {
      version: 1,
      updatedAt: new Date().toISOString(),
      sourceTextHash: '',
      characters: [],
      dialogues: [],
      semanticMappings: [],
    };
    const saveEmpty = await api(ctx.app, 'PUT', `/api/projects/${project.id}/script`, {
      original: '',
      draft: emptyDraft,
      matches: emptyMatches,
    });
    expect(saveEmpty.status).toBe(200);
    const emptyApply = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/apply`, { confirmed: true });
    expect(emptyApply.status).toBe(400);
    expect(errorOf(emptyApply.body).message).toBe('剧本没有任何场景，无法应用到舞台。');

    const oneSceneDraft: ScriptDraft = {
      scenes: [{ id: 'scene-1', name: '客厅', characters: [], dialogues: [] }],
      errors: [],
      warnings: [],
    };
    const saveNoMatches = await api(ctx.app, 'PUT', `/api/projects/${project.id}/script`, {
      original: '',
      draft: oneSceneDraft,
      matches: null,
    });
    expect(saveNoMatches.status).toBe(200);
    expect(saveNoMatches.body).toEqual({ data: { original: '', draft: oneSceneDraft, matches: null } });
    const noMatches = await api(ctx.app, 'POST', `/api/projects/${project.id}/script/apply`, { confirmed: true });
    expect(noMatches.status).toBe(400);
    expect(errorOf(noMatches.body).message).toBe('缺少剧本匹配结果，请先解析或保存匹配结果。');

    const invalidSave = await api(ctx.app, 'PUT', `/api/projects/${project.id}/script`, { original: 123 });
    expect(invalidSave.status).toBe(400);
    expect(errorOf(invalidSave.body).message.startsWith('剧本数据不合法')).toBe(true);
  });

  it('应用剧本生成舞台：对白与姿态基线 Clip、跳过原因与警告，重复应用保留已有实例变换与场景配置', async () => {
    const { character, project } = await setupProject(ctx);
    await api(ctx.app, 'POST', `/api/projects/${project.id}/script/parse`, { text: BASE_SCRIPT });

    const applied = await api<{ data: ApplyScriptResult }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/apply`,
      { confirmed: true },
    );
    expect(applied.status).toBe(200);
    const result = applied.body.data;
    expect(result.appliedCount).toBe(2);
    expect(result.skipped).toEqual([
      { dialogueId: 'dlg-1-2', reason: '角色「小李」未匹配到已启用的人物素材。' },
    ]);
    expect(result.warnings).toEqual(['场景「客厅」的角色「小李」未匹配到已启用的人物素材，已跳过。']);

    const stage = result.stage as ProjectStage;
    expect(stage.version).toBe(1);
    expect(stage.activeSceneId).toBe('scene-1');
    expect(stage.scenes).toHaveLength(1);
    const scene = stage.scenes[0]!;
    expect(scene).toMatchObject({
      sceneId: 'scene-1',
      name: '客厅',
      backgroundAssetId: null,
      objects: [],
      interactions: [],
      transition: null,
    });
    expect(scene.characters).toEqual([
      {
        characterInstanceId: 'ci-char-1-1',
        characterId: character.assetId,
        name: '小明',
        defaultAnimationMode: 'image',
        x: 180,
        y: 1650,
        scale: 1,
        rotation: 0,
        depth: 0,
        flipX: false,
        zIndex: 20,
        visible: true,
      },
    ]);
    expect(scene.clips).toEqual<StageClip[]>([
      {
        type: 'dialogue',
        clipId: 'dlg-1-1',
        startFrame: 0,
        durationFrames: 180,
        characterInstanceId: 'ci-char-1-1',
        speakerName: '小明',
        text: '你回来了？',
        poseId: 'sitting',
        manuallyTimed: false,
      },
      {
        type: 'pose',
        clipId: 'pose-dlg-1-1',
        startFrame: 0,
        durationFrames: 195,
        characterInstanceId: 'ci-char-1-1',
        poseId: 'sitting',
        mode: 'image',
      },
      {
        type: 'dialogue',
        clipId: 'dlg-1-3',
        startFrame: 195,
        durationFrames: 210,
        characterInstanceId: 'ci-char-1-1',
        speakerName: '小明',
        text: '我不知道啊。',
        poseId: 'sitting',
        manuallyTimed: false,
      },
      {
        type: 'pose',
        clipId: 'pose-dlg-1-3',
        startFrame: 195,
        durationFrames: 210,
        characterInstanceId: 'ci-char-1-1',
        poseId: 'sitting',
        mode: 'image',
      },
    ]);

    const storedStage = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(storedStage.body.data).toEqual(stage);

    // 模拟用户在舞台上调整实例位置、缩放与转场后再次应用剧本：已有变换与场景配置必须保留。
    const edited = clone(stage);
    const instance = edited.scenes[0]!.characters[0]!;
    instance.x = 320;
    instance.y = 1500;
    instance.scale = 1.25;
    instance.zIndex = 33;
    edited.scenes[0]!.transition = { type: 'fade', durationFrames: 18 };
    const savedStage = await api(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, edited);
    expect(savedStage.status).toBe(200);

    const reapplied = await api<{ data: ApplyScriptResult }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/apply`,
      { confirmed: true },
    );
    expect(reapplied.status).toBe(200);
    const nextStage = reapplied.body.data.stage as ProjectStage;
    expect(reapplied.body.data.appliedCount).toBe(2);
    expect(nextStage.scenes[0]?.characters[0]).toMatchObject({
      characterInstanceId: 'ci-char-1-1',
      characterId: character.assetId,
      x: 320,
      y: 1500,
      scale: 1.25,
      zIndex: 33,
      rotation: 0,
      visible: true,
    });
    expect(nextStage.scenes[0]?.transition).toEqual({ type: 'fade', durationFrames: 18 });
    expect(nextStage.activeSceneId).toBe('scene-1');
    expect(nextStage.scenes[0]?.clips).toHaveLength(4);

    const availability = await api<{ data: { issues: unknown[] } }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/availability`,
    );
    expect(availability.status).toBe(200);
    expect(availability.body.data.issues).toEqual([]);
  });

  it('多场景剧本：每个场景独立从 0 帧串排对白，实例 ID 按草稿角色区分', async () => {
    const { project } = await setupProject(ctx);
    const text = [
      '# 场景：客厅',
      '# 角色：小明',
      '小明：你回来了？',
      '# 场景：餐厅',
      '# 角色：小明',
      '小明（坐着）：我饿了。',
    ].join('\n');
    const parsed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text },
    );
    expect(parsed.status).toBe(200);
    expect(parsed.body.data.draft?.scenes.map((item) => [item.id, item.name])).toEqual([
      ['scene-1', '客厅'],
      ['scene-2', '餐厅'],
    ]);
    expect(parsed.body.data.matches?.characters).toHaveLength(1);
    expect(parsed.body.data.matches?.dialogues.map((item) => item.dialogueId)).toEqual(['dlg-1-1', 'dlg-2-1']);

    const applied = await api<{ data: ApplyScriptResult }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/apply`,
      { confirmed: true },
    );
    expect(applied.status).toBe(200);
    expect(applied.body.data).toMatchObject({ appliedCount: 2, skipped: [], warnings: [] });
    const stage = applied.body.data.stage as ProjectStage;
    expect(stage.scenes.map((scene) => scene.sceneId)).toEqual(['scene-1', 'scene-2']);
    const first = stage.scenes[0]!;
    const second = stage.scenes[1]!;
    expect(first.characters[0]?.characterInstanceId).toBe('ci-char-1-1');
    expect(second.characters[0]?.characterInstanceId).toBe('ci-char-2-1');
    expect(second.characters[0]).toMatchObject({ x: 180, y: 1650, zIndex: 20, scale: 1 });
    expect(first.clips).toEqual<StageClip[]>([
      {
        type: 'dialogue',
        clipId: 'dlg-1-1',
        startFrame: 0,
        durationFrames: 180,
        characterInstanceId: 'ci-char-1-1',
        speakerName: '小明',
        text: '你回来了？',
        poseId: 'standing',
        manuallyTimed: false,
      },
      {
        type: 'pose',
        clipId: 'pose-dlg-1-1',
        startFrame: 0,
        durationFrames: 180,
        characterInstanceId: 'ci-char-1-1',
        poseId: 'standing',
        mode: 'image',
      },
    ]);
    expect(second.clips).toEqual<StageClip[]>([
      {
        type: 'dialogue',
        clipId: 'dlg-2-1',
        startFrame: 0,
        durationFrames: 150,
        characterInstanceId: 'ci-char-2-1',
        speakerName: '小明',
        text: '我饿了。',
        poseId: 'sitting',
        manuallyTimed: false,
      },
      {
        type: 'pose',
        clipId: 'pose-dlg-2-1',
        startFrame: 0,
        durationFrames: 150,
        characterInstanceId: 'ci-char-2-1',
        poseId: 'sitting',
        mode: 'image',
      },
    ]);
  });

  it('图片序列与骨骼动作匹配资源：生成 seq- / mot- Clip，并按匹配状态跳过其余对白', async () => {
    const imageSetup = await setupProject(ctx);
    const decodedAsset = imageSetup.character.detail.descriptor as CharacterAsset;
    expect(decodedAsset.defaultAnimationMode).toBe('image');

    const sequenceDraft: ScriptDraft = {
      scenes: [
        {
          id: 'scene-1',
          name: '街道',
          characters: [
            {
              id: 'char-1-1',
              name: '小明',
              initialPosture: 'standing',
              initialPoseId: 'walk',
              sourceLine: 1,
            },
          ],
          dialogues: [
            { id: 'dlg-1-1', characterId: 'char-1-1', text: '我们走吧。', posture: 'standing', poseId: 'walk', sequence: 1, sourceLine: 2 },
            { id: 'dlg-1-2', characterId: 'char-1-1', text: '跑起来。', posture: 'standing', poseId: 'run', sequence: 2, sourceLine: 3 },
            { id: 'dlg-1-3', characterId: 'char-1-1', text: '等一等。', posture: 'standing', poseId: 'idle', sequence: 3, sourceLine: 4 },
            { id: 'dlg-1-4', characterId: 'char-1-1', text: '别急。', posture: 'standing', poseId: 'sitting', sequence: 4, sourceLine: 5 },
            { id: 'dlg-1-5', characterId: 'char-1-1', text: '走了。', posture: 'standing', poseId: 'standing', sequence: 5, sourceLine: 6 },
          ],
        },
      ],
      errors: [],
      warnings: ['草稿警告保留'],
    };
    const sequenceMatches: ScriptMatches = {
      version: 1,
      updatedAt: new Date().toISOString(),
      sourceTextHash: '',
      characters: [{ name: '小明', characterId: imageSetup.character.assetId, state: 'matched', reason: '' }],
      dialogues: [
        matchedDialogue({
          dialogueId: 'dlg-1-1',
          key: '街道|小明|我们走吧。',
          text: '我们走吧。',
          characterId: imageSetup.character.assetId,
          resource: { mode: 'image', kind: 'sequence', resourceId: 'walk', semantic: 'walk' },
        }),
        matchedDialogue({
          dialogueId: 'dlg-1-2',
          key: '街道|小明|跑起来。',
          text: '跑起来。',
          characterId: imageSetup.character.assetId,
          resource: { mode: 'image', kind: 'sequence', resourceId: 'run', semantic: 'run' },
        }),
        matchedDialogue({
          dialogueId: 'dlg-1-3',
          key: '街道|小明|等一等。',
          text: '等一等。',
          characterId: imageSetup.character.assetId,
          state: 'unmatched',
          resource: null,
          manual: false,
        }),
        matchedDialogue({
          dialogueId: 'dlg-1-4',
          key: '街道|小明|别急。',
          text: '别急。',
          characterId: imageSetup.character.assetId,
          state: 'needs_review',
          reason: '对应台词、场景或角色已变化，请确认原手动匹配是否仍然适用。',
          resource: null,
        }),
        // dlg-1-5 故意缺少匹配条目
      ],
      semanticMappings: [],
    };
    const saved = await api(ctx.app, 'PUT', `/api/projects/${imageSetup.project.id}/script`, {
      original: '（手工草稿）',
      draft: sequenceDraft,
      matches: sequenceMatches,
    });
    expect(saved.status).toBe(200);

    const applied = await api<{ data: ApplyScriptResult }>(
      ctx.app,
      'POST',
      `/api/projects/${imageSetup.project.id}/script/apply`,
      { confirmed: true },
    );
    expect(applied.status).toBe(200);
    expect(applied.body.data.appliedCount).toBe(1);
    expect(applied.body.data.warnings).toEqual(['草稿警告保留']);
    expect(applied.body.data.skipped).toEqual([
      { dialogueId: 'dlg-1-2', reason: '人物「小明」的图片模式中不存在图片序列「run」。' },
      { dialogueId: 'dlg-1-3', reason: '匹配状态为「未匹配」。' },
      { dialogueId: 'dlg-1-4', reason: '对应台词、场景或角色已变化，请确认原手动匹配是否仍然适用。' },
      { dialogueId: 'dlg-1-5', reason: '该句对白缺少匹配结果，请重新解析剧本。' },
    ]);
    const stage = applied.body.data.stage as ProjectStage;
    const clips = stage.scenes[0]!.clips;
    expect(clips).toHaveLength(2);
    expect(clips[0]).toEqual({
      type: 'dialogue',
      clipId: 'dlg-1-1',
      startFrame: 0,
      durationFrames: 180,
      characterInstanceId: 'ci-char-1-1',
      speakerName: '小明',
      text: '我们走吧。',
      manuallyTimed: false,
    });
    expect(clips[0]).not.toHaveProperty('poseId');
    expect(clips[1]).toEqual({
      type: 'sequence',
      clipId: 'seq-dlg-1-1',
      startFrame: 0,
      durationFrames: 180,
      characterInstanceId: 'ci-char-1-1',
      sequenceId: 'walk',
      speed: 1,
    });

    // 骨骼模式人物：匹配骨骼动作时生成 rig_motion Clip。
    const rigSetup = await setupProject(ctx, '阿强', { defaultAnimationMode: 'rig' });
    const rigDraft: ScriptDraft = {
      scenes: [
        {
          id: 'scene-1',
          name: '舞台',
          characters: [
            {
              id: 'char-1-1',
              name: '阿强',
              initialPosture: 'standing',
              initialPoseId: 'wave',
              sourceLine: 1,
            },
          ],
          dialogues: [
            { id: 'dlg-1-1', characterId: 'char-1-1', text: '大家好。', posture: 'standing', poseId: 'wave', sequence: 1, sourceLine: 2 },
          ],
        },
      ],
      errors: [],
      warnings: [],
    };
    const rigMatches: ScriptMatches = {
      version: 1,
      updatedAt: new Date().toISOString(),
      sourceTextHash: '',
      characters: [{ name: '阿强', characterId: rigSetup.character.assetId, state: 'matched', reason: '' }],
      dialogues: [
        matchedDialogue({
          dialogueId: 'dlg-1-1',
          key: '舞台|阿强|大家好。',
          sceneName: '舞台',
          characterName: '阿强',
          text: '大家好。',
          characterId: rigSetup.character.assetId,
          resource: { mode: 'rig', kind: 'motion', resourceId: 'wave', semantic: 'wave' },
        }),
      ],
      semanticMappings: [],
    };
    const savedRig = await api(ctx.app, 'PUT', `/api/projects/${rigSetup.project.id}/script`, {
      original: '（手工草稿）',
      draft: rigDraft,
      matches: rigMatches,
    });
    expect(savedRig.status).toBe(200);
    const rigApplied = await api<{ data: ApplyScriptResult }>(
      ctx.app,
      'POST',
      `/api/projects/${rigSetup.project.id}/script/apply`,
      { confirmed: true },
    );
    expect(rigApplied.status).toBe(200);
    expect(rigApplied.body.data).toMatchObject({ appliedCount: 1, skipped: [], warnings: [] });
    const rigStage = rigApplied.body.data.stage as ProjectStage;
    expect(rigStage.scenes[0]?.characters[0]).toMatchObject({
      characterInstanceId: 'ci-char-1-1',
      characterId: rigSetup.character.assetId,
      defaultAnimationMode: 'rig',
    });
    expect(rigStage.scenes[0]?.clips).toEqual<StageClip[]>([
      {
        type: 'dialogue',
        clipId: 'dlg-1-1',
        startFrame: 0,
        durationFrames: 150,
        characterInstanceId: 'ci-char-1-1',
        speakerName: '阿强',
        text: '大家好。',
        manuallyTimed: false,
      },
      {
        type: 'rig_motion',
        clipId: 'mot-dlg-1-1',
        startFrame: 0,
        durationFrames: 150,
        characterInstanceId: 'ci-char-1-1',
        motionId: 'wave',
        speed: 1,
      },
    ]);
  });

  it('自定义姿态 ID 与显示名：中/英/泰旧姿态别名按类别解析并正常匹配资源', async () => {
    const group = await createGroup(ctx.app, '自定义姿态组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '王经理', { publish: true });
    const image = character.descriptor.image!;
    const updated = {
      ...character.descriptor,
      image: {
        ...image,
        defaultPoseId: 'pose-1',
        poses: image.poses.map((pose, index) =>
          index === 0
            ? { ...pose, poseId: 'pose-1', name: '站立姿态', categoryId: 'standing' }
            : { ...pose, poseId: 'pose-2', name: '坐着姿态', categoryId: 'sitting' },
        ),
        sequences: [],
        adaptations: [],
      },
    };
    await saveDescriptor(ctx.app, character.assetId, updated);
    await publishAsset(ctx.app, character.assetId, '自定义姿态 ID');
    const project = await createProject(ctx.app, '自定义姿态项目');
    await linkGroup(ctx.app, project.id, group.groupId);

    const script = ['# 场景：办公室', '# 角色：王经理', '王经理（坐着）：你好。', '王经理（站着）：再见。'].join('\n');
    const parsed = await api<{ data: ScriptResponse }>(
      ctx.app,
      'POST',
      `/api/projects/${project.id}/script/parse`,
      { text: script },
    );
    expect(parsed.status).toBe(200);
    const draft = parsed.body.data.draft!;
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0]?.dialogues.map((item) => [item.poseId, item.posture])).toEqual([
      ['pose-2', 'sitting'],
      ['pose-1', 'standing'],
    ]);
    expect(
      parsed.body.data.matches?.dialogues.map((item) => [item.state, item.reason, item.resource?.resourceId]),
    ).toEqual([
      ['matched', '', 'pose-2'],
      ['matched', '', 'pose-1'],
    ]);
  });
});
