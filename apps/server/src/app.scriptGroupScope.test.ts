import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app';

const apps: FastifyInstance[] = [];
const roots: string[] = [];

/** 最小合法 PNG：服务端会真实解析尺寸。 */
function png(width = 360, height = 600): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

async function createScene(app: FastifyInstance, name: string, groupId?: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/global',
    payload: { name, kind: 'scene', ...(groupId ? { groupId } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.id as string;
}

async function createCharacter(app: FastifyInstance, name: string, groupId?: string): Promise<string> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name, mode: 'full_image', ...(groupId ? { groupId } : {}) },
  });
  expect(created.statusCode).toBe(200);
  const id = created.json().data.descriptor.id as string;
  const uploaded = await app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses/standing/full-image`,
    payload: { filename: 'standing.png', base64: png().toString('base64') },
  });
  expect(uploaded.statusCode).toBe(200);
  return id;
}

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-group-scope-'));
  roots.push(root);
  const app = await buildApp({ dataDir: path.join(root, 'data') });
  apps.push(app);
  const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '按组验收' } });
  const projectId = project.json().data.id as string;
  const group = await app.inject({ method: 'POST', url: '/api/asset-groups', payload: { name: '第二组' } });
  expect(group.statusCode).toBe(201);
  const groupId = group.json().data.groupId as string;
  // 默认组：老王 / 客厅；第二组：老张 / 办公室。
  const wangId = await createCharacter(app, '老王');
  const livingRoomId = await createScene(app, '客厅');
  const zhangId = await createCharacter(app, '老张', groupId);
  const officeId = await createScene(app, '办公室', groupId);
  return { app, projectId, groupId, wangId, livingRoomId, zhangId, officeId };
}

const SCRIPT = [
  '# 场景：客厅',
  '# 角色：老王',
  '老王：你回来了？',
  '# 场景：办公室',
  '# 角色：老张',
  '老张：我先走了。',
].join('\n');

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.2：剧本严格按项目关联素材组匹配', () => {
  it('只关联默认组时，剧本 / 姿态目录 / 主画布目录 / 草稿都只认组内素材', async () => {
    const { app, projectId, wangId, livingRoomId, zhangId } = await fixture();

    const parsed = await app.inject({
      method: 'POST', url: '/api/scripts/parse', payload: { text: SCRIPT, projectId },
    });
    expect(parsed.statusCode).toBe(200);
    const { draft, match, poseOptions } = parsed.json().data;
    expect(draft.errors).toEqual([]);
    expect(match.scenes.map((item: { assetId: string | null }) => item.assetId))
      .toEqual([livingRoomId, null]);
    expect(match.characters.map((item: { assetId: string | null }) => item.assetId))
      .toEqual([wangId, null]);
    expect(match.unmatched.join('\n')).toContain('老张');
    expect(match.unmatched.join('\n')).toContain('不在项目已关联的素材组中');
    expect(Object.keys(poseOptions)).toEqual(['老王']);

    const catalog = await app.inject({
      method: 'GET', url: `/api/library/render-characters?projectId=${projectId}`,
    });
    expect(catalog.json().data.map((item: { assetId: string }) => item.assetId))
      .toEqual([wangId]);

    const preview = await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/draft/preview`, payload: { draft },
    });
    expect(preview.json().data.next.characters).toBe(1);

    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);
    const scenes = imported.json().data.scenes;
    expect(scenes[0].backgroundAssetId).toBe(livingRoomId);
    expect(scenes[0].characters.map((item: { assetId: string }) => item.assetId)).toEqual([wangId]);
    expect(scenes[1].backgroundAssetId).toBe(null);
    expect(scenes[1].characters).toEqual([]);
    expect(scenes[0].characters[0].assetId).not.toBe(zhangId);
  });

  it('关联第二组后，组外人物与场景立即可用，姿态目录同步扩容', async () => {
    const { app, projectId, groupId, wangId, zhangId, livingRoomId, officeId } = await fixture();
    const linked = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/asset-groups`,
      payload: { groupId },
    });
    expect(linked.statusCode).toBe(200);

    const parsed = await app.inject({
      method: 'POST', url: '/api/scripts/parse', payload: { text: SCRIPT, projectId },
    });
    const { draft, match, poseOptions } = parsed.json().data;
    expect(draft.errors).toEqual([]);
    expect(match.unmatched).toEqual([]);
    expect(match.scenes.map((item: { assetId: string | null }) => item.assetId))
      .toEqual([livingRoomId, officeId]);
    expect(match.characters.map((item: { assetId: string | null }) => item.assetId))
      .toEqual([wangId, zhangId]);
    expect(Object.keys(poseOptions).sort()).toEqual(['老王', '老张'].sort());

    const catalog = await app.inject({
      method: 'GET', url: `/api/library/render-characters?projectId=${projectId}`,
    });
    expect(catalog.json().data.map((item: { assetId: string }) => item.assetId).sort())
      .toEqual([wangId, zhangId].sort());

    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.scenes[1].backgroundAssetId).toBe(officeId);
    expect(imported.json().data.scenes[1].characters[0].assetId).toBe(zhangId);
  });

  it('解析请求缺少项目上下文时按空作用域处理，不回退全局素材清单', async () => {
    const { app } = await fixture();
    const parsed = await app.inject({
      method: 'POST', url: '/api/scripts/parse', payload: { text: SCRIPT },
    });
    const { match, poseOptions } = parsed.json().data;
    expect(match.characters.every((item: { assetId: string | null }) => item.assetId === null)).toBe(true);
    expect(match.unmatched.length).toBeGreaterThan(0);
    expect(Object.keys(poseOptions)).toEqual([]);
  });
});
