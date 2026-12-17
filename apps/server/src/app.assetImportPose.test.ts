import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type {
  AssetImportConfirmRequest,
  ImportResult,
  ImportSession,
} from '@animation/shared';
import { buildApp } from './app';
import { createZipArchive } from './utils/zipWriter';
import { readZipArchive } from './utils/zipReader';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-import-pose-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

function png(width = 360, height = 600): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function zip(entries: Record<string, Buffer | string>): Buffer {
  return createZipArchive(
    Object.entries(entries).map(([file, value]) => ({
      path: file,
      buffer: Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'),
    })),
  );
}

async function analyze(app: FastifyInstance, filename: string, buffer: Buffer): Promise<ImportSession> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/import/analyze',
    payload: { filename, base64: buffer.toString('base64'), kind: 'character' },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as ImportSession;
}

async function confirm(app: FastifyInstance, body: AssetImportConfirmRequest): Promise<ImportResult> {
  const response = await app.inject({ method: 'POST', url: '/api/library/import/confirm', payload: body });
  expect(response.statusCode).toBe(200);
  return response.json().data as ImportResult;
}

async function createProject(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '导入项目' } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

async function editor(app: FastifyInstance, id: string): Promise<any> {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

/** 含动态姿态声明的完整图片模式人物 ZIP（单人物包，根目录 character.json + poses/）。 */
function fullImageZip(name = '老李'): Buffer {
  const config = {
    name,
    mode: 'full_image',
    defaultPoseId: 'crouch_observe',
    poses: [
      { id: 'standing', name: '自然站立', categoryId: 'standing', anchor: { x: 180, y: 600 } },
      { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching', anchor: { x: 180, y: 600 } },
    ],
    poseCategories: undefined,
    sharedLayers: {},
  };
  return zip({
    'character.json': JSON.stringify(config),
    'poses/standing/full.png': png(360, 600),
    'poses/crouch_observe/full.png': png(360, 600),
  });
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段八：ZIP 导入、导出与旧素材映射（PRD 6.3 / 6.4 / 10.3）', () => {
  it('导出的人物素材包是真实 ZIP：character.json + poses/<poseId>/full.png', async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: 'POST',
      url: '/api/library/characters',
      payload: { name: '老王', mode: 'full_image' },
    });
    const id = created.json().data.descriptor.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses`,
      payload: { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' },
    });
    for (const poseId of ['standing', 'sitting', 'crouch_observe']) {
      const upload = await app.inject({
        method: 'POST',
        url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
        payload: { filename: 'full.png', base64: png().toString('base64') },
      });
      expect(upload.statusCode).toBe(200);
    }
    await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/default-pose`,
      payload: { poseId: 'crouch_observe' },
    });

    const response = await app.inject({ method: 'GET', url: `/api/library/export/characters/${id}` });
    expect(response.statusCode).toBe(200);
    const { filename, base64, files } = response.json().data as {
      filename: string;
      base64: string;
      files: string[];
    };
    expect(filename).toMatch(/\.zip$/);
    expect(files).toEqual([
      'character.json',
      'poses/crouch_observe/full.png',
      'poses/sitting/full.png',
      'poses/standing/full.png',
    ]);
    const archive = readZipArchive(Buffer.from(base64, 'base64'));
    expect(archive.entries.map((entry) => entry.path)).toEqual(files);
    const descriptor = JSON.parse(
      archive.entries.find((entry) => entry.path === 'character.json')!.buffer.toString('utf8'),
    ) as { poses: { id: string; name: string; assets: { fullImage: string } }[]; defaultPoseId: string };
    expect(descriptor.defaultPoseId).toBe('crouch_observe');
    expect(descriptor.poses.map((pose) => pose.id)).toEqual(['standing', 'sitting', 'crouch_observe']);
    expect(descriptor.poses.every((pose) => pose.assets.fullImage !== '')).toBe(true);
  });

  it('导入动态姿态 ZIP：按 character.json 创建姿态、落真实图片，剧本可按名称解析', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const session = await analyze(app, 'pose-pack.zip', fullImageZip());
    expect(session.candidates).toHaveLength(1);
    const candidate = session.candidates[0];
    expect(candidate.key).toBe('__character__');
    expect(candidate.name).toBe('老李');
    expect(candidate.recognition).toBe('standard');
    expect(candidate.roles).toEqual(['pose:standing', 'pose:crouch_observe']);
    expect(candidate.poseDefinitions.map((item) => item.id)).toEqual(['standing', 'crouch_observe']);
    expect(candidate.poseRoleOptions).toContain('pose:crouch_observe');
    expect(candidate.defaultPoseId).toBe('crouch_observe');
    expect(session.unrecognized).toEqual([]);

    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.imported).toHaveLength(1);
    expect(result.failed).toEqual([]);
    const id = result.imported[0].assetId!;
    const state = await editor(app, id);
    expect(state.descriptor.defaultPoseId).toBe('crouch_observe');
    expect(state.descriptor.poses.map((pose: any) => [pose.id, pose.name])).toContainEqual([
      'crouch_observe',
      '蹲下观察',
    ]);
    expect(
      state.descriptor.poses.find((pose: any) => pose.id === 'crouch_observe').assets.fullImage,
    ).toMatch(/^poses\/crouch_observe\/full\.png$/);

    const manager = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/poses` });
    expect(manager.json().data.config.poses.map((pose: any) => pose.name)).toContain('蹲下观察');

    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: {
        projectId,
        text: ['# 场景：客厅', '# 角色：老李', '老李（蹲下观察）：一', '老李：二'].join('\n'),
      },
    });
    expect(parsed.statusCode).toBe(200);
    expect(parsed.json().data.draft.errors).toEqual([]);
    expect(
      parsed.json().data.draft.scenes[0].dialogues.map((item: any) => item.poseId),
    ).toEqual(['crouch_observe', 'crouch_observe']);
  });

  it('分层与共享层：poses/<id>/<slot>.png + shared/ 按动态角色落盘', async () => {
    const { app } = await fixture();
    const config = {
      name: '分层人物',
      mode: 'layered',
      defaultPoseId: 'standing',
      poses: [{ id: 'standing', name: '站立', categoryId: 'standing' }],
      sharedLayers: { 'eyes:open': 'shared/eyes_open.png' },
    };
    const buffer = zip({
      'character.json': JSON.stringify(config),
      'poses/standing/body.png': png(360, 600),
      'poses/standing/head.png': png(360, 600),
      'shared/eyes_open.png': png(60, 40),
    });
    const session = await analyze(app, 'layered.zip', buffer);
    const candidate = session.candidates[0];
    expect(candidate.roles).toEqual([
      'pose:standing/body',
      'pose:standing/head',
      'shared:eyes:open',
    ]);
    expect(candidate.poseRoleOptions).toEqual(expect.arrayContaining(candidate.roles));

    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.failed).toEqual([]);
    const state = await editor(app, result.imported[0].assetId!);
    expect(state.descriptor.mode).toBe('layered');
    expect(state.descriptor.sharedLayers['eyes:open']).toBe('shared/eyes_open.png');
    expect(state.descriptor.poses[0].assets.layers.body).toBe('poses/standing/body.png');
    const selector = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${result.imported[0].assetId}/pose-selector`,
    });
    expect(selector.statusCode).toBe(200);
    expect(selector.json().data.options[0].poseId).toBe('standing');
  });

  it('无配置文件的 poses/ 目录与旧 standing/ 目录均按目录名识别，不写死两种姿态', async () => {
    const { app } = await fixture();
    const dynamic = zip({
      'poses/standing/full.png': png(360, 600),
      'poses/crouching/full.png': png(360, 600),
    });
    const session = await analyze(app, 'no-config.zip', dynamic);
    expect(session.candidates).toHaveLength(1);
    expect(session.candidates[0].recognition).toBe('directory');
    expect(session.candidates[0].roles).toEqual(['pose:standing', 'pose:crouching']);
    expect(session.candidates[0].poseRoleOptions).toContain('pose:crouching');
    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.failed).toEqual([]);
    const state = await editor(app, result.imported[0].assetId!);
    // 目录名即姿态 ID：动态建立 crouching 姿态并落真实图片，不写死两种姿态。
    expect(state.descriptor.poses.some((pose: any) => pose.id === 'crouching')).toBe(true);
    expect(
      state.descriptor.poses.find((pose: any) => pose.id === 'crouching').assets.fullImage,
    ).toBe('poses/crouching/full.png');
    expect(session.unrecognized).toEqual([]);

    const legacy = zip({
      '老王/standing/body.png': png(360, 600),
      '老王/sitting/body.png': png(360, 600),
    });
    const legacySession = await analyze(app, 'legacy.zip', legacy);
    expect(legacySession.candidates[0].roles).toEqual(['standing/body', 'sitting/body']);
    const legacyResult = await confirm(app, { sessionId: legacySession.sessionId, target: 'global' });
    expect(legacyResult.failed).toEqual([]);
    const legacyState = await editor(app, legacyResult.imported[0].assetId!);
    expect(legacyState.descriptor.mode).toBe('layered');
    expect(legacyState.descriptor.poses[0].assets.layers.body).not.toBe('');
  });

  it('导出的 ZIP 可再次导入（重命名避免覆盖），姿态与默认姿态完整还原', async () => {
    const { app } = await fixture();
    const created = await app.inject({
      method: 'POST',
      url: '/api/library/characters',
      payload: { name: '老王', mode: 'full_image' },
    });
    const id = created.json().data.descriptor.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses`,
      payload: { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' },
    });
    for (const poseId of ['standing', 'sitting', 'crouch_observe']) {
      await app.inject({
        method: 'POST',
        url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
        payload: { filename: 'full.png', base64: png().toString('base64') },
      });
    }
    const exported = await app.inject({ method: 'GET', url: `/api/library/export/characters/${id}` });
    const { filename, base64 } = exported.json().data;
    const session = await analyze(app, filename, Buffer.from(base64, 'base64'));
    expect(session.candidates[0].poseDefinitions.map((item) => item.id)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
    ]);
    expect(session.candidates[0].duplicate).not.toBeNull();
    const result = await confirm(app, {
      sessionId: session.sessionId,
      target: 'global',
      decisions: [{ key: '__character__', action: 'rename', name: '老王 副本' }],
    });
    expect(result.imported[0].name).toBe('老王 副本');
    const state = await editor(app, result.imported[0].assetId!);
    expect(state.descriptor.poses.map((pose: any) => pose.id)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
    ]);
    expect(state.descriptor.poses.find((pose: any) => pose.id === 'crouch_observe').assets.fullImage).toMatch(
      /^poses\/crouch_observe\/full\.png$/,
    );
  });

  it('导入到项目素材库时保留 poses/ 结构并写入可被剧本目录读取的 descriptor', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const session = await analyze(app, 'pose-pack.zip', fullImageZip());
    const result = await confirm(app, {
      sessionId: session.sessionId,
      target: 'project',
      projectId,
    });
    expect(result.failed).toEqual([]);
    const assetId = result.imported[0].assetId!;
    const descriptorPath = path.join(
      dataDir,
      'projects',
      projectId,
      'assets',
      'character',
      assetId,
      'character.json',
    );
    expect(existsSync(descriptorPath)).toBe(true);
    expect(existsSync(path.join(path.dirname(descriptorPath), 'poses', 'crouch_observe', 'full.png'))).toBe(true);
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8')) as {
      poses: { id: string }[];
      defaultPoseId: string | null;
    };
    expect(descriptor.poses.map((pose) => pose.id)).toContain('crouch_observe');
    expect(descriptor.defaultPoseId).toBe('crouch_observe');

    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: {
        projectId,
        text: ['# 场景：客厅', '# 角色：老李', '老李（crouch_observe）：一'].join('\n'),
      },
    });
    expect(parsed.json().data.poseOptions['老李'].map((item: any) => item.poseId)).toContain('crouch_observe');
    expect(parsed.json().data.draft.scenes[0].dialogues[0].poseId).toBe('crouch_observe');
  });
});
