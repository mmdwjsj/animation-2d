import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { getStateAtFrame, sceneDurationFrames, type AnimationProjectLike } from '@animation/animation-core';
import { detectSubtitleLanguage, wrapSubtitle } from '@animation/shared';
import { buildApp } from './app';

/**
 * V1.2.1 阶段九：全量回归验收（PRD 14 / 15.5 / 阶段表第 9 项）。
 *
 * 与阶段七回归的区别：这里验证的是「动态姿态体系全面接入之后」，
 * V1.0 原有动画能力与素材管理能力没有发生行为漂移。
 * 做法是同一个服务内同时建立「基线项目」（旧解析通道）与「姿态项目」
 * （真实动态姿态人物 + 剧本姿态目录通道），跑完剧本 → 时间轴 → TTS →
 * 嘴型/字幕逐帧求值 → 导出检查 → MP4 任务，逐字段对比两者结果。
 */

const roots: string[] = [];
const apps: FastifyInstance[] = [];

const ACCEPTANCE_SCRIPT = [
  '# 场景：客厅',
  '',
  '# 角色：老王、小李',
  '',
  '老王（坐着）：你回来了？',
  '小李（站着）：我的蛋糕呢？',
  '老王：我不知道啊。',
  '小李：那你嘴角的奶油是什么？',
  '老王（站着）：这是牙膏！',
].join('\n');

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-regression-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({
    dataDir,
    renderEntryPoint: path.join(root, 'missing-entry.tsx'),
    renderBrowserExecutable: null,
  });
  apps.push(app);

  // V1.2.2 严格按组：把内置 V1.0 素材真正迁入默认组，项目关联默认组后才可见。
  const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
  expect(migrated.statusCode).toBe(200);
  return { app, dataDir, root };
}

async function createProject(app: FastifyInstance, name: string): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

/** 最小合法 PNG：服务端会真实解析 magic bytes 与尺寸。 */
function png(width = 360, height = 600): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

/** 真实全局人物：默认两姿态改名 + 自定义姿态，姿态图片真实落盘。 */
async function createCharacterWithPoses(app: FastifyInstance): Promise<string> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name: '老王', mode: 'full_image' },
  });
  expect(created.statusCode).toBe(200);
  const id = created.json().data.descriptor.id as string;
  for (const [poseId, name] of [
    ['standing', '自然站立'],
    ['sitting', '正常坐姿'],
  ] as const) {
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/${poseId}`,
      payload: { name },
    });
    expect(renamed.statusCode).toBe(200);
  }
  const added = await app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses`,
    payload: { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' },
  });
  expect(added.statusCode).toBe(200);
  for (const poseId of ['standing', 'sitting', 'crouch_observe']) {
    const upload = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
      payload: { filename: 'full.png', base64: png().toString('base64') },
    });
    expect(upload.statusCode).toBe(200);
  }
  return id;
}

async function parseScript(app: FastifyInstance, projectId?: string): Promise<any> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/scripts/parse',
    payload: { text: ACCEPTANCE_SCRIPT, ...(projectId ? { projectId } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function importDraft(app: FastifyInstance, projectId: string, draft: any): Promise<void> {
  const unconfirmed = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/draft/import`,
    payload: { draft },
  });
  expect(unconfirmed.statusCode).toBe(400);
  const imported = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/draft/import`,
    payload: { draft, confirmed: true },
  });
  expect(imported.statusCode).toBe(200);
}

function animationOf(dataDir: string, projectId: string): any {
  return JSON.parse(readFileSync(path.join(dataDir, 'projects', projectId, 'animation', 'animation.json'), 'utf8'));
}

/** 去掉随机 ID 与 V1.2.1 新增的可选 poseId，只保留 V1.0 关心的数据。 */
function legacyShape(animation: any) {
  return animation.scenes.map((scene: any) => ({
    name: scene.name,
    characters: scene.characters.map((character: any) => ({
      name: character.name,
      posture: character.posture,
      eyeState: character.eyeState,
      mouthState: character.mouthState,
      visible: character.visible,
    })),
    dialogueEvents: scene.dialogueEvents.map((event: any) => ({
      characterId: scene.characters.findIndex((c: any) => c.id === event.characterId),
      text: event.text,
      posture: event.posture,
      startFrame: event.startFrame,
      durationFrames: event.durationFrames,
      audioAssetId: Boolean(event.audioAssetId),
    })),
  }));
}

async function generateTts(app: FastifyInstance, projectId: string) {
  const blocked = await app.inject({
    method: 'POST',
    url: '/api/tts/generate',
    payload: { projectId, providerId: 'local-tone' },
  });
  expect(blocked.statusCode).toBe(400);
  const generated = await app.inject({
    method: 'POST',
    url: '/api/tts/generate',
    payload: { projectId, providerId: 'local-tone', confirmed: true },
  });
  expect(generated.statusCode).toBe(200);
  expect(generated.json().data.generated).toHaveLength(5);
  const audio = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/audio` });
  expect(audio.statusCode).toBe(200);
  return audio.json().data.assets as Array<{
    id: string;
    status: string;
    durationMs: number;
    envelope: number[];
  }>;
}

/** 导出任务在后台真实执行；等待终态，避免测试关闭服务后留下悬挂任务。 */
async function waitForJob(app: FastifyInstance, id: string): Promise<any> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await app.inject({ method: 'GET', url: `/api/render/${id}` });
    const job = response.json().data;
    if (!['preparing', 'rendering', 'muxing'].includes(job.stage)) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('导出任务未在预期时间内结束。');
}

function frameShape(state: any) {
  const strip = (item: any) => {
    const { poseId: _poseId, ...rest } = item;
    return rest;
  };
  return {
    frame: state.frame,
    fps: state.fps,
    sceneId: state.sceneId,
    sceneName: state.sceneName,
    durationFrames: state.durationFrames,
    activeDialogue: state.activeDialogue ? strip(state.activeDialogue) : null,
    subtitle: state.subtitle,
    characters: state.characters.map(strip),
  };
}

function stripPoseIds(project: any): any {
  const strip = (item: any) => {
    const { poseId: _poseId, ...rest } = item;
    return rest;
  };
  return {
    scenes: project.scenes.map((scene: any) => ({
      ...scene,
      characters: scene.characters.map(strip),
      dialogueEvents: scene.dialogueEvents.map(strip),
    })),
  };
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    try {
      await app.close();
    } catch {
      // 已关闭时忽略
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('阶段九：姿态体系接入后的 V1.0 全链路等价回归（PRD 14 / 15.5）', () => {
  it('剧本、时间轴、TTS、嘴型、字幕、导出检查与 MP4 任务无行为漂移', async () => {
    const { app, dataDir } = await fixture();
    const baselineId = await createProject(app, '基线项目');
    const posedId = await createProject(app, '姿态项目');
    const characterId = await createCharacterWithPoses(app);

    // 1) 旧剧本两种解析通道：姿态目录确实生效，但旧「站着/坐着」语义不变。
    const baselineParse = await parseScript(app, baselineId);
    const posedParse = await parseScript(app, posedId);
    expect(posedParse.poseOptions['老王'].map((item: any) => item.poseId)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
    ]);
    const baselineDraft = baselineParse.draft;
    const posedDraft = posedParse.draft;
    const draftShape = (draft: any) => ({
      errors: draft.errors,
      warnings: draft.warnings.filter((item: any) => typeof item === 'string' && !String(item).includes('姿态')),
      scenes: draft.scenes.map((scene: any) => ({
        name: scene.name,
        characters: scene.characters.map((c: any) => ({ name: c.name, initialPosture: c.initialPosture })),
        dialogues: scene.dialogues.map((d: any) => ({
          characterId: d.characterId,
          text: d.text,
          posture: d.posture,
          sourceLine: d.sourceLine,
        })),
      })),
    });
    expect(draftShape(posedDraft)).toEqual(draftShape(baselineDraft));
    expect(posedDraft.scenes[0].dialogues.map((d: any) => d.poseId ?? d.posture)).toEqual(
      posedDraft.scenes[0].dialogues.map((d: any) => d.posture),
    );
    expect(baselineParse.match.unmatched).toEqual([]);
    expect(posedParse.match.unmatched).toEqual([]);

    // 2) 草稿导入后，磁盘上的 V1.0 舞台数据逐字段一致（poseId 属于新增可选字段）。
    await importDraft(app, baselineId, baselineDraft);
    await importDraft(app, posedId, posedDraft);
    expect(legacyShape(animationOf(dataDir, posedId))).toEqual(legacyShape(animationOf(dataDir, baselineId)));
    for (const id of [baselineId, posedId]) {
      expect((await app.inject({ method: 'GET', url: `/api/projects/${id}/stage` })).statusCode).toBe(200);
    }

    // 3) TTS Provider / 计划 / 真实音频与振幅包络一致。
    const providers = await app.inject({ method: 'GET', url: '/api/tts/providers' });
    expect(providers.json().data.providers.map((item: any) => item.id)).toContain('local-tone');
    for (const id of [baselineId, posedId]) {
      const plan = await app.inject({
        method: 'POST',
        url: `/api/projects/${id}/tts/plan`,
        payload: { providerId: 'local-tone' },
      });
      expect(plan.statusCode).toBe(200);
      expect(plan.json().data.targetCount).toBe(5);
    }
    const baselineAudio = await generateTts(app, baselineId);
    const posedAudio = await generateTts(app, posedId);
    const audioShape = (assets: typeof baselineAudio) =>
      assets.map((item) => ({ status: item.status, durationMs: item.durationMs, envelope: item.envelope }));
    expect(audioShape(posedAudio)).toEqual(audioShape(baselineAudio));
    expect(posedAudio.every((item) => item.envelope.length > 0 && item.durationMs > 0)).toBe(true);
    const wav = await app.inject({
      method: 'GET',
      url: `/api/projects/${posedId}/audio/${posedAudio[0].id}`,
    });
    expect(wav.statusCode).toBe(200);
    expect(wav.headers['content-type']).toContain('audio/wav');
    expect(wav.rawPayload.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(legacyShape(animationOf(dataDir, posedId))).toEqual(legacyShape(animationOf(dataDir, baselineId)));

    // 4) 时间轴 / 嘴型 / 字幕：真实舞台数据 + 真实包络逐帧求值，
    //    有 poseId 与去掉 poseId 的旧数据，除稳定 ID 外逐字段完全一致。
    const animation = animationOf(dataDir, posedId);
    const posedProject = animation as unknown as AnimationProjectLike;
    const legacyProject = stripPoseIds(animation) as unknown as AnimationProjectLike;
    const envelopes: Record<string, readonly number[]> = Object.fromEntries(
      posedAudio.map((item) => [item.id, item.envelope]),
    );
    const sceneId = animation.scenes[0].id as string;
    const total = sceneDurationFrames(animation.scenes[0], undefined);
    expect(total).toBeGreaterThan(0);
    for (let frame = 0; frame < Math.min(total, 400); frame += 1) {
      const options = { fps: 30, audioEnvelopes: envelopes };
      const posedState = getStateAtFrame(posedProject, sceneId, frame, options);
      const legacyState = getStateAtFrame(legacyProject, sceneId, frame, options);
      expect(posedState).not.toBeNull();
      expect(frameShape(posedState)).toEqual(frameShape(legacyState));
      // 稳定姿态 ID 只是补充，不替代 V1.0 的 posture 语义。
      expect(posedState!.characters.every((item) => item.poseId.length > 0)).toBe(true);
      expect(legacyState!.characters.every((item) => item.poseId === item.posture)).toBe(true);
      if (posedState!.subtitle) {
        expect(posedState!.subtitle.text).toBe(posedState!.activeDialogue?.text);
        expect(posedState!.subtitle.dialogueId).toBe(posedState!.activeDialogue?.id);
      }
    }
    // 嘴型与字幕规则的纯函数结果不因姿态体系变化。
    const lines = animation.scenes[0].dialogueEvents.map((item: any) => item.text as string);
    for (const text of lines) {
      expect(wrapSubtitle(text, detectSubtitleLanguage(text), 18).join('')).toBe(text);
      expect(detectSubtitleLanguage(text)).toBe('zh');
    }

    // 5) 导出前检查与 MP4 任务：两个项目使用同一份动画数据，结论一致。
    const validation = async (id: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/projects/${id}/render/validate?fps=30`,
      });
      expect(response.statusCode).toBe(200);
      const data = response.json().data;
      return {
        canRender: data.canRender,
        totalFrames: data.totalFrames,
        checks: data.checks.map((item: any) => [item.label, item.ok, item.blocking]),
      };
    };
    const baselineValidation = await validation(baselineId);
    const posedValidation = await validation(posedId);
    expect(baselineValidation.canRender).toBe(true);
    expect(posedValidation).toEqual(baselineValidation);
    expect(posedValidation.totalFrames).toBeGreaterThan(0);
    for (const [id, name] of [
      [baselineId, 'stage9-baseline'],
      [posedId, 'stage9-posed'],
    ] as const) {
      const created = await app.inject({
        method: 'POST',
        url: '/api/render',
        payload: {
          projectId: id,
          config: { fileName: name, resolution: '540x960', fps: 30, quality: 'draft', outputDir: 'renders' },
        },
      });
      expect(created.statusCode).toBe(200);
      const job = created.json().data;
      expect(job.projectId).toBe(id);
      expect(job.totalFrames).toBe(baselineValidation.totalFrames);
      const fetched = await app.inject({ method: 'GET', url: `/api/render/${job.id}` });
      expect(fetched.statusCode).toBe(200);
      expect(fetched.json().data.projectId).toBe(id);
      // 入口文件不存在时，动画数据仍被真实编译成帧块，任务如实标记 failed，不伪造成功。
      const finished = await waitForJob(app, job.id);
      expect(finished.stage).toBe('failed');
      expect(finished.totalFrames).toBe(baselineValidation.totalFrames);
      expect(finished.error).toBeTruthy();
      expect(JSON.stringify(finished.error)).toContain('渲染环境打包失败');
    }

    // 6) 素材库状态与人物姿态服务在新链路下仍可读取。
    const status = await app.inject({ method: 'GET', url: '/api/library/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.health.some((item: any) => item.assetId === characterId)).toBe(true);
    const selector = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${characterId}/pose-selector`,
    });
    expect(selector.statusCode).toBe(200);
  }, 30000);

  it('素材管理、删除保护、版本绑定、ZIP 闭环与服务重开均不受姿态体系影响', async () => {
    const { app, dataDir, root } = await fixture();
    const projectId = await createProject(app, '素材回归项目');
    const characterId = await createCharacterWithPoses(app);

    // 旧 /api/assets 通道与素材库索引并存。
    for (const url of [
      '/api/assets',
      '/api/assets/scenes',
      '/api/assets/props',
      '/api/assets/characters',
      '/api/assets/status',
      '/api/settings',
      '/api/library/status',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(200);
    }

    // 真实道具 + 真实图片 + 项目实例，验证删除保护与版本绑定。
    const propResponse = await app.inject({
      method: 'POST',
      url: '/api/library/props',
      payload: { name: '台灯' },
    });
    expect(propResponse.statusCode).toBe(200);
    const propId = propResponse.json().data.descriptor.id as string;
    const oldImage = png(240, 120);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/library/props/${propId}/files`,
      payload: { target: 'image', filename: 'lamp.png', base64: oldImage.toString('base64') },
    });
    expect(upload.statusCode).toBe(200);
    const fixedVersion = upload.json().data.asset.version as number;
    const resource = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'prop', assetId: propId },
    });
    expect(resource.statusCode).toBe(200);
    const instanceId = resource.json().data.instanceId as string;
    const blocked = await app.inject({ method: 'DELETE', url: `/api/library/global/${propId}` });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('素材回归项目');
    const usages = await app.inject({ method: 'GET', url: `/api/library/assets/${propId}/usages` });
    expect(usages.json().data[0].version).toBe(fixedVersion);
    const instanceFile = `/api/projects/${projectId}/instances/${instanceId}/file`;
    expect((await app.inject({ method: 'GET', url: instanceFile })).rawPayload.equals(oldImage)).toBe(true);

    // 全局更新不得覆盖项目实例：仍读旧版本快照。
    const newImage = png(320, 180);
    const latestUpload = await app.inject({
      method: 'POST',
      url: `/api/library/props/${propId}/files`,
      payload: { target: 'image', filename: 'lamp2.png', base64: newImage.toString('base64') },
    });
    expect(latestUpload.statusCode).toBe(200);
    const latest = latestUpload.json().data.asset.version as number;
    expect(latest).toBeGreaterThan(fixedVersion);
    expect((await app.inject({ method: 'GET', url: instanceFile })).rawPayload.equals(oldImage)).toBe(true);
    const versionUp = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/instances/${instanceId}/version`,
    });
    expect(versionUp.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: instanceFile })).rawPayload.equals(newImage)).toBe(true);

    // 导出→重名再导入真实 ZIP 闭环；闭环后旧剧本与旧资产仍可用。
    const exported = await app.inject({
      method: 'GET',
      url: `/api/library/export/characters/${characterId}`,
    });
    expect(exported.statusCode).toBe(200);
    const exportData = exported.json().data;
    expect(exportData.files).toContain('character.json');
    expect(exportData.files.filter((item: string) => item.startsWith('poses/'))).toHaveLength(3);
    const analyze = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: exportData.filename, base64: exportData.base64, kind: 'character' },
    });
    expect(analyze.statusCode).toBe(200);
    const session = analyze.json().data;
    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: {
        sessionId: session.sessionId,
        target: 'global',
        decisions: [{ key: '__character__', action: 'rename', name: '老王 副本' }],
      },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.failed).toEqual([]);
    expect(confirmed.json().data.imported).toHaveLength(1);

    const parsed = await parseScript(app, projectId);
    expect(parsed.draft.errors).toEqual([]);
    expect(parsed.draft.scenes[0].dialogues).toHaveLength(5);
    expect(parsed.poseOptions['老王 副本'].map((item: any) => item.poseId)).toContain('crouch_observe');
    await importDraft(app, projectId, parsed.draft);
    expect(legacyShape(animationOf(dataDir, projectId))).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/assets' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: instanceFile })).rawPayload.equals(newImage)).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/library/global/${propId}` })).statusCode).toBe(400);

    // 关闭并重新打开服务：项目、剧本、时间轴、实例、引用与素材索引仍在。
    const stageBefore = animationOf(dataDir, projectId);
    await app.close();
    const reopened = await buildApp({
      dataDir,
      renderEntryPoint: path.join(root, 'missing-entry.tsx'),
      renderBrowserExecutable: null,
    });
    apps.push(reopened);
    expect((await reopened.inject({ method: 'GET', url: '/api/projects' })).json().data.map((item: any) => item.id)).toEqual([projectId]);
    expect((await reopened.inject({ method: 'GET', url: `/api/projects/${projectId}/script` })).statusCode).toBe(200);
    expect(animationOf(dataDir, projectId)).toEqual(stageBefore);
    expect((await reopened.inject({ method: 'GET', url: `/api/projects/${projectId}/instances` })).json().data).toHaveLength(1);
    expect((await reopened.inject({ method: 'GET', url: instanceFile })).rawPayload.equals(newImage)).toBe(true);
    expect((await reopened.inject({ method: 'GET', url: '/api/library/status' })).json().data.total).toBeGreaterThan(0);
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', characterId))).toBe(true);
  }, 30000);
});
