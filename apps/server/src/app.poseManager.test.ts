import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { normalizePoseId, poseConfigOf } from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-manager-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function descriptorPath(dataDir: string, id: string): string {
  return path.join(dataDir, 'global-assets', 'character', id, 'character.json');
}
function readJson(absolute: string): Record<string, any> {
  return JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, any>;
}

async function createCharacter(app: FastifyInstance, name = '姿态人物'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name, mode: 'full_image' },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.descriptor.id as string;
}

async function createProject(app: FastifyInstance, name = '引用项目'): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return (response.json().data as { id: string }).id;
}

async function state(app: FastifyInstance, id: string): Promise<any> {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/poses` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function addPose(app: FastifyInstance, id: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/api/library/characters/${id}/poses`, payload });
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段二：人物姿态管理器', () => {
  it('姿态管理状态返回真实 poses、六大类别、缺失项与技术上限', async () => {
    const { app } = await fixture();
    const id = await createCharacter(app);
    const manager = await state(app, id);
    expect(manager.config.poses.map((pose: { id: string }) => pose.id)).toEqual(['standing', 'sitting']);
    expect(manager.config.categories.map((item: { id: string }) => item.id)).toEqual([
      'standing', 'sitting', 'crouching', 'kneeling', 'lying', 'bending_leaning',
    ]);
    expect(manager.poseLimit).toBe(100);
    expect(manager.categoryLimit).toBe(100);
    expect(manager.protectedPoseIds).toEqual(['standing', 'sitting']);
    // 两个姿态都缺完整图片，必须逐项定位到具体槽位。
    expect(manager.missing).toEqual([
      { poseId: 'standing', node: 'fullImage', label: '站着 · 完整人物图片' },
      { poseId: 'sitting', node: 'fullImage', label: '坐着 · 完整人物图片' },
    ]);
  });

  it('新增姿态（自定义类别 + 指定 ID + 锚点）落盘，重复 ID / 重名 / 悬空类别被拒绝', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const category = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/pose-categories`,
      payload: { id: 'flying', name: '飞行类', description: '自定义' },
    });
    expect(category.statusCode).toBe(200);
    const created = await addPose(app, id, {
      id: 'hover',
      name: '悬空',
      categoryId: 'flying',
      description: '自定义姿态',
      anchor: { x: 100, y: 240 },
      anchorLabel: '身体中心',
      defaultSize: { width: 200, height: 400 },
    });
    expect(created.statusCode).toBe(200);
    const poses = readJson(descriptorPath(dataDir, id)).poses;
    const hover = poses.find((pose: { id: string }) => pose.id === 'hover');
    expect(hover).toMatchObject({
      id: 'hover', name: '悬空', categoryId: 'flying', enabled: true,
      anchor: { x: 100, y: 240 }, anchorLabel: '身体中心',
      defaultSize: { width: 200, height: 400 },
    });
    expect(hover.sortOrder).toBe(2);
    expect((await addPose(app, id, { id: 'hover', name: '另一个', categoryId: 'flying' })).statusCode).toBe(400);
    expect((await addPose(app, id, { name: '悬空', categoryId: 'flying' })).statusCode).toBe(400);
    expect((await addPose(app, id, { name: '悬空2', categoryId: 'not_exist' })).statusCode).toBe(400);
    expect((await state(app, id)).config.poses.length).toBe(3);
  });

  it('复制姿态复制素材引用且源姿态不受影响，可选不复制素材', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: png(320, 480).toString('base64') },
    });
    expect(upload.statusCode).toBe(200);
    const copied = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/copy`,
      payload: { copyAssets: true },
    });
    expect(copied.statusCode).toBe(200);
    const descriptor = readJson(descriptorPath(dataDir, id));
    const source = descriptor.poses.find((pose: { id: string }) => pose.id === 'standing');
    const clone = descriptor.poses.find((pose: { id: string; name: string }) => pose.name === '站着 副本');
    expect(clone.assets).toEqual(source.assets);
    expect(clone.id).not.toBe(source.id);
    expect(clone.defaultSize).toEqual({ width: 320, height: 480 });
    // 复制后独立编辑不影响源姿态。
    const edit = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/${clone.id}`,
      payload: { name: '站立副本改名', enabled: false },
    });
    expect(edit.statusCode).toBe(200);
    const after = readJson(descriptorPath(dataDir, id)).poses;
    expect(after.find((pose: { id: string }) => pose.id === 'standing').name).toBe('站着');
    expect(after.find((pose: { id: string }) => pose.id === clone.id).enabled).toBe(false);
    // 不复制素材时新姿态保持空白，不冒充其他姿态图片。
    const blank = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/copy`,
      payload: { copyAssets: false, name: '空白复制' },
    });
    expect(blank.statusCode).toBe(200);
    const blankPose = readJson(descriptorPath(dataDir, id)).poses.find(
      (pose: { name: string }) => pose.name === '空白复制',
    );
    expect(blankPose.assets.fullImage).toBe('');
  });

  it('编辑姿态反向同步兼容视图，剧本可按名称 / ID 精确匹配', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const response = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/standing`,
      payload: {
        name: '自然站立', categoryId: 'sitting', description: '改了类别',
        anchor: { x: 90, y: 300 }, anchorLabel: '座面接触点',
        defaultSize: { width: 400, height: 800 },
      },
    });
    expect(response.statusCode).toBe(200);
    const descriptor = readJson(descriptorPath(dataDir, id));
    const pose = descriptor.poses.find((item: { id: string }) => item.id === 'standing');
    expect(pose).toMatchObject({ name: '自然站立', categoryId: 'sitting', enabled: true });
    // poses 为主：反向投影到 V1.2 兼容视图，且不被兼容视图旧值覆盖。
    expect(descriptor.layered.standing.anchor).toEqual({ x: 90, y: 300 });
    expect(descriptor.layered.standing.anchorLabel).toBe('座面接触点');
    expect(descriptor.layered.standing.size).toEqual({ width: 400, height: 800 });
    const config = poseConfigOf(descriptor as Parameters<typeof poseConfigOf>[0]);
    expect(normalizePoseId('自然站立', config)).toBe('standing');
    expect(normalizePoseId('standing', config)).toBe('standing');
    expect(normalizePoseId('站着', config)).toBe('standing'); // 旧别名
    expect(normalizePoseId('不存在的姿态', config)).toBeNull();
  });

  it('启用停用、全量排序与默认姿态设置均真实落盘，非法排序被拒绝', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    await addPose(app, id, { name: '蹲下观察', categoryId: 'crouching', id: 'crouch_observe' });
    await addPose(app, id, { name: '平躺', categoryId: 'lying', id: 'lie_flat' });
    const reorder = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/reorder`,
      payload: { orderedIds: ['lie_flat', 'crouch_observe', 'sitting', 'standing'] },
    });
    expect(reorder.statusCode).toBe(200);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.map((pose: { id: string; sortOrder: number }) => [pose.id, pose.sortOrder]))
      .toEqual([['standing', 3], ['sitting', 2], ['crouch_observe', 1], ['lie_flat', 0]]);
    const bad = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/reorder`,
      payload: { orderedIds: ['standing', 'standing'] },
    });
    expect(bad.statusCode).toBe(400);
    const disabled = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/lie_flat`,
      payload: { enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(readJson(descriptorPath(dataDir, id)).poses.find((p: { id: string }) => p.id === 'lie_flat').enabled).toBe(false);
    const setDefault = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/default-pose`,
      payload: { poseId: 'crouch_observe' },
    });
    expect(setDefault.statusCode).toBe(200);
    expect(readJson(descriptorPath(dataDir, id)).defaultPoseId).toBe('crouch_observe');
    const invalidDefault = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/default-pose`,
      payload: { poseId: 'ghost_pose' },
    });
    expect(invalidDefault.statusCode).toBe(400);
    const automatic = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/default-pose`,
      payload: { poseId: null },
    });
    expect(automatic.statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.defaultPoseId).toBe('crouch_observe'); // 按显示顺序取第一个启用姿态
  });

  it('自定义类别新增 / 删除，默认类别与被引用类别不可删除', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const created = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/pose-categories`,
      payload: { id: 'special', name: '特殊类' },
    });
    expect(created.statusCode).toBe(200);
    expect(readJson(descriptorPath(dataDir, id)).poseCategories.some((c: { id: string }) => c.id === 'special')).toBe(true);
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/pose-categories`,
      payload: { id: 'special', name: '重复' },
    })).statusCode).toBe(400);
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/pose-categories`,
      payload: { id: 'standing', name: '覆盖默认' },
    })).statusCode).toBe(400);
    await addPose(app, id, { id: 'special_pose', name: '特殊姿态', categoryId: 'special' });
    expect((await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/pose-categories/special`,
    })).statusCode).toBe(400);
    expect((await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/pose-categories/standing`,
    })).statusCode).toBe(400);
    await app.inject({ method: 'DELETE', url: `/api/library/characters/${id}/poses/special_pose` });
    expect((await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/pose-categories/special`,
    })).statusCode).toBe(200);
    expect(readJson(descriptorPath(dataDir, id)).poseCategories.map((c: { id: string }) => c.id)).toEqual([
      'standing', 'sitting', 'crouching', 'kneeling', 'lying', 'bending_leaning',
    ]);
  });

  it('引用检查：实例引用先阻止删除，确认后替换到默认姿态且不删除原始素材', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    await addPose(app, id, { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' });
    const projectId = await createProject(app);
    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'character', assetId: id },
    });
    expect(added.statusCode).toBe(200);
    const instanceId = (added.json().data as { instanceId: string }).instanceId;
    const changed = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instanceId}`,
      payload: { poseId: 'crouch_observe' },
    });
    expect(changed.statusCode).toBe(200);
    const usages = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/poses/crouch_observe/usages`,
    });
    expect(usages.statusCode).toBe(200);
    expect(usages.json().data.usages).toHaveLength(1);
    expect(usages.json().data.usages[0]).toMatchObject({ projectId, source: 'instance' });
    expect(usages.json().data.blocking).toBe(false);
    const first = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/crouch_observe`,
    });
    expect(first.statusCode).toBe(400);
    expect(first.json().error.message).toContain('引用');
    const confirmed = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/crouch_observe?confirmed=true`,
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.replacedInstances).toHaveLength(1);
    expect(confirmed.json().data.replacementPoseId).toBe('standing');
    const instances = readJson(path.join(dataDir, 'projects', projectId, 'instances.json')).instances;
    expect(instances.find((item: { instanceId: string }) => item.instanceId === instanceId).poseId).toBe('standing');
    expect(readJson(descriptorPath(dataDir, id)).poses.map((p: { id: string }) => p.id))
      .toEqual(['standing', 'sitting']);
    expect(existsSync(descriptorPath(dataDir, id))).toBe(true);
  });

  it('引用检查：剧本草稿与时间轴引用阻止强制删除，必须先替换引用', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    await addPose(app, id, { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' });
    const projectId = await createProject(app, '剧本引用项目');
    const scriptsDir = path.join(dataDir, 'projects', projectId, 'scripts');
    const animationDir = path.join(dataDir, 'projects', projectId, 'animation');
    mkdirSync(scriptsDir, { recursive: true });
    mkdirSync(animationDir, { recursive: true });
    writeFileSync(
      path.join(scriptsDir, 'parsed-draft.json'),
      JSON.stringify({ scenes: [{ dialogues: [{ character: '老王', posture: 'crouch_observe' }] }] }),
    );
    writeFileSync(
      path.join(animationDir, 'animation.json'),
      JSON.stringify({ events: [{ poseId: 'crouch_observe', startFrame: 0 }] }),
    );
    const usages = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/poses/crouch_observe/usages`,
    });
    expect(usages.json().data.usages.map((item: { source: string }) => item.source).sort())
      .toEqual(['script', 'timeline']);
    expect(usages.json().data.blocking).toBe(true);
    const forced = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/crouch_observe?confirmed=true`,
    });
    expect(forced.statusCode).toBe(400);
    expect(forced.json().error.message).toContain('请先替换引用');
    expect(readJson(descriptorPath(dataDir, id)).poses.some((p: { id: string }) => p.id === 'crouch_observe')).toBe(true);
  });

  it('保留姿态 standing 不可删除；整包保存不能绕过引用检查', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    await addPose(app, id, { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' });
    const protectedDelete = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/standing`,
    });
    expect(protectedDelete.statusCode).toBe(400);
    expect(protectedDelete.json().error.message).toContain('保留姿态');
    const projectId = await createProject(app);
    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'character', assetId: id },
    });
    const instanceId = (added.json().data as { instanceId: string }).instanceId;
    await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instanceId}`,
      payload: { poseId: 'crouch_observe' },
    });
    const descriptor = readJson(descriptorPath(dataDir, id));
    descriptor.poses = descriptor.poses.filter((pose: { id: string }) => pose.id !== 'crouch_observe');
    const bypass = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/editor`,
      payload: descriptor,
    });
    expect(bypass.statusCode).toBe(400);
    expect(bypass.json().error.message).toContain('姿态管理的删除操作');
    expect(readJson(descriptorPath(dataDir, id)).poses.some((p: { id: string }) => p.id === 'crouch_observe')).toBe(true);
  });

  it('姿态操作创建版本快照，旧 /api/assets 与素材库状态无回归', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const before = readJson(descriptorPath(dataDir, id)).version;
    await addPose(app, id, { name: '单膝跪地', categoryId: 'kneeling', id: 'kneel_one' });
    const after = readJson(descriptorPath(dataDir, id)).version;
    expect(after).toBeGreaterThan(before);
    const versions = path.join(dataDir, 'global-assets', 'versions', id);
    expect(existsSync(versions)).toBe(true);
    const legacy = await app.inject({ method: 'GET', url: '/api/assets' });
    expect(legacy.statusCode).toBe(200);
    expect(Array.isArray(legacy.json().data)).toBe(true);
    expect(legacy.json().data.length).toBeGreaterThan(0);
    const status = await app.inject({ method: 'GET', url: '/api/library/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.health.some((item: { assetId: string }) => item.assetId === id)).toBe(true);
  });
});
