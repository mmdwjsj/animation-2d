import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sceneDurationFrames } from '@animation/animation-core';
import {
  detectSubtitleLanguage,
  resampleFrames,
  subtitleLineHeight,
  wrapSubtitle,
  type AudioAssetFile,
  type CharacterAsset,
  type Project,
  type ProjectStage,
  type RenderConfig,
  type RenderJob,
  type RenderValidation,
  type StageClip,
} from '@animation/shared';
import { buildApp } from '../app';
import { ContentStore } from '../services/contentStore';
import { LibraryService } from '../services/libraryService';
import { MaterialService } from '../services/materialService';
import { ProjectStore } from '../services/projectStore';
import { LocalToneProvider } from '../services/tts/localToneProvider';
import { TtsProviderRegistry } from '../services/tts/provider';
import {
  api,
  createCharacterFixture,
  createGroup,
  createProject,
  createSceneFixture,
  createTestContext,
  errorOf,
  getAssetDetail,
  linkGroup,
  publishAsset,
  saveDescriptor,
  waitFor,
  type CharacterFixture,
  type SceneFixture,
  type TestContext,
} from '../test/support';
import { buildCompositionProps } from './buildCompositionProps';
import { frameAtFrame, type RenderFrameChunk } from './composition/props';
import { buildMuxArgs, muxAudio } from './muxAudio';
import { SNAPSHOT_ID_PATTERN, createExportSnapshot, loadSnapshot, verifySnapshotFiles } from './snapshot';

const LONG_TEXT = '这是一段很长的对白用来验证字幕自动换行逻辑是否正确';

const RENDER_CONFIG: RenderConfig = {
  fileName: 'demo',
  resolution: '720x1280',
  fps: 30,
  quality: 'draft',
  outputDir: 'renders',
  scope: 'all',
};

const TRANSITION_WARNING =
  '已启用 1 处场景转场（交叉淡化）；转场不增加视频时长，音频按原全局时间轴播放，不做淡化。';

interface GenerateResponse {
  stage: ProjectStage;
  audio: AudioAssetFile;
  generated: Array<{
    dialogueId: string;
    audioAssetId: string;
    startFrame: number;
    durationFrames: number;
    durationMs: number;
  }>;
}

/** 两场景舞台：客厅（对白 dlg-1）+ 走廊（对白 dlg-2，开头 12 帧交叉淡化转场）。 */
function buildStage(input: { sceneAssetId: string; characterId: string }): ProjectStage {
  const clips: StageClip[] = [
    {
      type: 'dialogue',
      clipId: 'dlg-1',
      startFrame: 0,
      durationFrames: 60,
      characterInstanceId: 'ci-1',
      speakerName: '小明',
      text: LONG_TEXT,
      manuallyTimed: false,
    },
  ];
  return {
    version: 1,
    activeSceneId: 'scene-1',
    scenes: [
      {
        sceneId: 'scene-1',
        name: '客厅',
        backgroundAssetId: input.sceneAssetId,
        objects: [],
        characters: [
          {
            characterInstanceId: 'ci-1',
            characterId: input.characterId,
            name: '小明',
            defaultAnimationMode: 'image',
            x: 540,
            y: 1700,
            scale: 1,
            rotation: 0,
            depth: 0,
            flipX: false,
            zIndex: 20,
            visible: true,
          },
        ],
        clips,
        interactions: [],
        transition: null,
      },
      {
        sceneId: 'scene-2',
        name: '走廊',
        backgroundAssetId: input.sceneAssetId,
        objects: [],
        characters: [
          {
            characterInstanceId: 'ci-2',
            characterId: input.characterId,
            name: '小明',
            defaultAnimationMode: 'image',
            x: 540,
            y: 1700,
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
            clipId: 'dlg-2',
            startFrame: 0,
            durationFrames: 45,
            characterInstanceId: 'ci-2',
            speakerName: '小明',
            text: '第二场',
            manuallyTimed: false,
          },
        ],
        interactions: [],
        transition: { type: 'fade', durationFrames: 12 },
      },
    ],
  };
}

async function putStageOn(app: FastifyInstance, projectId: string, stage: ProjectStage): Promise<ProjectStage> {
  const res = await api<{ data: ProjectStage }>(app, 'PUT', `/api/projects/${projectId}/stage`, stage);
  if (res.status !== 200) throw new Error(`保存舞台失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

async function putStage(ctx: TestContext, projectId: string, stage: ProjectStage): Promise<ProjectStage> {
  return putStageOn(ctx.app, projectId, stage);
}

function findChunk(chunks: readonly RenderFrameChunk[], frame: number): RenderFrameChunk {
  const chunk = chunks.find((item) => frame >= item.fromFrame && frame < item.toFrame);
  if (!chunk) throw new Error(`没有帧块覆盖帧 ${frame}`);
  return chunk;
}

describe('渲染导出：只读校验、不可变快照、inputProps 编译与任务生命周期', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext({
      ttsProviders: new TtsProviderRegistry([new LocalToneProvider()]),
      renderCreateBundle: async () => {
        throw new Error('测试注入：跳过 Remotion 打包');
      },
    });
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function setupRenderProject(): Promise<{
    project: Project;
    sceneAsset: SceneFixture;
    character: CharacterFixture;
  }> {
    const group = await createGroup(ctx.app, '渲染素材组');
    const sceneAsset = await createSceneFixture(ctx.app, group.groupId, '客厅背景');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const project = await createProject(ctx.app, '渲染项目');
    await linkGroup(ctx.app, project.id, group.groupId);
    return { project, sceneAsset, character };
  }

  async function getValidation(projectId: string, query = ''): Promise<RenderValidation> {
    const res = await api<{ data: RenderValidation }>(
      ctx.app,
      'GET',
      `/api/projects/${projectId}/render/validate${query}`,
    );
    if (res.status !== 200) throw new Error(`导出校验失败：${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  }

  it('validate 汇总检查项：缺配音只提示不阻断、转场提示、范围与帧率换算，并拒绝非法参数', async () => {
    const { project, sceneAsset, character } = await setupRenderProject();
    await putStage(ctx, project.id, buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId }));

    // 客厅：dlg-1 结束 60 + 尾部 30 = 90；走廊：dlg-2 结束 45 + 尾部 30 = 75。
    const projectFrames = 165;
    const validation = await getValidation(project.id);
    expect(validation.projectId).toBe(project.id);
    expect(validation.sceneId).toBe('scene-1');
    expect(validation.scope).toBe('all');
    expect(validation.sceneCount).toBe(2);
    expect(validation.sceneSpans).toEqual([
      { sceneId: 'scene-1', sceneName: '客厅', startFrame: 0, durationFrames: 90, endFrame: 90 },
      { sceneId: 'scene-2', sceneName: '走廊', startFrame: 90, durationFrames: 75, endFrame: 165 },
    ]);
    expect(validation.projectDurationFrames).toBe(projectFrames);
    expect(validation.totalFrames).toBe(projectFrames);
    expect(validation.sceneTransitions).toEqual([
      { fromSceneName: '客厅', toSceneName: '走廊', durationFrames: 12, exportFrames: 12 },
    ]);
    expect(validation.canRender).toBe(true);
    expect(validation.issues).toEqual([]);
    const audioDetail = '2 条对白/音频没有可用音频（客厅 1 句、走廊 1 句），导出视频对应片段将无声音。';
    expect(validation.checks).toEqual([
      {
        id: 'project',
        label: '项目数据',
        ok: true,
        blocking: true,
        detail: '项目数据与舞台可读取，共 2 个场景，本次导出 2 个。',
      },
      {
        id: 'assets',
        label: '场景与素材',
        ok: true,
        blocking: true,
        detail: '2 个导出场景的素材、版本与舞台资源校验通过。',
      },
      { id: 'dialogues', label: '对白', ok: true, blocking: true, detail: '2 个场景共 2 条对白。' },
      { id: 'audio', label: '配音音频', ok: false, blocking: false, detail: audioDetail },
      {
        id: 'timeline',
        label: '时间轴',
        ok: true,
        blocking: true,
        detail: '2 个场景顺序拼接共 165 帧（5.50 秒）。',
      },
    ]);
    expect(validation.warnings).toEqual([audioDetail, TRANSITION_WARNING]);

    // 帧率只改变导出帧换算，不改变项目逻辑时间轴。
    const fps60 = await getValidation(project.id, '?fps=60');
    expect(fps60.totalFrames).toBe(resampleFrames(projectFrames, 60));
    expect(fps60.totalFrames).toBe(330);
    expect(fps60.projectDurationFrames).toBe(projectFrames);
    expect(fps60.sceneTransitions[0]?.exportFrames).toBe(24);
    const fps24 = await getValidation(project.id, '?fps=24');
    expect(fps24.totalFrames).toBe(132);

    // 仅当前场景：只保留激活场景与它的时间轴，去掉转场并提示被排除的场景。
    const active = await getValidation(project.id, '?scope=active');
    expect(active.scope).toBe('active');
    expect(active.sceneCount).toBe(1);
    expect(active.sceneSpans).toEqual([
      { sceneId: 'scene-1', sceneName: '客厅', startFrame: 0, durationFrames: 90, endFrame: 90 },
    ]);
    expect(active.sceneTransitions).toEqual([]);
    expect(active.projectDurationFrames).toBe(90);
    expect(active.totalFrames).toBe(90);
    expect(active.checks.find((item) => item.id === 'project')?.detail).toBe(
      '项目数据与舞台可读取，共 2 个场景，本次导出 1 个。',
    );
    expect(active.checks.find((item) => item.id === 'dialogues')?.detail).toBe('1 个场景共 1 条对白。');
    expect(active.checks.find((item) => item.id === 'timeline')?.detail).toBe(
      '1 个场景顺序拼接共 90 帧（3.00 秒）。',
    );
    expect(active.warnings).toEqual([
      '已选择仅导出当前场景，其余 1 个场景不会出现在视频中。',
      '1 条对白/音频没有可用音频（客厅 1 句），导出视频对应片段将无声音。',
    ]);

    for (const query of ['?fps=abc', '?fps=0', '?fps=-5']) {
      const badFps = await api(ctx.app, 'GET', `/api/projects/${project.id}/render/validate${query}`);
      expect(badFps.status).toBe(400);
      expect(errorOf(badFps.body)).toEqual({ code: 'VALIDATION_ERROR', message: '帧率参数不合法。' });
    }
    const badScope = await api(ctx.app, 'GET', `/api/projects/${project.id}/render/validate?scope=weird`);
    expect(badScope.status).toBe(400);
    expect(errorOf(badScope.body)).toEqual({ code: 'VALIDATION_ERROR', message: '导出范围参数不合法。' });
  });

  it('validate / POST /api/render 按阻断项拒绝：空舞台、无对白、孤立对白引用，并定位问题', async () => {
    const { project, sceneAsset, character } = await setupRenderProject();

    // 1) 空舞台：项目、素材、对白、时间轴四项阻断。
    const emptyValidation = await getValidation(project.id);
    expect(emptyValidation.canRender).toBe(false);
    expect(emptyValidation.sceneId).toBeNull();
    expect(emptyValidation.sceneCount).toBe(0);
    expect(emptyValidation.totalFrames).toBe(0);
    expect(emptyValidation.checks).toEqual([
      {
        id: 'project',
        label: '项目数据',
        ok: false,
        blocking: true,
        detail: '舞台里没有任何场景，请先创建场景或应用剧本。',
      },
      { id: 'assets', label: '场景与素材', ok: false, blocking: true, detail: '没有可导出的场景。' },
      { id: 'dialogues', label: '对白', ok: false, blocking: true, detail: '没有场景，无法检查对白。' },
      {
        id: 'audio',
        label: '配音音频',
        ok: true,
        blocking: false,
        detail: '导出范围内没有对白或音频 Clip，无需音频。',
      },
      { id: 'timeline', label: '时间轴', ok: false, blocking: true, detail: '没有场景，无法计算时间轴。' },
    ]);
    const blockedEmpty = await api(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: RENDER_CONFIG,
    });
    expect(blockedEmpty.status).toBe(400);
    expect(errorOf(blockedEmpty.body)).toEqual({
      code: 'VALIDATION_ERROR',
      message:
        '无法导出：项目数据（舞台里没有任何场景，请先创建场景或应用剧本。）；场景与素材（没有可导出的场景。）；对白（没有场景，无法检查对白。）；时间轴（没有场景，无法计算时间轴。）',
    });

    // 2) 有场景但没有任何 Clip → 仅对白阻断。
    const baseStage = buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId });
    const sceneWithoutClips: ProjectStage = {
      version: 1,
      activeSceneId: 'scene-1',
      scenes: [{ ...baseStage.scenes[0], clips: [] }],
    };
    await putStage(ctx, project.id, sceneWithoutClips);
    const noDialogue = await getValidation(project.id);
    expect(noDialogue.canRender).toBe(false);
    expect(noDialogue.checks.find((item) => item.id === 'dialogues')).toEqual({
      id: 'dialogues',
      label: '对白',
      ok: false,
      blocking: true,
      detail: '导出范围内没有任何对白，请先应用剧本或添加对白 Clip。',
    });
    expect(noDialogue.checks.find((item) => item.id === 'audio')?.ok).toBe(true);
    expect(noDialogue.checks.find((item) => item.id === 'timeline')?.detail).toBe(
      '1 个场景顺序拼接共 60 帧（2.00 秒）。',
    );
    const blockedNoDialogue = await api(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: RENDER_CONFIG,
    });
    expect(blockedNoDialogue.status).toBe(400);
    expect(errorOf(blockedNoDialogue.body)).toEqual({
      code: 'VALIDATION_ERROR',
      message: '无法导出：对白（导出范围内没有任何对白，请先应用剧本或添加对白 Clip。）',
    });

    // 3) 对白引用不存在的人物实例 → 对白与素材同时阻断，问题定位到 Clip。
    const orphanStage: ProjectStage = {
      version: 1,
      activeSceneId: 'scene-1',
      scenes: [
        {
          ...baseStage.scenes[0],
          characters: [],
          clips: [
            {
              type: 'dialogue',
              clipId: 'dlg-ghost',
              startFrame: 0,
              durationFrames: 60,
              characterInstanceId: 'ci-ghost',
              speakerName: '幽灵',
              text: '有人吗？',
              manuallyTimed: false,
            },
          ],
        },
      ],
    };
    await putStage(ctx, project.id, orphanStage);
    const orphan = await getValidation(project.id);
    expect(orphan.canRender).toBe(false);
    expect(orphan.checks.find((item) => item.id === 'dialogues')).toEqual({
      id: 'dialogues',
      label: '对白',
      ok: false,
      blocking: true,
      detail: '1 条对白引用了不存在的人物实例。',
    });
    const assetCheck = orphan.checks.find((item) => item.id === 'assets');
    expect(assetCheck?.ok).toBe(false);
    expect(assetCheck?.detail).toBe('发现 1 个问题：对白 Clip「dlg-ghost」引用的人物实例不存在：ci-ghost');
    expect(orphan.issues).toEqual([
      expect.objectContaining({
        code: 'clip_resource_missing',
        severity: 'error',
        sceneId: 'scene-1',
        clipId: 'dlg-ghost',
        characterInstanceId: 'ci-ghost',
        message: '对白 Clip「dlg-ghost」引用的人物实例不存在：ci-ghost',
      }),
    ]);
  });

  it('导出任务冻结不可变快照：buildCompositionProps 只读快照生成帧块、转场、字幕与音轨', async () => {
    const { project, sceneAsset, character } = await setupRenderProject();
    await putStage(ctx, project.id, buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId }));

    // 用本地离线引擎生成对白音频（真实时长回写进舞台）。
    const generated = await api<{ data: GenerateResponse }>(ctx.app, 'POST', '/api/tts/generate', {
      projectId: project.id,
      confirmed: true,
    });
    expect(generated.status).toBe(200);
    const dlg1 = generated.body.data.generated.find((item) => item.dialogueId === 'dlg-1');
    const dlg2 = generated.body.data.generated.find((item) => item.dialogueId === 'dlg-2');
    if (!dlg1 || !dlg2) throw new Error('TTS 生成结果缺少对应对白。');
    expect(dlg2.durationMs).toBeGreaterThan(500);

    // 追加一个引用生成音频的音频 Clip：音量 0.5，时长 15 帧 < 音频真实时长（验证按 Clip 截断）。
    const audioClip: StageClip = {
      type: 'audio',
      clipId: 'aud-1',
      startFrame: 150,
      durationFrames: 15,
      audioAssetId: dlg2.audioAssetId,
      name: '音效',
      volume: 0.5,
    };
    const ttsStage = generated.body.data.stage;
    const withAudioClip: ProjectStage = {
      ...ttsStage,
      scenes: ttsStage.scenes.map((scene) =>
        scene.sceneId === 'scene-1' ? { ...scene, clips: [...scene.clips, audioClip] } : scene,
      ),
    };
    const savedStage = await putStage(ctx, project.id, withAudioClip);

    const span1 = sceneDurationFrames(savedStage.scenes[0]);
    const span2 = sceneDurationFrames(savedStage.scenes[1]);
    const projectFrames = span1 + span2;
    expect(span2).toBe(60);

    const validation = await getValidation(project.id);
    expect(validation.canRender).toBe(true);
    expect(validation.projectDurationFrames).toBe(projectFrames);
    expect(validation.totalFrames).toBe(projectFrames);
    expect(validation.checks.find((item) => item.id === 'dialogues')?.detail).toBe('2 个场景共 2 条对白。');
    expect(validation.checks.find((item) => item.id === 'audio')).toEqual({
      id: 'audio',
      label: '配音音频',
      ok: true,
      blocking: false,
      detail: '3 条对白/音频均已生成音频，导出将包含音轨。',
    });
    expect(validation.warnings).toEqual([TRANSITION_WARNING]);

    const created = await api<{ data: RenderJob }>(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: RENDER_CONFIG,
    });
    expect(created.status).toBe(200);
    const job = created.body.data;
    expect(job.projectId).toBe(project.id);
    expect(job.snapshotId).toMatch(SNAPSHOT_ID_PATTERN);
    expect(job.totalFrames).toBe(projectFrames);
    expect(job.config).toEqual(RENDER_CONFIG);
    expect(job.outputFile).toBeNull();
    expect(job.error).toBeNull();
    expect(['preparing', 'rendering', 'failed']).toContain(job.stage);
    const snapshotId = job.snapshotId ?? '';
    const snapshotDir = path.resolve(ctx.dataDir, 'projects', project.id, 'snapshots', snapshotId);

    // 注入的打包步骤必然失败：任务如实停在 failed，绝不卡在渲染中或伪造进度。
    const failed = await waitFor(
      async () => (await api<{ data: RenderJob }>(ctx.app, 'GET', `/api/render/${job.id}`)).body.data,
      (value) => value.stage === 'failed',
    );
    expect(failed.error).toEqual({ code: 'RENDER_FAILED', message: '渲染环境打包失败，请检查 Remotion 依赖是否完整。' });
    expect(failed.message).toBe('渲染环境打包失败，请检查 Remotion 依赖是否完整。');
    expect(failed.progress).toBeNull();
    expect(failed.outputFile).toBeNull();
    expect(failed.framesRendered).toBe(0);
    expect(existsSync(path.join(snapshotDir, 'snapshot.json'))).toBe(true);

    // 读取快照：冻结的舞台、素材版本与音频文件。
    const store = new ProjectStore(ctx.dataDir);
    const contentStore = new ContentStore(path.join(ctx.dataDir, 'content'));
    const loaded = loadSnapshot(store, project.id, snapshotId);
    expect(path.resolve(loaded.snapshotDir)).toBe(snapshotDir);
    const { snapshot } = loaded;
    expect(snapshot.snapshotId).toBe(snapshotId);
    expect(snapshot.projectId).toBe(project.id);
    expect(snapshot.config).toEqual(RENDER_CONFIG);
    expect(snapshot.stage).toEqual(savedStage);
    expect(Object.keys(snapshot.assets).sort()).toEqual([character.assetId, sceneAsset.assetId].sort());
    const snapCharacter = snapshot.assets[character.assetId];
    const snapScene = snapshot.assets[sceneAsset.assetId];
    if (!snapCharacter || !snapScene) throw new Error('快照缺少预期素材。');
    expect(snapCharacter.kind).toBe('character');
    expect(snapCharacter.versionNumber).toBe(1);
    expect(snapCharacter.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(snapCharacter.files.map((file) => file.path)).toEqual(
      expect.arrayContaining([character.files.standing, character.files.sitting]),
    );
    expect(snapCharacter.descriptor).toEqual(JSON.parse(JSON.stringify(character.detail.descriptor)) as unknown);
    expect(snapScene.kind).toBe('scene');
    expect(snapScene.files.map((file) => file.path)).toContain(sceneAsset.descriptor.background!.file);

    expect(snapshot.audio.map((entry) => entry.asset.id)).toEqual([dlg1.audioAssetId, dlg2.audioAssetId]);
    for (const entry of snapshot.audio) {
      expect(entry.asset.status).toBe('ready');
      expect(entry.file).toBe(`audio/${entry.asset.id}.wav`);
      const sourceFile = path.join(ctx.dataDir, 'projects', project.id, 'audio', `${entry.asset.id}.wav`);
      const snapshotFile = path.join(snapshotDir, entry.file);
      expect(existsSync(snapshotFile)).toBe(true);
      expect(readFileSync(snapshotFile).equals(readFileSync(sourceFile))).toBe(true);
    }
    expect(verifySnapshotFiles(snapshot, snapshotDir, contentStore)).toEqual([]);

    // 快照创建后再发布人物 v2、修改舞台：快照内容必须保持冻结不变。
    const latestDetail = await getAssetDetail(ctx.app, character.assetId);
    const v2Descriptor = structuredClone(latestDetail.descriptor) as CharacterAsset;
    v2Descriptor.image!.poses[0]!.name = '站立 v2';
    await saveDescriptor(ctx.app, character.assetId, v2Descriptor);
    const republished = await publishAsset(ctx.app, character.assetId, '发布 v2');
    expect(republished.record.currentVersion).toBe(2);
    await putStage(ctx, project.id, {
      ...savedStage,
      scenes: savedStage.scenes.map((scene) => ({ ...scene, name: `${scene.name}（已改）` })),
    });
    const onDisk = JSON.parse(readFileSync(path.join(snapshotDir, 'snapshot.json'), 'utf8')) as {
      stage: ProjectStage;
      assets: Record<string, { versionNumber: number; descriptor: { image?: { poses: Array<{ name?: string }> } } }>;
    };
    expect(onDisk.stage).toEqual(savedStage);
    expect(onDisk.assets[character.assetId]?.versionNumber).toBe(1);
    expect(onDisk.assets[character.assetId]?.descriptor.image?.poses[0]?.name).toBe('站立');
    expect(loadSnapshot(store, project.id, snapshotId).snapshot.stage).toEqual(savedStage);

    // 只读快照编译 Remotion inputProps。
    const { props, audioTracks, frameChunkCount, propsBytes } = buildCompositionProps({
      snapshot,
      snapshotDir,
      contentStore,
    });
    expect(props.width).toBe(720);
    expect(props.height).toBe(1280);
    expect(props.fps).toBe(30);
    expect(props.logicalWidth).toBe(1080);
    expect(props.logicalHeight).toBe(1920);
    expect(props.durationInFrames).toBe(projectFrames);
    expect(frameChunkCount).toBe(props.frameChunks.length);
    expect(propsBytes).toBe(Buffer.byteLength(JSON.stringify(props), 'utf8'));

    const chunks = props.frameChunks;
    expect(chunks.length).toBeGreaterThan(1);
    let covered = 0;
    for (const chunk of chunks) {
      expect(chunk.fromFrame).toBe(covered);
      expect(chunk.toFrame).toBeGreaterThan(chunk.fromFrame);
      covered = chunk.toFrame;
    }
    expect(covered).toBe(projectFrames);
    expect(frameAtFrame(props, 0)).toBe(chunks[0]?.frame);
    expect(frameAtFrame(props, -3)).toBe(chunks[0]?.frame);
    expect(frameAtFrame(props, projectFrames + 99)).toBe(chunks[chunks.length - 1]?.frame);

    const bgKey = `${sceneAsset.assetId}:${sceneAsset.descriptor.background!.file}`;
    const standingKey = `${character.assetId}:${character.files.standing}`;
    expect(Object.keys(props.assets)).toEqual(expect.arrayContaining([bgKey, standingKey]));
    const standingUri = props.assets[standingKey] ?? '';
    expect(standingUri).toMatch(/^data:image\/svg\+xml;base64,/);
    const decodedSvg = Buffer.from(standingUri.split(',')[1] ?? '', 'base64').toString('utf8');
    expect(decodedSvg).toContain('<svg');

    // 第一帧：客厅背景 + 站立姿态图层（仿射矩阵与工作台求值一致）+ 自动断行字幕。
    const firstFrame = findChunk(chunks, 0).frame;
    expect(firstFrame.background).toBe(bgKey);
    expect(firstFrame.transition).toBeUndefined();
    expect(firstFrame.layers).toHaveLength(1);
    const characterLayer = firstFrame.layers[0];
    expect(characterLayer.src).toMatch(new RegExp(`^${character.assetId}:files/[0-9a-f]{16}\\.svg$`));
    expect(Object.prototype.hasOwnProperty.call(props.assets, characterLayer.src)).toBe(true);
    expect(characterLayer.width).toBe(100);
    expect(characterLayer.height).toBe(200);
    expect(characterLayer.opacity).toBe(1);
    expect(characterLayer.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, tx: 490, ty: 1500 });
    expect(firstFrame.subtitle).toEqual({
      text: LONG_TEXT,
      speakerName: '小明',
      lines: wrapSubtitle(LONG_TEXT, detectSubtitleLanguage(LONG_TEXT), 18),
      lineHeight: subtitleLineHeight('zh', 36),
      language: 'zh',
    });
    expect(firstFrame.subtitle?.lines.length).toBeGreaterThanOrEqual(2);
    expect(firstFrame.subtitle?.lines.join('')).toBe(LONG_TEXT);

    // 第二场开头 12 帧交叉淡化：上一场最后一帧定格作为 previous，不插入额外帧。
    const transitionStart = findChunk(chunks, span1).frame;
    expect(transitionStart.transition).toBeDefined();
    expect(transitionStart.transition?.opacity).toBeCloseTo(1 / 12, 10);
    expect(transitionStart.transition?.previous).toEqual({
      background: bgKey,
      layers: [
        {
          src: standingKey,
          width: 100,
          height: 200,
          matrix: { a: 1, b: 0, c: 0, d: 1, tx: 490, ty: 1500 },
          opacity: 1,
        },
      ],
      subtitle: null,
    });
    expect(transitionStart.subtitle).toEqual({
      text: '第二场',
      speakerName: '小明',
      lines: ['第二场'],
      lineHeight: subtitleLineHeight('zh', 36),
      language: 'zh',
    });
    expect(transitionStart.layers[0]?.src).toMatch(new RegExp(`^${character.assetId}:`));
    expect(findChunk(chunks, span1 + 11).frame.transition?.opacity).toBe(1);
    expect(findChunk(chunks, span1 + 12).frame.transition).toBeUndefined();
    const lastFrame = findChunk(chunks, projectFrames - 1).frame;
    expect(lastFrame.subtitle).toBeNull();
    expect(lastFrame.transition).toBeUndefined();
    expect(lastFrame.layers[0]?.src).toBe(standingKey);

    // 音轨：对白按全局时间轴起始毫秒；音频 Clip 按音量 0.5 与 15 帧截断；第二场对白偏移到 span1。
    const dlg1Asset = generated.body.data.audio.assets.find((asset) => asset.id === dlg1.audioAssetId);
    const dlg2Asset = generated.body.data.audio.assets.find((asset) => asset.id === dlg2.audioAssetId);
    expect(dlg1Asset?.durationMs).toBe(dlg1.durationMs);
    expect(dlg2Asset?.durationMs).toBe(dlg2.durationMs);
    const dlg1File = path.resolve(snapshotDir, 'audio', `${dlg1.audioAssetId}.wav`);
    const dlg2File = path.resolve(snapshotDir, 'audio', `${dlg2.audioAssetId}.wav`);
    expect(audioTracks).toEqual([
      { file: dlg1File, startMs: 0, durationMs: dlg1.durationMs, volume: 1 },
      { file: dlg2File, startMs: 5000, durationMs: 500, volume: 0.5 },
      { file: dlg2File, startMs: (span1 / 30) * 1000, durationMs: dlg2.durationMs, volume: 1 },
    ]);

    // 内容缺失探测：换空的 ContentStore 时全部素材文件都报告缺失；删除快照音频后仅报告该文件。
    const emptyContent = new ContentStore(path.join(ctx.dataDir, 'content-missing'));
    const totalFiles = Object.values(snapshot.assets).reduce((total, asset) => total + asset.files.length, 0);
    const missingAll = verifySnapshotFiles(snapshot, snapshotDir, emptyContent);
    expect(missingAll).toHaveLength(totalFiles);
    expect(missingAll).toContain(`${character.assetId}/${character.files.standing}`);
    const audioEntryFile = snapshot.audio[0]?.file ?? '';
    rmSync(path.join(snapshotDir, audioEntryFile));
    expect(verifySnapshotFiles(snapshot, snapshotDir, contentStore)).toEqual([audioEntryFile]);
  });

  it('快照读取与创建的错误路径：空舞台、非法 ID、不存在、任务不匹配与损坏文件', async () => {
    const { project, sceneAsset, character } = await setupRenderProject();
    const store = new ProjectStore(ctx.dataDir);
    const contentStore = new ContentStore(path.join(ctx.dataDir, 'content'));
    const library = new LibraryService(ctx.dataDir, contentStore, store);
    const material = new MaterialService(store, library);

    expect(() =>
      createExportSnapshot({
        store,
        material,
        library,
        contentStore,
        projectId: project.id,
        config: RENDER_CONFIG,
      }),
    ).toThrowError('没有可导出的场景，请先创建场景或应用剧本。');

    expect(() => loadSnapshot(store, project.id, 'not-a-snapshot')).toThrowError('快照 ID 不合法。');
    expect(() => loadSnapshot(store, project.id, 'snap-00000000-0000-4000-8000-000000000000')).toThrowError(
      '导出快照不存在或已被删除。',
    );

    await putStage(ctx, project.id, buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId }));
    const created = await api<{ data: RenderJob }>(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: RENDER_CONFIG,
    });
    expect(created.status).toBe(200);
    await waitFor(
      async () => (await api<{ data: RenderJob }>(ctx.app, 'GET', `/api/render/${created.body.data.id}`)).body.data,
      (value) => value.stage === 'failed',
    );
    const snapshotId = created.body.data.snapshotId ?? '';
    const snapshotsRoot = path.resolve(ctx.dataDir, 'projects', project.id, 'snapshots');
    const raw = readFileSync(path.join(snapshotsRoot, snapshotId, 'snapshot.json'), 'utf8');

    // 把快照 JSON 复制到另一个快照目录但保留原 snapshotId → 任务不匹配。
    const otherId = 'snap-11111111-1111-4111-8111-111111111111';
    const otherDir = path.join(snapshotsRoot, otherId);
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(path.join(otherDir, 'snapshot.json'), raw, 'utf8');
    expect(() => loadSnapshot(store, project.id, otherId)).toThrowError('导出快照与任务不匹配。');

    writeFileSync(path.join(otherDir, 'snapshot.json'), '{broken', 'utf8');
    expect(() => loadSnapshot(store, project.id, otherId)).toThrowError('导出快照无法读取，可能已损坏。');
  });

  it('导出请求校验与任务查询错误：非法配置、未知任务、未完成任务的文件不可下载', async () => {
    const { project, sceneAsset, character } = await setupRenderProject();
    await putStage(ctx, project.id, buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId }));

    const badFps = await api(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: { ...RENDER_CONFIG, fps: 25 },
    });
    expect(badFps.status).toBe(400);
    expect(errorOf(badFps.body)).toEqual({ code: 'VALIDATION_ERROR', message: '帧率只支持 24 / 30 / 60。' });

    const badName = await api(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: { ...RENDER_CONFIG, fileName: 'a/b' },
    });
    expect(badName.status).toBe(400);
    expect(errorOf(badName.body)).toEqual({
      code: 'VALIDATION_ERROR',
      message: '文件名只能包含中英文、数字、下划线和连字符。',
    });

    const badDir = await api(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: { ...RENDER_CONFIG, outputDir: '../escape' },
    });
    expect(badDir.status).toBe(400);
    expect(errorOf(badDir.body)).toEqual({
      code: 'VALIDATION_ERROR',
      message: '输出目录必须位于项目 renders/ 内。',
    });

    const badProject = await api(ctx.app, 'POST', '/api/render', {
      projectId: 'not-a-uuid',
      config: RENDER_CONFIG,
    });
    expect(badProject.status).toBe(400);
    expect(errorOf(badProject.body).code).toBe('VALIDATION_ERROR');

    const unknownJob = await api(ctx.app, 'GET', '/api/render/00000000-0000-4000-8000-000000000000');
    expect(unknownJob.status).toBe(404);
    expect(errorOf(unknownJob.body)).toEqual({ code: 'NOT_FOUND', message: '导出任务不存在或已被删除。' });
    const unknownFile = await api(ctx.app, 'GET', '/api/render/00000000-0000-4000-8000-000000000000/file');
    expect(unknownFile.status).toBe(404);

    const created = await api<{ data: RenderJob }>(ctx.app, 'POST', '/api/render', {
      projectId: project.id,
      config: RENDER_CONFIG,
    });
    expect(created.status).toBe(200);
    const failed = await waitFor(
      async () => (await api<{ data: RenderJob }>(ctx.app, 'GET', `/api/render/${created.body.data.id}`)).body.data,
      (value) => value.stage === 'failed',
    );
    expect(failed.error?.code).toBe('RENDER_FAILED');
    const fileRes = await api(ctx.app, 'GET', `/api/render/${failed.id}/file`);
    expect(fileRes.status).toBe(400);
    expect(errorOf(fileRes.body)).toEqual({ code: 'VALIDATION_ERROR', message: '导出尚未完成，暂无可下载的文件。' });
  });

  it('进行中的任务拒绝同项目并发导出；服务重启把中断任务如实标记为失败且不再阻塞新任务', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'animation-server-test-'));
    let first: FastifyInstance | null = null;
    let second: FastifyInstance | null = null;
    try {
      first = await buildApp({ dataDir, renderCreateBundle: () => new Promise<string>(() => {}) });
      await first.ready();
      const group = await createGroup(first, '并发素材组');
      const sceneAsset = await createSceneFixture(first, group.groupId, '客厅背景');
      const character = await createCharacterFixture(first, group.groupId, '小明');
      const project = await createProject(first, '并发项目');
      await linkGroup(first, project.id, group.groupId);
      await putStageOn(first, project.id, buildStage({ sceneAssetId: sceneAsset.assetId, characterId: character.assetId }));

      const created = await api<{ data: RenderJob }>(first, 'POST', '/api/render', {
        projectId: project.id,
        config: RENDER_CONFIG,
      });
      expect(created.status).toBe(200);
      const stuck = await waitFor(
        async () => (await api<{ data: RenderJob }>(first!, 'GET', `/api/render/${created.body.data.id}`)).body.data,
        (value) => value.stage === 'rendering' && value.message === '正在准备渲染环境…',
      );
      expect(stuck.progress).toBeNull();
      expect(stuck.outputFile).toBeNull();

      const duplicate = await api(first, 'POST', '/api/render', { projectId: project.id, config: RENDER_CONFIG });
      expect(duplicate.status).toBe(400);
      expect(errorOf(duplicate.body)).toEqual({
        code: 'VALIDATION_ERROR',
        message: '该项目已有导出任务正在进行，请等待完成后再试。',
      });
      const fileWhileRunning = await api(first, 'GET', `/api/render/${stuck.id}/file`);
      expect(fileWhileRunning.status).toBe(400);
      expect(errorOf(fileWhileRunning.body)).toEqual({
        code: 'VALIDATION_ERROR',
        message: '导出尚未完成，暂无可下载的文件。',
      });

      // 模拟服务重启：关闭后在同一数据目录重新启动，中断的任务被如实标记为失败。
      await first.close();
      first = null;
      second = await buildApp({
        dataDir,
        renderCreateBundle: async () => {
          throw new Error('测试注入：跳过 Remotion 打包');
        },
      });
      await second.ready();
      const recovered = await api<{ data: RenderJob }>(second, 'GET', `/api/render/${stuck.id}`);
      expect(recovered.status).toBe(200);
      expect(recovered.body.data.stage).toBe('failed');
      expect(recovered.body.data.progress).toBeNull();
      expect(recovered.body.data.message).toBe('服务重启导致导出中断，请重新导出。');
      expect(recovered.body.data.error).toEqual({
        code: 'RENDER_FAILED',
        message: '服务重启导致导出中断，请重新导出。',
      });
      const recoveredFile = await api(second, 'GET', `/api/render/${stuck.id}/file`);
      expect(recoveredFile.status).toBe(400);

      // 中断的任务不再阻塞同项目的新导出。
      const retried = await api<{ data: RenderJob }>(second, 'POST', '/api/render', {
        projectId: project.id,
        config: RENDER_CONFIG,
      });
      expect(retried.status).toBe(200);
      expect(retried.body.data.id).not.toBe(stuck.id);
      await waitFor(
        async () => (await api<{ data: RenderJob }>(second!, 'GET', `/api/render/${retried.body.data.id}`)).body.data,
        (value) => value.stage === 'failed',
      );
    } finally {
      if (first) await first.close();
      if (second) await second.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('FFmpeg 音轨合成参数（buildMuxArgs）与失败处理', () => {
  it('无音轨时只做无损封装并禁用音频；有音轨时按全局毫秒延迟混音并补齐到视频时长', () => {
    expect(
      buildMuxArgs({ silentVideo: 'silent.mp4', outputFile: 'out.mp4', audioTracks: [], durationSeconds: 5 }),
    ).toEqual([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'silent.mp4',
      '-map',
      '0:v:0',
      '-c:v',
      'copy',
      '-an',
      '-movflags',
      '+faststart',
      'out.mp4',
    ]);

    const args = buildMuxArgs({
      silentVideo: 'silent.mp4',
      outputFile: 'out.mp4',
      durationSeconds: 9,
      audioTracks: [
        { file: 'a.wav', startMs: 0, durationMs: 1234, volume: 1 },
        { file: 'b.wav', startMs: 1500.4, durationMs: 800, volume: 0.5 },
      ],
    });
    const filterIndex = args.indexOf('-filter_complex');
    expect(filterIndex).toBeGreaterThan(0);
    const filter =
      '[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.000,atrim=0:1.234,asetpts=PTS-STARTPTS,adelay=0:all=1[a0];' +
      '[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.500,atrim=0:0.800,asetpts=PTS-STARTPTS,adelay=1500:all=1[a1];' +
      '[a0][a1]amix=inputs=2:duration=longest:normalize=0,atrim=0:9.000,apad=whole_dur=9.000,aresample=48000,aformat=channel_layouts=stereo[aout]';
    expect(args[filterIndex + 1]).toBe(filter);
    expect(args).toEqual([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'silent.mp4',
      '-i',
      'a.wav',
      '-i',
      'b.wav',
      '-filter_complex',
      filter,
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      'out.mp4',
    ]);

    // 越界参数夹取：负起始时间钳到 0，音量钳到 [0,2]，时长下限 0.1 秒。
    const clamped = buildMuxArgs({
      silentVideo: 'silent.mp4',
      outputFile: 'out.mp4',
      durationSeconds: 0,
      audioTracks: [{ file: 'a.wav', startMs: -120, durationMs: 10, volume: 9 }],
    });
    const clampedFilter = clamped[clamped.indexOf('-filter_complex') + 1] ?? '';
    expect(clampedFilter).toContain('volume=2.000,atrim=0:0.010,asetpts=PTS-STARTPTS,adelay=0:all=1[a0]');
    expect(clampedFilter).toContain('atrim=0:0.100,apad=whole_dur=0.100');
  });

  it('FFmpeg 不可用时抛出可定位的渲染错误，绝不静默成功', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'animation-mux-test-'));
    try {
      const options = {
        silentVideo: path.join(dir, 'missing.mp4'),
        outputFile: path.join(dir, 'renders', 'out.mp4'),
        audioTracks: [],
        durationSeconds: 1,
        ffmpegPath: path.join(dir, 'no-such-ffmpeg.exe'),
      };
      await expect(muxAudio(options)).rejects.toMatchObject({ code: 'RENDER_FAILED' });
      await expect(muxAudio(options)).rejects.toThrow(/^音频合成失败：/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
