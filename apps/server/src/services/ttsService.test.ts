import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectDurationFrames, sceneDurationFrames } from '@animation/animation-core';
import type { Project, ProjectStage, TtsPlan, TtsProvider as TtsProviderDescriptor } from '@animation/shared';
import { LocalToneProvider } from './tts/localToneProvider';
import { TtsProviderRegistry, type TtsSynthesisProvider } from './tts/provider';
import {
  api,
  createCharacterFixture,
  createGroup,
  createProject,
  createTestContext,
  errorOf,
  linkGroup,
  type TestContext,
} from '../test/support';

interface GenerateResponse {
  stage: ProjectStage;
  audio: { version: number; assets: Array<Record<string, unknown>> };
  generated: Array<{
    dialogueId: string;
    audioAssetId: string;
    startFrame: number;
    durationFrames: number;
    durationMs: number;
    providerId: string;
    voiceId: string;
    language: string;
  }>;
  skipped: Array<{ dialogueId: string; reason: string }>;
  sceneDurations: Array<{ sceneId: string; durationFrames: number }>;
  projectDurationFrames: number;
}

function floorFramesOf(durationMs: number): number {
  return Math.max(Math.ceil((durationMs / 1000) * 30) + 6, 30);
}

function buildStage(characterId: string): ProjectStage {
  return {
    version: 1,
    activeSceneId: 'scene-1',
    scenes: [
      {
        sceneId: 'scene-1',
        name: '客厅',
        backgroundAssetId: null,
        objects: [],
        characters: [
          {
            characterInstanceId: 'ci-1',
            characterId,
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
        ],
        clips: [
          {
            type: 'dialogue',
            clipId: 'dlg-1',
            startFrame: 0,
            durationFrames: 120,
            characterInstanceId: 'ci-1',
            speakerName: '小明',
            text: '你回来了？',
            manuallyTimed: false,
          },
          {
            type: 'dialogue',
            clipId: 'dlg-2',
            startFrame: 200,
            durationFrames: 100,
            characterInstanceId: null,
            speakerName: '',
            text: '你好',
            manuallyTimed: false,
          },
          {
            type: 'dialogue',
            clipId: 'dlg-3',
            startFrame: 500,
            durationFrames: 200,
            characterInstanceId: null,
            speakerName: '',
            text: '手动时间轴',
            manuallyTimed: true,
          },
          {
            type: 'dialogue',
            clipId: 'dlg-4',
            startFrame: 900,
            durationFrames: 20,
            characterInstanceId: null,
            speakerName: '',
            text: '嗯。',
            manuallyTimed: true,
          },
          {
            type: 'subtitle',
            clipId: 'sub-1',
            startFrame: 0,
            durationFrames: 60,
            text: '字幕不参与配音',
          },
        ],
        interactions: [],
        transition: null,
      },
    ],
  };
}

function clipById(stage: ProjectStage, clipId: string): Record<string, unknown> {
  const clip = stage.scenes[0]?.clips.find((item) => item.clipId === clipId);
  if (!clip) throw new Error(`未找到 Clip：${clipId}`);
  return clip as unknown as Record<string, unknown>;
}

describe('TTS 配音：规划预览、确认生成、真实时长回写与手动时间轴保护（仅注入本地离线引擎）', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext({
      ttsProviders: new TtsProviderRegistry([new LocalToneProvider()]),
    });
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function setupProject(): Promise<{ project: Project; characterId: string; stage: ProjectStage }> {
    const group = await createGroup(ctx.app, '配音组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const project = await createProject(ctx.app, '配音项目');
    await linkGroup(ctx.app, project.id, group.groupId);
    const stage = buildStage(character.assetId);
    const saved = await api<{ data: ProjectStage }>(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, stage);
    if (saved.status !== 200) throw new Error(`保存舞台失败：${saved.status} ${JSON.stringify(saved.body)}`);
    return { project, characterId: character.assetId, stage: saved.body.data };
  }

  it('引擎列表只暴露通用描述；plan 只读预览路由、保护数量与警告，并支持逐句语言设置', async () => {
    const { project } = await setupProject();

    const providers = await api<{ data: { providers: TtsProviderDescriptor[] } }>(ctx.app, 'GET', '/api/tts/providers');
    expect(providers.status).toBe(200);
    const list = providers.body.data.providers;
    expect(list).toHaveLength(1);
    const local = list[0]!;
    expect(local.id).toBe('local-tone');
    expect(local.name).toBe('本地音色（离线·中/泰/英）');
    expect(local.available).toBe(true);
    expect(local.languages).toEqual(['zh', 'th', 'en']);
    expect(local.voices).toHaveLength(9);
    expect(local.voices[0]).not.toHaveProperty('externalId');
    expect(local.defaultVoiceByLanguage).toEqual({ zh: 'voice-warm', th: 'voice-thai-warm', en: 'voice-en-warm' });

    const planRes = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {});
    expect(planRes.status).toBe(200);
    const plan = planRes.body.data;
    expect(plan.projectId).toBe(project.id);
    expect(plan.sceneCount).toBe(1);
    expect(plan.projectDurationFrames).toBe(950);
    expect(plan.protectedCount).toBe(2);
    expect(plan.replacingCount).toBe(0);
    expect(plan.dialogues.map((item) => item.dialogueId)).toEqual(['dlg-1', 'dlg-2', 'dlg-3', 'dlg-4']);
    expect(plan.dialogues[0]).toEqual({
      dialogueId: 'dlg-1',
      sceneId: 'scene-1',
      sceneName: '客厅',
      characterName: '小明',
      text: '你回来了？',
      language: 'zh',
      providerId: 'local-tone',
      providerName: '本地音色（离线·中/泰/英）',
      voiceId: 'voice-warm',
      voiceName: '温和男声',
      currentStartFrame: 0,
      currentDurationFrames: 120,
      manuallyTimed: false,
      hasAudio: false,
    });
    expect(plan.dialogues[1]).toMatchObject({
      dialogueId: 'dlg-2',
      characterName: '未绑定角色',
      text: '你好',
      currentStartFrame: 200,
      currentDurationFrames: 100,
      manuallyTimed: false,
      hasAudio: false,
    });
    expect(plan.dialogues[2]).toMatchObject({
      dialogueId: 'dlg-3',
      characterName: '未绑定角色',
      currentStartFrame: 500,
      currentDurationFrames: 200,
      manuallyTimed: true,
    });
    expect(plan.dialogues[3]).toMatchObject({
      dialogueId: 'dlg-4',
      currentStartFrame: 900,
      currentDurationFrames: 20,
      manuallyTimed: true,
    });
    expect(plan.routing).toEqual([
      {
        language: 'zh',
        providerId: 'local-tone',
        providerName: '本地音色（离线·中/泰/英）',
        voiceId: 'voice-warm',
        voiceName: '温和男声',
        count: 4,
      },
    ]);
    expect(plan.warning).toContain('本次按语言路由：中文 4 句 → 本地音色（离线·中/泰/英） / 温和男声。');
    expect(plan.warning).toContain('向上取整并追加 6 帧余量');
    expect(plan.warning).toContain('其中 2 句已手动调整时间，起始位置不会被自动移动，时长只延长不缩短。');
    expect(plan.warning).toContain('本次按场景顺序处理全部 1 个场景');

    // plan 不改动任何数据：音频仍是空索引，舞台保持原样。
    const audio = await api<{ data: { version: number; assets: unknown[] } }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/audio`,
    );
    expect(audio.body.data).toEqual({ version: 0, assets: [] });
    const stageAfter = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(stageAfter.body.data.scenes[0]?.clips.map((clip) => clip.startFrame)).toEqual([0, 200, 500, 900, 0]);

    // 逐句语言设置：dlg-2 改走泰语路由（本地引擎默认泰语音色）。
    const mixed = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      dialogueSettings: [{ dialogueId: 'dlg-2', language: 'th' }],
    });
    expect(mixed.status).toBe(200);
    expect(mixed.body.data.dialogues[1]).toMatchObject({
      dialogueId: 'dlg-2',
      language: 'th',
      voiceId: 'voice-thai-warm',
      voiceName: '泰语温和',
    });
    expect(mixed.body.data.routing).toEqual([
      expect.objectContaining({ language: 'zh', voiceId: 'voice-warm', count: 3 }),
      expect.objectContaining({ language: 'th', voiceId: 'voice-thai-warm', count: 1 }),
    ]);

    const filtered = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      language: 'th',
    });
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.dialogues).toEqual([]);
    expect(filtered.body.data.routing).toEqual([]);
    expect(filtered.body.data.sceneCount).toBe(0);
    expect(filtered.body.data.protectedCount).toBe(0);
    expect(filtered.body.data.warning).toContain('本次没有可生成配音的对白。');
    expect(filtered.body.data.warning).toContain('当前没有手动调整过的对白。');

    const badProvider = await api(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, { providerId: 'nope' });
    expect(badProvider.status).toBe(502);
    expect(errorOf(badProvider.body).code).toBe('TTS_FAILED');
    expect(errorOf(badProvider.body).message).toBe('TTS 引擎「nope」不可用，请重新选择。');
    const badVoice = await api(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, { voiceId: 'voice-nope' });
    expect(badVoice.status).toBe(502);
    expect(errorOf(badVoice.body).message).toBe('声音「voice-nope」不属于当前 TTS 引擎。');
  });

  it('generate 必须显式确认；未知对白与无场景项目被拒绝', async () => {
    const { project } = await setupProject();

    const noConfirm = await api(ctx.app, 'POST', '/api/tts/generate', { projectId: project.id });
    expect(noConfirm.status).toBe(400);
    expect(errorOf(noConfirm.body).code).toBe('VALIDATION_ERROR');
    expect(errorOf(noConfirm.body).message).toBe('生成配音前必须确认时间轴更新影响，未确认不会修改动画数据。');
    const falseConfirm = await api(ctx.app, 'POST', '/api/tts/generate', { projectId: project.id, confirmed: false });
    expect(falseConfirm.status).toBe(400);
    expect(errorOf(falseConfirm.body).message).toBe('生成配音前必须确认时间轴更新影响，未确认不会修改动画数据。');

    const unknownDialogue = await api(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      dialogueIds: ['missing'],
      confirmed: true,
    });
    expect(unknownDialogue.status).toBe(400);
    expect(errorOf(unknownDialogue.body).message).toBe('对白「missing」不存在，无法生成配音。');

    const emptyProject = await createProject(ctx.app, '无场景项目');
    const noScenesPlan = await api(ctx.app, 'POST', `/api/projects/${emptyProject.id}/tts/plan`, {});
    expect(noScenesPlan.status).toBe(400);
    expect(errorOf(noScenesPlan.body).message).toBe('项目还没有舞台场景，请先创建场景或应用剧本。');
    const noScenesGenerate = await api(ctx.app, 'POST', '/api/tts/generate', {
      projectId: emptyProject.id,
      confirmed: true,
    });
    expect(noScenesGenerate.status).toBe(400);
    expect(errorOf(noScenesGenerate.body).message).toBe('项目还没有舞台场景，请先创建场景或应用剧本。');

    // 音频索引保持为空，未产生任何资产。
    const audio = await api<{ data: { version: number; assets: unknown[] } }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/audio`,
    );
    expect(audio.body.data).toEqual({ version: 0, assets: [] });
  });

  it('生成配音：写入真实时长与音频资产、按新时长串排非手动对白、手动对白只延长不移动，可试听 WAV', async () => {
    const { project } = await setupProject();

    const gen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      confirmed: true,
    });
    expect(gen.status).toBe(200);
    const result = gen.body.data;
    expect(result.skipped).toEqual([]);
    expect(result.generated.map((item) => item.dialogueId)).toEqual(['dlg-1', 'dlg-2', 'dlg-3', 'dlg-4']);
    for (const item of result.generated) {
      expect(item.providerId).toBe('local-tone');
      expect(item.voiceId).toBe('voice-warm');
      expect(item.language).toBe('zh');
      expect(item.durationMs).toBeGreaterThan(0);
      expect(item.audioAssetId).toMatch(/^audio-[0-9a-f]{16}-\d{3}$/);
    }

    const f1 = floorFramesOf(result.generated[0]!.durationMs);
    const f2 = floorFramesOf(result.generated[1]!.durationMs);
    const f3 = floorFramesOf(result.generated[2]!.durationMs);
    const f4 = floorFramesOf(result.generated[3]!.durationMs);
    expect(f3).toBeLessThan(200);
    expect(f4).toBeGreaterThan(20);

    expect(result.generated.map((item) => item.durationFrames)).toEqual([f1, f2, 200, f4]);
    expect(result.generated.map((item) => item.startFrame)).toEqual([0, f1 + 15, 500, 900]);

    const stage = result.stage;
    expect(clipById(stage, 'dlg-1')).toMatchObject({
      type: 'dialogue',
      clipId: 'dlg-1',
      startFrame: 0,
      durationFrames: f1,
      audioAssetId: result.generated[0]!.audioAssetId,
      manuallyTimed: false,
      text: '你回来了？',
      speakerName: '小明',
      characterInstanceId: 'ci-1',
    });
    expect(clipById(stage, 'dlg-2')).toMatchObject({
      startFrame: f1 + 15,
      durationFrames: f2,
      audioAssetId: result.generated[1]!.audioAssetId,
    });
    expect(clipById(stage, 'dlg-3')).toMatchObject({
      startFrame: 500,
      durationFrames: 200,
      audioAssetId: result.generated[2]!.audioAssetId,
      manuallyTimed: true,
    });
    expect(clipById(stage, 'dlg-4')).toMatchObject({
      startFrame: 900,
      durationFrames: f4,
      audioAssetId: result.generated[3]!.audioAssetId,
      manuallyTimed: true,
    });
    expect(clipById(stage, 'sub-1')).toEqual({
      type: 'subtitle',
      clipId: 'sub-1',
      startFrame: 0,
      durationFrames: 60,
      text: '字幕不参与配音',
    });
    expect(stage.scenes[0]?.clips.map((clip) => clip.clipId)).toEqual(['dlg-1', 'dlg-2', 'dlg-3', 'dlg-4', 'sub-1']);

    expect(result.sceneDurations).toEqual([{ sceneId: 'scene-1', durationFrames: 960 }]);
    expect(result.sceneDurations[0]?.durationFrames).toBe(sceneDurationFrames(stage.scenes[0]!));
    expect(result.projectDurationFrames).toBe(960);
    expect(result.projectDurationFrames).toBe(projectDurationFrames(stage));

    expect(result.audio.version).toBe(1);
    expect(result.audio.assets).toHaveLength(4);
    for (const [index, item] of result.generated.entries()) {
      const asset = result.audio.assets[index]!;
      expect(asset).toMatchObject({
        id: item.audioAssetId,
        filePath: `audio/${item.audioAssetId}.wav`,
        durationMs: item.durationMs,
        sampleRate: 16000,
        channels: 1,
        format: 'wav',
        providerId: 'local-tone',
        voiceId: 'voice-warm',
        speed: 1,
        language: 'zh',
        sourceDialogueId: item.dialogueId,
        status: 'ready',
        envelopeFps: 30,
      });
      expect(asset.textHash).toMatch(/^[0-9a-f]{16}$/);
      expect(item.audioAssetId).toContain(String(asset.textHash));
      expect(Array.isArray(asset.envelope)).toBe(true);
    }

    const storedAudio = await api<{ data: { version: number; assets: unknown[] } }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/audio`,
    );
    expect(storedAudio.body.data.version).toBe(1);
    expect(storedAudio.body.data.assets).toHaveLength(4);
    const storedStage = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(storedStage.body.data).toEqual(stage);

    // 试听接口返回真实 WAV，并禁用缓存。
    const audioId = result.generated[0]!.audioAssetId;
    const wav = await api(ctx.app, 'GET', `/api/projects/${project.id}/audio/${audioId}`);
    expect(wav.status).toBe(200);
    expect(String(wav.headers['content-type'])).toContain('audio/wav');
    expect(String(wav.headers['cache-control'])).toBe('no-store');
    expect(wav.raw.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.raw.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(Number(wav.headers['content-length'])).toBe(wav.raw.length);
    const missingAudio = await api(ctx.app, 'GET', `/api/projects/${project.id}/audio/audio-missing`);
    expect(missingAudio.status).toBe(404);
    expect(errorOf(missingAudio.body).code).toBe('ASSET_NOT_FOUND');
    expect(errorOf(missingAudio.body).message).toBe('音频资产不存在或已被移除。');

    // 计划预览反映生成后的结果：全部已有音频、位置与时长按时间轴实际值展示。
    const plan = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {});
    expect(plan.status).toBe(200);
    const planned = plan.body.data;
    expect(planned.replacingCount).toBe(4);
    expect(planned.protectedCount).toBe(2);
    expect(planned.projectDurationFrames).toBe(960);
    expect(planned.dialogues.map((item) => item.hasAudio)).toEqual([true, true, true, true]);
    expect(planned.dialogues.map((item) => item.currentStartFrame)).toEqual([0, f1 + 15, 500, 900]);
    expect(planned.dialogues.map((item) => item.currentDurationFrames)).toEqual([f1, f2, 200, f4]);

    // 只重新生成 dlg-1：新增资产、旧资产标记 superseded 不删除，其余对白重新串排，手动对白仍不移动。
    const regen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      dialogueIds: ['dlg-1'],
      confirmed: true,
    });
    expect(regen.status).toBe(200);
    const regenResult = regen.body.data;
    expect(regenResult.generated).toHaveLength(1);
    expect(regenResult.skipped).toEqual([]);
    expect(regenResult.audio.version).toBe(2);
    expect(regenResult.audio.assets).toHaveLength(5);
    const newId = regenResult.generated[0]!.audioAssetId;
    expect(newId).not.toBe(audioId);
    expect(newId).toMatch(/-005$/);
    const oldAsset = regenResult.audio.assets.find((asset) => asset.id === audioId)!;
    expect(oldAsset.status).toBe('superseded');
    const newAsset = regenResult.audio.assets.find((asset) => asset.id === newId)!;
    expect(newAsset).toMatchObject({ status: 'ready', sourceDialogueId: 'dlg-1', providerId: 'local-tone' });
    expect(
      regenResult.audio.assets
        .filter((asset) => asset.status === 'ready')
        .map((asset) => asset.sourceDialogueId)
        .sort(),
    ).toEqual(['dlg-1', 'dlg-2', 'dlg-3', 'dlg-4']);

    const newFloor1 = floorFramesOf(regenResult.generated[0]!.durationMs);
    expect(regenResult.generated[0]).toMatchObject({
      dialogueId: 'dlg-1',
      audioAssetId: newId,
      startFrame: 0,
      durationFrames: newFloor1,
    });
    expect(clipById(regenResult.stage, 'dlg-1')).toMatchObject({
      startFrame: 0,
      durationFrames: newFloor1,
      audioAssetId: newId,
    });
    expect(clipById(regenResult.stage, 'dlg-2')).toMatchObject({
      startFrame: newFloor1 + 15,
      audioAssetId: result.generated[1]!.audioAssetId,
    });
    expect(clipById(regenResult.stage, 'dlg-3')).toMatchObject({ startFrame: 500, durationFrames: 200 });
    expect(clipById(regenResult.stage, 'dlg-4')).toMatchObject({ startFrame: 900, durationFrames: f4 });
    expect(clipById(regenResult.stage, 'sub-1')).toMatchObject({ type: 'subtitle' });

    // 语言筛选后没有目标对白：generate 不写盘，返回跳过原因。
    const beforeEmpty = await api<{ data: { version: number; assets: unknown[] } }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/audio`,
    );
    const emptyGen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      language: 'th',
      confirmed: true,
    });
    expect(emptyGen.status).toBe(200);
    expect(emptyGen.body.data.generated).toEqual([]);
    expect(emptyGen.body.data.skipped).toEqual([
      { dialogueId: '-', reason: '项目中没有符合当前语言筛选的可生成对白。' },
    ]);
    expect(emptyGen.body.data.audio).toEqual(beforeEmpty.body.data);
    expect(emptyGen.body.data.stage).toEqual(regenResult.stage);
    expect(emptyGen.body.data.projectDurationFrames).toBe(
      projectDurationFrames(regenResult.stage),
    );
  });
});

/** 第二个可合成引擎：复用本地音色的 WAV 合成，仅替换描述符以验证多引擎路由。 */
function createAltProvider(local: LocalToneProvider): TtsSynthesisProvider {
  const voiceMap: Record<string, string> = {
    'alt-zh': 'voice-bright',
    'alt-th': 'voice-thai-bright',
  };
  return {
    descriptor: {
      id: 'alt-voice',
      name: '备用测试引擎',
      description: '测试用第二引擎',
      languages: ['zh', 'th'],
      voices: [
        { id: 'alt-zh', name: '备用中文音色', language: 'zh' },
        { id: 'alt-th', name: '备用泰语音色', language: 'th' },
      ],
      defaultVoiceId: 'alt-zh',
      defaultVoiceByLanguage: { zh: 'alt-zh', th: 'alt-th' },
      minSpeed: 0.5,
      maxSpeed: 2,
      defaultSpeed: 1,
    },
    async synthesize(request) {
      const mapped = voiceMap[request.voiceId];
      if (!mapped) throw new Error(`未预期的音色：${request.voiceId}`);
      return local.synthesize({ ...request, voiceId: mapped });
    },
  };
}

describe('TTS 角色级引擎 / 音色 / 语速与本次请求覆盖优先级', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    const local = new LocalToneProvider();
    ctx = await createTestContext({
      ttsProviders: new TtsProviderRegistry([local, createAltProvider(local)]),
    });
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function setupProjectWithCharacterVoice(): Promise<{ project: Project; stage: ProjectStage }> {
    const group = await createGroup(ctx.app, '角色配音组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const project = await createProject(ctx.app, '角色配音项目');
    await linkGroup(ctx.app, project.id, group.groupId);
    const stage = buildStage(character.assetId);
    const scene = stage.scenes[0]!;
    scene.characters[0] = {
      ...scene.characters[0]!,
      providerId: 'alt-voice',
      voiceId: 'alt-zh',
      speed: 0.8,
    };
    const saved = await api<{ data: ProjectStage }>(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, stage);
    if (saved.status !== 200) throw new Error(`保存舞台失败：${saved.status} ${JSON.stringify(saved.body)}`);
    return { project, stage: saved.body.data };
  }

  it('人物属性中的配音引擎、音色与语速作为角色对白的默认路由', async () => {
    const { project } = await setupProjectWithCharacterVoice();

    const planRes = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {});
    expect(planRes.status).toBe(200);
    const plan = planRes.body.data;
    const byId = new Map(plan.dialogues.map((item) => [item.dialogueId, item]));
    expect(byId.get('dlg-1')).toMatchObject({
      providerId: 'alt-voice',
      providerName: '备用测试引擎',
      voiceId: 'alt-zh',
      voiceName: '备用中文音色',
    });
    expect(byId.get('dlg-2')).toMatchObject({ providerId: 'local-tone', voiceId: 'voice-warm' });
    expect(plan.routing).toEqual([
      expect.objectContaining({ providerId: 'alt-voice', voiceId: 'alt-zh', count: 1 }),
      expect.objectContaining({ providerId: 'local-tone', voiceId: 'voice-warm', count: 3 }),
    ]);

    const gen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      confirmed: true,
    });
    expect(gen.status).toBe(200);
    const asset = gen.body.data.audio.assets.find((item) => item.sourceDialogueId === 'dlg-1');
    expect(asset).toMatchObject({ providerId: 'alt-voice', voiceId: 'alt-zh', speed: 0.8 });
  });

  it('配音弹窗显式选择的引擎 / 音色 / 语速覆盖角色默认设置；只选音色时跟随音色所属引擎', async () => {
    const { project } = await setupProjectWithCharacterVoice();

    const gen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      providerId: 'local-tone',
      voiceId: 'voice-bright',
      speed: 1.25,
      confirmed: true,
    });
    expect(gen.status).toBe(200);
    expect(gen.body.data.generated[0]).toMatchObject({ providerId: 'local-tone', voiceId: 'voice-bright' });
    const asset = gen.body.data.audio.assets.find((item) => item.sourceDialogueId === 'dlg-1');
    expect(asset).toMatchObject({ providerId: 'local-tone', voiceId: 'voice-bright', speed: 1.25 });

    // 只传音色不传引擎：即使角色默认配置了 alt-voice，也应按所选音色所属的引擎路由。
    const voiceOnly = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      voiceId: 'voice-calm',
    });
    expect(voiceOnly.status).toBe(200);
    expect(voiceOnly.body.data.dialogues.find((item) => item.dialogueId === 'dlg-1')).toMatchObject({
      providerId: 'local-tone',
      voiceId: 'voice-calm',
    });

    // 显式引擎与音符不属于同一引擎时明确报错，不静默换音色。
    const mismatch = await api(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      providerId: 'alt-voice',
      voiceId: 'voice-bright',
    });
    expect(mismatch.status).toBe(502);
    expect(errorOf(mismatch.body).code).toBe('TTS_FAILED');
    expect(errorOf(mismatch.body).message).toContain('不属于 TTS 引擎');
  });

  it('逐句设置按句覆盖引擎与音色并写回对白，恢复自动后清除已保存覆盖', async () => {
    const { project } = await setupProjectWithCharacterVoice();
    const settings = [
      { dialogueId: 'dlg-1', language: 'zh', providerId: 'local-tone', voiceId: 'voice-calm' },
      { dialogueId: 'dlg-2', providerId: 'alt-voice', voiceId: 'alt-zh' },
    ];

    const perRow = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      dialogueSettings: settings,
    });
    expect(perRow.status).toBe(200);
    const byId = new Map(perRow.body.data.dialogues.map((item) => [item.dialogueId, item]));
    expect(byId.get('dlg-1')).toMatchObject({ providerId: 'local-tone', voiceId: 'voice-calm', language: 'zh' });
    expect(byId.get('dlg-2')).toMatchObject({ providerId: 'alt-voice', voiceId: 'alt-zh' });
    expect(byId.get('dlg-3')).toMatchObject({ providerId: 'local-tone', voiceId: 'voice-warm' });

    const mismatch = await api(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      dialogueSettings: [{ dialogueId: 'dlg-1', providerId: 'alt-voice', voiceId: 'voice-calm' }],
    });
    expect(mismatch.status).toBe(502);
    expect(errorOf(mismatch.body).message).toContain('不属于 TTS 引擎');

    const gen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      dialogueSettings: settings,
      dialogueIds: ['dlg-1', 'dlg-2'],
      confirmed: true,
    });
    expect(gen.status).toBe(200);
    expect(gen.body.data.generated.map((item) => item.dialogueId)).toEqual(['dlg-1', 'dlg-2']);
    expect(gen.body.data.generated[0]).toMatchObject({
      providerId: 'local-tone',
      voiceId: 'voice-calm',
      language: 'zh',
    });
    expect(gen.body.data.generated[1]).toMatchObject({ providerId: 'alt-voice', voiceId: 'alt-zh' });

    const saved = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(clipById(saved.body.data, 'dlg-1')).toMatchObject({
      providerId: 'local-tone',
      voiceId: 'voice-calm',
      language: 'zh',
    });
    expect(clipById(saved.body.data, 'dlg-2')).toMatchObject({ providerId: 'alt-voice', voiceId: 'alt-zh' });

    const reopened = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {});
    const reopenedById = new Map(reopened.body.data.dialogues.map((item) => [item.dialogueId, item]));
    expect(reopenedById.get('dlg-1')).toMatchObject({
      providerId: 'local-tone',
      voiceId: 'voice-calm',
      savedProviderId: 'local-tone',
      savedVoiceId: 'voice-calm',
    });

    // 条目存在但未填引擎 / 音色：该句恢复自动，忽略对白上的旧覆盖并回落到角色默认设置。
    const reset = await api<{ data: TtsPlan }>(ctx.app, 'POST', `/api/projects/${project.id}/tts/plan`, {
      dialogueSettings: [{ dialogueId: 'dlg-1' }],
    });
    expect(reset.status).toBe(200);
    expect(reset.body.data.dialogues.find((item) => item.dialogueId === 'dlg-1')).toMatchObject({
      providerId: 'alt-voice',
      voiceId: 'alt-zh',
    });

    const resetGen = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      dialogueSettings: [{ dialogueId: 'dlg-1' }],
      dialogueIds: ['dlg-1'],
      confirmed: true,
    });
    expect(resetGen.status).toBe(200);
    expect(resetGen.body.data.generated[0]).toMatchObject({ providerId: 'alt-voice', voiceId: 'alt-zh' });
    const cleared = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(clipById(cleared.body.data, 'dlg-1')).not.toHaveProperty('providerId');
    expect(clipById(cleared.body.data, 'dlg-1')).not.toHaveProperty('voiceId');
    expect(clipById(cleared.body.data, 'dlg-1')).toMatchObject({ language: 'zh' });
  });
});
