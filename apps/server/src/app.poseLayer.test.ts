import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { resolvePoseLayers } from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-layer-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

/** 最小合法 PNG：带签名与 IHDR，服务端会真实解析尺寸。 */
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
function characterDir(dataDir: string, id: string): string {
  return path.dirname(descriptorPath(dataDir, id));
}
function readJson(absolute: string): Record<string, any> {
  return JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, any>;
}

async function createCharacter(app: FastifyInstance, mode = 'layered', name = '分层多姿态人物'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name, mode },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.descriptor.id as string;
}

async function editor(app: FastifyInstance, id: string): Promise<any> {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function manager(app: FastifyInstance, id: string): Promise<any> {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/poses` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function uploadLayer(
  app: FastifyInstance,
  id: string,
  poseId: string,
  slot: string,
  buffer: Buffer,
  scope: 'pose' | 'shared' = 'pose',
  filename = `${slot.replace(':', '_')}.png`,
) {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses/${poseId}/layers`,
    payload: { slot, scope, filename, base64: buffer.toString('base64') },
  });
}

async function deleteLayer(
  app: FastifyInstance,
  id: string,
  poseId: string,
  slot: string,
  scope: 'pose' | 'shared' = 'pose',
  confirmed = false,
) {
  return app.inject({
    method: 'DELETE',
    url: `/api/library/characters/${id}/poses/${poseId}/layers/${encodeURIComponent(slot)}?scope=${scope}&confirmed=${confirmed}`,
  });
}

async function addPose(app: FastifyInstance, id: string, poseId: string, categoryId = 'crouching') {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses`,
    payload: { id: poseId, name: `姿态${poseId}`, categoryId },
  });
}

const SLOTS = [
  'body', 'head', 'eyes:open', 'eyes:closed',
  'mouth:closed', 'mouth:open_small', 'mouth:open_large',
];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段四：分层素材模式的多姿态素材编辑及共享/覆盖规则', () => {
  it('节点按姿态+槽位动态生成，共享层对所有姿态生效且姿态专属覆盖优先', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const initial = await editor(app, id);
    expect(initial.nodes.map((node: any) => node.node)).toEqual([
      ...SLOTS.map((slot) => `standing/${slot}`),
      ...SLOTS.map((slot) => `sitting/${slot}`),
    ]);
    expect(initial.nodes[0]).toMatchObject({
      label: '站着 · 身体', configured: false, exists: false,
      poseId: 'standing', slot: 'body', scope: 'missing', enabled: true,
    });
    expect((await manager(app, id)).missing).toHaveLength(14);

    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await editor(app, id)).nodes.filter((node: any) => node.poseId === 'crouch_observe'))
      .toHaveLength(7);

    // 人物共享眼睛素材：一次上传，所有未覆盖姿态都能解析到。
    const shared = png(40, 20);
    const uploaded = await uploadLayer(app, id, 'standing', 'eyes:open', shared, 'shared');
    expect(uploaded.statusCode).toBe(200);
    const nodes = (await editor(app, id)).nodes;
    for (const poseId of ['standing', 'sitting', 'crouch_observe']) {
      expect(nodes.find((node: any) => node.node === `${poseId}/eyes:open`))
        .toMatchObject({ configured: true, exists: true, scope: 'shared', width: 40, height: 20 });
    }
    // 共享素材不进入姿态专属层（初始槽位为空串），且缺失检查不误报。
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.sharedLayers['eyes:open']).toBe('shared/eyes_open.png');
    expect(descriptor.imageSizes['shared/eyes_open.png']).toEqual({ width: 40, height: 20 });
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.layers['eyes:open'])
      .toBe('');
    expect((await manager(app, id)).missing.filter((item: any) => item.node === 'eyes:open'))
      .toHaveLength(0);
    const file = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/shared/eyes_open.png`,
    });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(shared)).toBe(true);

    // 姿态专属覆盖优先于人物共享；其余姿态不受影响。
    const override = png(60, 30);
    expect((await uploadLayer(app, id, 'crouch_observe', 'eyes:open', override)).statusCode).toBe(200);
    const after = (await editor(app, id)).nodes;
    expect(after.find((node: any) => node.node === 'crouch_observe/eyes:open'))
      .toMatchObject({ configured: true, scope: 'pose', width: 60, height: 30 });
    expect(after.find((node: any) => node.node === 'standing/eyes:open').scope).toBe('shared');
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'crouch_observe').assets.layers['eyes:open'])
      .toBe('poses/crouch_observe/eyes_open.png');
    // 兼容视图也按解析优先级反投影，旧 V1.0/V1.2 预览链路读到正确素材。
    expect(descriptor.layered.standing.layers.find((layer: any) => layer.role === 'eyes' && layer.variant === 'open')?.file)
      .toBe('shared/eyes_open.png');
    const resolved = resolvePoseLayers(descriptor as Parameters<typeof resolvePoseLayers>[0], 'crouch_observe');
    expect(resolved.find((item) => item.slot === 'eyes:open')).toMatchObject({
      source: 'pose', file: 'poses/crouch_observe/eyes_open.png', width: 60, height: 30,
    });
    expect(resolved.find((item) => item.slot === 'body')).toMatchObject({ source: 'missing', file: '' });
  });

  it('删除专属覆盖回退共享，删除共享需确认，文件清理与版本快照有效', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadLayer(app, id, 'standing', 'eyes:open', png(40, 20), 'shared')).statusCode).toBe(200);
    expect((await uploadLayer(app, id, 'crouch_observe', 'eyes:open', png(60, 30))).statusCode).toBe(200);
    const versionBefore = readJson(descriptorPath(dataDir, id)).version;

    const removedOverride = await deleteLayer(app, id, 'crouch_observe', 'eyes:open');
    expect(removedOverride.statusCode).toBe(200);
    expect(removedOverride.json().data.editor.nodes.find((node: any) => node.node === 'crouch_observe/eyes:open'))
      .toMatchObject({ scope: 'shared', configured: true, width: 40, height: 20 });
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'crouch_observe', 'eyes_open.png'))).toBe(false);
    expect(existsSync(path.join(characterDir(dataDir, id), 'shared', 'eyes_open.png'))).toBe(true);
    expect(readJson(descriptorPath(dataDir, id)).version).toBeGreaterThan(versionBefore);
    expect(existsSync(path.join(
      dataDir, 'global-assets', 'versions', id, `v${versionBefore}`, 'poses', 'crouch_observe', 'eyes_open.png',
    ))).toBe(true);

    // 再次删除专属覆盖要明确提示没有可删的覆盖。
    const noOverride = await deleteLayer(app, id, 'crouch_observe', 'eyes:open');
    expect(noOverride.statusCode).toBe(400);
    expect(noOverride.json().error.message).toContain('人物共享素材');

    const blocked = await deleteLayer(app, id, 'standing', 'eyes:open', 'shared');
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('3 个姿态使用');
    const confirmed = await deleteLayer(app, id, 'standing', 'eyes:open', 'shared', true);
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.editor.nodes.find((node: any) => node.node === 'standing/eyes:open'))
      .toMatchObject({ scope: 'missing', configured: false });
    expect(readJson(descriptorPath(dataDir, id)).sharedLayers['eyes:open']).toBeUndefined();
    expect(existsSync(path.join(characterDir(dataDir, id), 'shared', 'eyes_open.png'))).toBe(false);
    expect((await manager(app, id)).missing.filter((item: any) => item.node === 'eyes:open'))
      .toHaveLength(3);
  });

  it('复制分层素材是真实文件复制，覆盖需确认，来源缺失/损坏明确报错', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const body = png(300, 500);
    expect((await uploadLayer(app, id, 'standing', 'body', body)).statusCode).toBe(200);
    const copy = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'body' },
    });
    expect(copy.statusCode).toBe(200);
    expect(readFileSync(path.join(characterDir(dataDir, id), 'poses', 'sitting', 'body.png')).equals(body)).toBe(true);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.layers.body)
      .toBe('poses/sitting/body.png');
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.layers.body)
      .toBe('poses/standing/body.png');

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'body' },
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('已有专属素材');
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'body', overwrite: true },
    })).statusCode).toBe(200);

    // 来源槽位缺失，不静默回退到别的姿态。
    const missingSource = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'head', overwrite: true },
    });
    expect(missingSource.statusCode).toBe(400);
    expect(missingSource.json().error.message).toContain('尚未配置素材');
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'body' },
    })).statusCode).toBe(400);

    // 源文件损坏时拒绝复制，不产生半成品。
    writeFileSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'body.png'), 'broken');
    const broken = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/layers/copy`,
      payload: { fromPoseId: 'standing', slot: 'head', fromSlot: 'body', overwrite: true },
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error.message).toContain('不支持的图片格式');
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.layers.head).toBe('');
  });

  it('几何编辑、白名单、旧通道与模式隔离无回归', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const body = png(300, 500);
    expect((await uploadLayer(app, id, 'standing', 'body', body)).statusCode).toBe(200);

    const geometry = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/standing/layers/body/geometry`,
      payload: { box: { x: 10, y: 20, width: 200, height: 400 }, zIndex: 7, visible: false, scale: 1.5 },
    });
    expect(geometry.statusCode).toBe(200);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.layerGeometry.body)
      .toMatchObject({ box: { x: 10, y: 20, width: 200, height: 400 }, zIndex: 7, visible: false, scale: 1.5 });
    expect(descriptor.layered.standing.layers.find((layer: any) => layer.role === 'body'))
      .toMatchObject({ box: { x: 10, y: 20, width: 200, height: 400 }, zIndex: 7, visible: false, scale: 1.5 });

    const allowed = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/poses/standing/body.png`,
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.rawPayload.equals(body)).toBe(true);
    expect((await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/shared/eyes_open.png`,
    })).statusCode).toBe(404);
    // body 不能作为共享素材上传，也不能按共享删除。
    expect((await uploadLayer(app, id, 'standing', 'body', body, 'shared')).statusCode).toBe(400);
    expect((await deleteLayer(app, id, 'standing', 'body', 'shared')).statusCode).toBe(400);

    // 旧 /files 分层通道仍与 poses 主数据源双向同步。
    const legacy = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'sitting/head', filename: 'head.png', base64: png(100, 120).toString('base64') },
    });
    expect(legacy.statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.layers.head)
      .toBe('sitting/head.png');
    expect(descriptor.imageSizes['sitting/head.png']).toEqual({ width: 100, height: 120 });
    const legacyDelete = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/files?node=sitting%2Fhead`,
    });
    expect(legacyDelete.statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.layers.head).toBe('');
    expect(descriptor.imageSizes['sitting/head.png']).toBeUndefined();

    // 完整图片模式人物不能使用分层通道。
    const fullId = await createCharacter(app, 'full_image', '整图人物');
    const rejected = await uploadLayer(app, fullId, 'standing', 'body', body);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.message).toContain('分层素材仅适用于分层素材模式');
    expect((await app.inject({ method: 'GET', url: '/api/assets' })).statusCode).toBe(200);
  });

  it('停用姿态仍逐项显示缺失却不破坏健康判定，共享层不冒充 body', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await addPose(app, id, 'lie_flat', 'lying')).statusCode).toBe(200);
    expect((await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/lie_flat`,
      payload: { enabled: false },
    })).statusCode).toBe(200);
    // 共享眼睛/嘴巴只覆盖可共享槽位；body/head 仍必须姿态专属。
    expect((await uploadLayer(app, id, 'standing', 'eyes:open', png(40, 20), 'shared')).statusCode).toBe(200);
    expect((await uploadLayer(app, id, 'standing', 'mouth:closed', png(30, 15), 'shared')).statusCode).toBe(200);
    expect((await uploadLayer(app, id, 'standing', 'body', png(300, 500))).statusCode).toBe(200);
    expect((await uploadLayer(app, id, 'standing', 'head', png(100, 120))).statusCode).toBe(200);

    const missing = (await manager(app, id)).missing as { poseId: string; node: string }[];
    expect(missing.some((item) => item.poseId === 'standing' && item.node === 'body')).toBe(false);
    expect(missing.some((item) => item.poseId === 'sitting' && item.node === 'body')).toBe(true);
    expect(missing.some((item) => item.poseId === 'standing' && item.node === 'eyes:open')).toBe(false);
    // 共享的眼睛/闭嘴槽位对停用姿态同样生效，剩余 5 个槽位逐项报缺失。
    expect(missing.filter((item) => item.poseId === 'lie_flat')).toHaveLength(5);
    expect(missing.some((item) => item.poseId === 'lie_flat' && item.node === 'eyes:open')).toBe(false);
    expect(missing.some((item) => item.poseId === 'lie_flat' && item.node === 'body')).toBe(true);

    const descriptor = readJson(descriptorPath(dataDir, id));
    const resolved = resolvePoseLayers(descriptor as Parameters<typeof resolvePoseLayers>[0], 'sitting');
    expect(resolved.find((item) => item.slot === 'body')).toMatchObject({ source: 'missing', file: '' });
    expect(resolved.find((item) => item.slot === 'eyes:open')?.file).toBe('shared/eyes_open.png');
    // 停用姿态节点仍在状态面板中，只是不参与关键素材健康判定。
    const state = await editor(app, id);
    expect(state.nodes.filter((node: any) => node.poseId === 'lie_flat')).toHaveLength(7);
    expect(state.nodes.filter((node: any) => node.poseId === 'lie_flat')[0].enabled).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/library/status' })).json().data.health
      .some((item: any) => item.assetId === id)).toBe(true);
  });
});
