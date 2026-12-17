import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { AssetLibraryService } from './services/assetLibraryService';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function createFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-library-api-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2 素材库 API', () => {
  it('新建、编辑、复制、删除与状态查询都是真实操作', async () => {
    const { app, dataDir } = await createFixture();
    expect((await app.inject({ method: 'GET', url: '/api/library/global' })).json()).toEqual({ data: [] });

    const created = await app.inject({
      method: 'POST',
      url: '/api/library/global',
      payload: { name: '新人物', kind: 'character', mode: 'full_image' },
    });
    expect(created.statusCode).toBe(200);
    const asset = created.json().data as { id: string; version: number; file: string };
    expect(asset.version).toBe(0);
    expect(asset.file).toBe('');

    const listed = (await app.inject({ method: 'GET', url: '/api/library/global' })).json().data as unknown[];
    expect(listed).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/library/status' })).json().data.health[0].health).toBe('unconfigured');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/library/global/${asset.id}`,
      payload: { name: '老王改', category: '角色' },
    });
    expect(updated.json().data.version).toBe(1);
    expect(updated.json().data.versions).toHaveLength(1);

    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '测试项目' },
    });
    const projectId = project.json().data.id as string;

    const copied = await app.inject({
      method: 'POST',
      url: `/api/library/assets/${asset.id}/copy`,
      payload: { target: 'project', projectId, name: '人物副本' },
    });
    expect(copied.statusCode).toBe(200);
    expect(copied.json().data.id).not.toBe(asset.id);
    expect(copied.json().data.sourceType).toBe('project');
    expect((await app.inject({ method: 'GET', url: `/api/library/projects/${projectId}` })).json().data).toHaveLength(1);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/library/projects/${projectId}/assets/${copied.json().data.id as string}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/library/projects/${projectId}` })).json().data).toHaveLength(0);

    // 旧 V1.0 素材 API 不受影响
    expect((await app.inject({ method: 'GET', url: '/api/assets/scenes' })).statusCode).toBe(200);
    expect(new AssetLibraryService(dataDir).listGlobal()).toHaveLength(1);
  });

  it('迁移接口幂等，且被项目引用的全局素材无法直接删除', async () => {
    const { app, dataDir } = await createFixture();
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '引用项目' },
    });
    const projectId = project.json().data.id as string;

    const first = await app.inject({ method: 'POST', url: '/api/library/migrate' });
    expect(first.statusCode).toBe(200);
    const report = first.json().data as { migratedAssets: number; createdAt: string };
    expect(report.migratedAssets).toBeGreaterThan(0);
    const ids = ((await app.inject({ method: 'GET', url: '/api/library/global' })).json().data as { id: string }[]).map((item) => item.id);
    expect(ids).toContain('char-old-wang');

    // 建立真实项目引用，再验证删除保护
    new AssetLibraryService(dataDir).addReference(projectId, 'char-old-wang', 0, 'global', 'char-1');
    const usages = (await app.inject({ method: 'GET', url: '/api/library/assets/char-old-wang/usages' })).json().data as { projectName: string }[];
    expect(usages[0]?.projectName).toBe('引用项目');
    const blocked = await app.inject({ method: 'DELETE', url: '/api/library/global/char-old-wang' });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('阻止删除');

    const second = await app.inject({ method: 'POST', url: '/api/library/migrate' });
    expect(second.json().data.createdAt).toBe(report.createdAt);
    expect((await app.inject({ method: 'GET', url: '/api/library/global' })).json().data).toHaveLength(ids.length);
    expect((await app.inject({ method: 'GET', url: `/api/library/references/${projectId}` })).json().data.references).toHaveLength(1);
  });
});
