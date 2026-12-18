import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AssetImportConfirmRequest, ImportResult, ImportSession } from '@animation/shared';
import { buildApp } from './app';
import { createZipArchive } from './utils/zipWriter';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

interface GroupSummary {
  groupId: string;
  name: string;
  isDefault: boolean;
  sortOrder: number;
  assetCount: number;
  characterCount: number;
  sceneCount: number;
  propCount: number;
  projectIds: string[];
  projectNames: string[];
  originProjectId?: string;
}

interface AssetRecord {
  id: string;
  name: string;
  kind: string;
  sourceType: string;
  groupId?: string;
}

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-asset-groups-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

async function createProject(app: FastifyInstance, name = '素材组测试项目'): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

async function createGroup(app: FastifyInstance, name: string): Promise<GroupSummary> {
  const response = await app.inject({ method: 'POST', url: '/api/asset-groups', payload: { name } });
  expect(response.statusCode).toBe(201);
  return response.json().data as GroupSummary;
}

async function groups(app: FastifyInstance): Promise<GroupSummary[]> {
  const response = await app.inject({ method: 'GET', url: '/api/asset-groups' });
  expect(response.statusCode).toBe(200);
  return response.json().data as GroupSummary[];
}

async function groupAssets(app: FastifyInstance, groupId: string, kind?: string): Promise<{ asset: AssetRecord; projectId?: string }[]> {
  const query = kind ? `?kind=${kind}` : '';
  const response = await app.inject({ method: 'GET', url: `/api/asset-groups/${groupId}/assets${query}` });
  expect(response.statusCode).toBe(200);
  return response.json().data as { asset: AssetRecord; projectId?: string }[];
}

async function link(app: FastifyInstance, projectId: string, groupId: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/asset-groups`,
    payload: { groupId },
  });
  expect(response.statusCode).toBe(200);
}

async function createAsset(app: FastifyInstance, groupId: string, kind: 'character' | 'scene' | 'prop', name: string): Promise<string> {
  const endpoint = kind === 'character' ? 'characters' : kind === 'scene' ? 'scenes' : 'props';
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/${endpoint}`,
    payload: { name, groupId, ...(kind === 'character' ? { mode: 'full_image' } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.descriptor.id as string;
}

function png(width = 320, height = 180): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.2 素材组体系专项验收（PRD 23）', () => {
  it('迁移幂等、组 CRUD、稳定 groupId、复制组与默认组保护', async () => {
    const { app, dataDir } = await fixture();
    const initial = await groups(app);
    const defaultGroup = initial.find((group) => group.isDefault);
    expect(defaultGroup).toBeDefined();

    const created = await createGroup(app, '测试组');
    expect(created.groupId).toMatch(/^group-/);
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/asset-groups/${created.groupId}`,
      payload: { name: '改名后的组', sortOrder: 7 },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.groupId).toBe(created.groupId);
    expect((await groups(app)).find((group) => group.groupId === created.groupId)?.name).toBe('改名后的组');

    const copied = await app.inject({
      method: 'POST',
      url: `/api/asset-groups/${created.groupId}/copy`,
      payload: {},
    });
    expect(copied.statusCode).toBe(200);
    expect(copied.json().data.group.groupId).not.toBe(created.groupId);
    expect(copied.json().data.copiedAssets).toBe(0);

    const blocked = await app.inject({ method: 'DELETE', url: `/api/asset-groups/${defaultGroup!.groupId}` });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('默认素材组');

    const first = await app.inject({ method: 'GET', url: '/api/asset-groups/migration' });
    const second = await app.inject({ method: 'GET', url: '/api/asset-groups/migration' });
    expect(first.statusCode).toBe(200);
    expect(second.json().data).toEqual(first.json().data);
    const report = first.json().data as { backupDir: string; projectsLinked: number };
    expect(existsSync(path.join(dataDir, report.backupDir))).toBe(true);
  });

  it('组含人物/场景/道具、项目多组关联、只从已关联组选素材、共享影响提示', async () => {
    const { app } = await fixture();
    const groupA = await createGroup(app, '共享组 A');
    const groupB = await createGroup(app, '共享组 B');
    const propId = await createAsset(app, groupA.groupId, 'prop', '沙发');
    await createAsset(app, groupA.groupId, 'scene', '客厅');
    await createAsset(app, groupA.groupId, 'character', '老王');

    const own = await groupAssets(app, groupA.groupId);
    expect(own.map((item) => item.asset.kind).sort()).toEqual(['character', 'prop', 'scene']);
    expect(own.every((item) => item.asset.groupId === groupA.groupId)).toBe(true);
    const summary = (await groups(app)).find((group) => group.groupId === groupA.groupId)!;
    expect([summary.characterCount, summary.sceneCount, summary.propCount]).toEqual([1, 1, 1]);

    const p1 = await createProject(app, '项目一');
    const p2 = await createProject(app, '项目二');
    const before = await app.inject({ method: 'GET', url: `/api/projects/${p1}/resources?kind=prop` });
    expect(before.json().data.items.map((item: { assetId: string }) => item.assetId)).not.toContain(propId);

    await link(app, p1, groupA.groupId);
    await link(app, p1, groupB.groupId);
    await link(app, p2, groupA.groupId);
    const linked = await app.inject({ method: 'GET', url: `/api/projects/${p1}/asset-groups` });
    expect(linked.json().data.groups.map((group: GroupSummary) => group.groupId)).toContain(groupA.groupId);
    expect(linked.json().data.groups.map((group: GroupSummary) => group.groupId)).toContain(groupB.groupId);

    const visible = await app.inject({ method: 'GET', url: `/api/projects/${p1}/resources?kind=prop` });
    expect(visible.json().data.items.map((item: { assetId: string }) => item.assetId)).toContain(propId);
    expect(visible.json().data.items.every((item: { groupId: string }) => item.groupId !== '')).toBe(true);

    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${p1}/resources`,
      payload: { source: 'global', kind: 'prop', assetId: propId },
    });
    expect(added.statusCode).toBe(200);
    const instanceId = added.json().data.instanceId as string;

    const impact = await app.inject({ method: 'GET', url: `/api/asset-groups/assets/${propId}/impact` });
    expect(impact.statusCode).toBe(200);
    expect(impact.json().data.groupId).toBe(groupA.groupId);
    expect(impact.json().data.groupName).toBe('共享组 A');
    expect(impact.json().data.projectCount).toBeGreaterThanOrEqual(1);
    expect(impact.json().data.usages.length).toBeGreaterThanOrEqual(1);

    // 同一组被 P1、P2 复用；解除关联只移除引用，不删除组或素材。
    const unlink = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${p1}/asset-groups/${groupA.groupId}`,
    });
    expect(unlink.statusCode).toBe(200);
    expect((await groupAssets(app, groupA.groupId)).length).toBe(3);
    const afterUnlink = await app.inject({ method: 'GET', url: `/api/projects/${p1}/resources?kind=prop` });
    expect(afterUnlink.json().data.items.map((item: { assetId: string }) => item.assetId)).not.toContain(propId);
    const blockedAdd = await app.inject({
      method: 'POST',
      url: `/api/projects/${p1}/resources`,
      payload: { source: 'global', kind: 'prop', assetId: propId },
    });
    expect(blockedAdd.statusCode).toBe(400);
    expect(blockedAdd.json().error.message).toContain('已关联的素材组');

    // 组仍被 P2 关联时禁止删除；删除实例后仍被引用时也禁止删除。
    const deleteLinked = await app.inject({ method: 'DELETE', url: `/api/asset-groups/${groupA.groupId}` });
    expect(deleteLinked.statusCode).toBe(400);
    expect(deleteLinked.json().error.message).toContain('项目二');

    await link(app, p1, groupA.groupId);
    await app.inject({ method: 'DELETE', url: `/api/projects/${p1}/instances/${instanceId}` });
    const unlinkP2 = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${p2}/asset-groups/${groupA.groupId}`,
    });
    expect(unlinkP2.statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: `/api/projects/${p1}/asset-groups/${groupA.groupId}` });
    const deleted = await app.inject({ method: 'DELETE', url: `/api/asset-groups/${groupA.groupId}` });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().data.movedAssets).toBe(3);
    const globalProps = await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' });
    const moved = (globalProps.json().data as AssetRecord[]).find((item) => item.id === propId);
    expect(moved).toBeDefined();
    const defaultGroup = (await groups(app)).find((group) => group.isDefault)!;
    expect(moved!.groupId).toBe(defaultGroup.groupId);
  });

  it('旧项目素材迁移为专属组，删除项目不删除素材组及其素材', async () => {
    const { app } = await fixture();
    const p = await createProject(app, '待删除项目');
    const created = await app.inject({
      method: 'POST',
      url: `/api/library/projects/${p}/assets`,
      payload: { name: '专属道具', kind: 'prop' },
    });
    expect(created.statusCode).toBe(200);
    const assetId = created.json().data.id as string;
    const own = (await groups(app)).find((group) => group.originProjectId === p)!;
    expect(own).toBeDefined();
    expect((await groupAssets(app, own.groupId)).some((item) => item.asset.id === assetId)).toBe(true);

    const q = await createProject(app, '复用项目');
    await link(app, q, own.groupId);
    const removed = await app.inject({ method: 'DELETE', url: `/api/projects/${p}` });
    expect(removed.statusCode).toBe(204);

    const after = await groupAssets(app, own.groupId);
    expect(after.length).toBeGreaterThanOrEqual(1);
    expect(after.every((item) => item.asset.sourceType === 'global')).toBe(true);
    const stillLinked = await app.inject({ method: 'GET', url: `/api/projects/${q}/asset-groups` });
    expect(stillLinked.json().data.groups.map((group: GroupSummary) => group.groupId)).toContain(own.groupId);
  });

  it('ZIP 导入指定目标素材组，素材归属该组且剧本解析不受影响', async () => {
    const { app } = await fixture();
    const groupA = await createGroup(app, '导入目标组');
    const zip = createZipArchive([{ path: 'sofa.png', buffer: png() }]);
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: 'props.zip', base64: zip.toString('base64'), kind: 'prop' },
    });
    expect(analyzed.statusCode).toBe(200);
    const session = analyzed.json().data as ImportSession;
    const body: AssetImportConfirmRequest = {
      sessionId: session.sessionId,
      target: 'global',
      groupId: groupA.groupId,
    };
    const confirmed = await app.inject({ method: 'POST', url: '/api/library/import/confirm', payload: body });
    expect(confirmed.statusCode).toBe(200);
    const result = confirmed.json().data as ImportResult;
    expect(result.imported.length).toBe(1);
    const importedId = result.imported[0].assetId!;
    const own = await groupAssets(app, groupA.groupId, 'prop');
    expect(own.map((item) => item.asset.id)).toContain(importedId);
    expect(own[0].asset.groupId).toBe(groupA.groupId);

    // V1.2.1 姿态与剧本链路回归：素材组改造后解析器仍按确定性规则工作。
    const projectId = await createProject(app);
    await link(app, projectId, groupA.groupId);
    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: { text: '# 场景：客厅\n# 角色：老王\n老王（站着）：你好。', projectId },
    });
    expect(parsed.statusCode).toBe(200);
    expect(parsed.json().data.draft.scenes.length).toBe(1);
    expect(parsed.json().data.draft.scenes[0].dialogues.length).toBe(1);
  });

  it('组索引、项目关联与迁移报告真实落盘，可被重新读取', async () => {
    const { app, dataDir } = await fixture();
    const created = await createGroup(app, '落盘校验组');
    const p = await createProject(app, '落盘校验项目');
    await link(app, p, created.groupId);

    const index = JSON.parse(readFileSync(path.join(dataDir, 'asset-groups.json'), 'utf8')) as {
      groups: { groupId: string }[];
    };
    expect(index.groups.map((group) => group.groupId)).toContain(created.groupId);
    const refs = JSON.parse(
      readFileSync(path.join(dataDir, 'projects', p, 'group-references.json'), 'utf8'),
    ) as { groupIds: string[] };
    expect(refs.groupIds).toContain(created.groupId);
    expect(existsSync(path.join(dataDir, 'asset-group-migration.json'))).toBe(true);
  });
});
