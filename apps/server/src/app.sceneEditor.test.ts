import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-scene-api-'));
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

interface SceneState {
  descriptor: {
    id: string;
    name: string;
    version: number;
    aspectRatio: string;
    canvas: { width: number; height: number };
    background: {
      file: string;
      naturalWidth: number;
      naturalHeight: number;
      x: number;
      y: number;
      width: number;
      height: number;
      scale: number;
      fit: string;
      stretchConfirmed: boolean;
    };
    props: {
      id: string;
      name: string;
      assetId: string;
      file: string;
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
      zIndex: number;
      visible: boolean;
    }[];
    anchors: { id: string; name: string; x: number; y: number }[];
  };
  asset: { id: string; name: string; version: number; file: string };
  health: string;
  missingFiles: string[];
}

async function state(app: FastifyInstance, id: string): Promise<SceneState> {
  const response = await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data as SceneState;
}

async function createScene(app: FastifyInstance, name = '新场景'): Promise<SceneState> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/scenes',
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as SceneState;
}

async function save(app: FastifyInstance, current: SceneState): Promise<SceneState> {
  const response = await app.inject({
    method: 'PUT',
    url: `/api/library/scenes/${current.descriptor.id}/editor`,
    payload: current.descriptor,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as SceneState;
}

async function upload(
  app: FastifyInstance,
  id: string,
  target: 'background' | 'prop',
  image: Buffer,
  filename: string,
  propId?: string,
): Promise<SceneState> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/scenes/${id}/files`,
    payload: { target, filename, base64: image.toString('base64'), ...(propId ? { propId } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as SceneState;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('场景素材编辑器 API（阶段三）', () => {
  it('创建空白场景草稿：未配置状态如实反映，scene.json 真实落盘且重启后仍存在', async () => {
    const { app, dataDir } = await fixture();
    const created = await createScene(app);
    const id = created.descriptor.id;
    expect(created.health).toBe('unconfigured');
    expect(created.descriptor.canvas).toEqual({ width: 1080, height: 1920 });
    expect(created.descriptor.aspectRatio).toBe('9:16');
    expect(created.descriptor.background.fit).toBe('cover');
    expect(created.descriptor.props).toEqual([]);
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, 'scene.json'))).toBe(true);
    expect(created.asset.file).toBe(`scene/${id}/scene.json`);

    const reopened = await buildApp({ dataDir });
    apps.push(reopened);
    const again = await state(reopened, id);
    expect(again.descriptor.id).toBe(id);
    expect(again.health).toBe('unconfigured');
  });

  it('上传背景是真实文件操作：落盘、HTTP 字节一致、健康状态与版本快照', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createScene(app)).descriptor.id;
    const image = png(800, 600);

    const uploaded = await upload(app, id, 'background', image, 'bg.png');
    expect(uploaded.descriptor.background.file).toBe('background.png');
    expect(uploaded.descriptor.background.naturalWidth).toBe(800);
    expect(uploaded.descriptor.background.naturalHeight).toBe(600);
    expect(uploaded.health).toBe('complete');
    const file = path.join(dataDir, 'global-assets', 'scene', id, 'background.png');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file).equals(image)).toBe(true);

    const served = await app.inject({
      method: 'GET',
      url: `/api/library/scenes/${id}/asset/background.png`,
    });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/png');
    expect(served.rawPayload.equals(image)).toBe(true);

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/library/scenes/${id}/asset/scene.json`,
    });
    expect(forbidden.statusCode).toBe(404);

    const status = await app.inject({ method: 'GET', url: '/api/library/status' });
    const health = (status.json().data as { health: { assetId: string; health: string }[] }).health;
    expect(health.find((item) => item.assetId === id)?.health).toBe('complete');

    // 替换背景后生成真实旧版本快照，历史文件不被覆盖。
    const replaced = await upload(app, id, 'background', png(1000, 500), 'bg2.png');
    expect(replaced.descriptor.background.naturalWidth).toBe(1000);
    expect(replaced.asset.version).toBeGreaterThan(uploaded.asset.version);
    expect(existsSync(path.join(dataDir, 'global-assets', 'versions', id, 'v1'))).toBe(true);
  });

  it('拒绝非法图片与非法删除参数，不产生残留文件', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createScene(app)).descriptor.id;
    const bad = await app.inject({
      method: 'POST',
      url: `/api/library/scenes/${id}/files`,
      payload: { target: 'background', filename: 'bg.png', base64: Buffer.from('not image').toString('base64') },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/不支持的图片格式/);
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, 'background.png'))).toBe(false);

    const badDelete = await app.inject({
      method: 'DELETE',
      url: `/api/library/scenes/${id}/files?target=prop`,
    });
    expect(badDelete.statusCode).toBe(400);
  });

  it('背景适配：contain/cover 可保存，stretch 未经确认被拒绝，确认后生效', async () => {
    const { app } = await fixture();
    const current = await createScene(app);
    const id = current.descriptor.id;
    await upload(app, id, 'background', png(800, 600), 'bg.png');

    const contain = await state(app, id);
    contain.descriptor.background.fit = 'contain';
    contain.descriptor.background.x = 30;
    contain.descriptor.background.scale = 1.2;
    const saved = await save(app, contain);
    expect(saved.descriptor.background.fit).toBe('contain');
    expect(saved.descriptor.background.scale).toBe(1.2);

    const stretch = await state(app, id);
    stretch.descriptor.background.fit = 'stretch';
    const rejected = await app.inject({
      method: 'PUT',
      url: `/api/library/scenes/${id}/editor`,
      payload: stretch.descriptor,
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.message).toMatch(/变形/);
    expect((await state(app, id)).descriptor.background.fit).toBe('contain');

    const confirmed = await state(app, id);
    confirmed.descriptor.background.fit = 'stretch';
    confirmed.descriptor.background.stretchConfirmed = true;
    expect((await save(app, confirmed)).descriptor.background.fit).toBe('stretch');
  });

  it('道具布局：添加、移动、缩放、旋转、图层、显示、删除均真实持久化', async () => {
    const { app, dataDir } = await fixture();
    const created = await createScene(app);
    const id = created.descriptor.id;
    const propImage = png(120, 90);

    const added = await upload(app, id, 'prop', propImage, 'chair.png');
    expect(added.descriptor.props).toHaveLength(1);
    const prop = added.descriptor.props[0];
    expect(prop.file).toMatch(/^props\/prop-[a-z0-9]+\.png$/);
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, prop.file))).toBe(true);

    const moved = await state(app, id);
    const target = moved.descriptor.props[0];
    target.x = 210;
    target.y = 340;
    target.width = 260;
    target.height = 190;
    target.rotation = 15;
    target.zIndex = 7;
    target.visible = false;
    target.name = '椅子';
    await save(app, moved);

    const reopened = await buildApp({ dataDir });
    apps.push(reopened);
    const again = await state(reopened, id);
    expect(again.descriptor.props[0]).toMatchObject({
      x: 210, y: 340, width: 260, height: 190, rotation: 15, zIndex: 7, visible: false, name: '椅子',
    });
    expect(again.health).toBe('complete');

    const deleted = await reopened.inject({
      method: 'DELETE',
      url: `/api/library/scenes/${id}/files?target=prop&propId=${encodeURIComponent(target.id)}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect((deleted.json().data as SceneState).descriptor.props).toHaveLength(0);
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, prop.file))).toBe(false);
  });

  it('从全局素材库添加道具：复制真实文件，实例与原素材互不影响', async () => {
    const { app, dataDir } = await fixture();
    const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate' });
    expect(migrated.statusCode).toBe(200);
    const id = (await createScene(app)).descriptor.id;
    const added = await app.inject({
      method: 'POST',
      url: `/api/library/scenes/${id}/props`,
      payload: { assetId: 'prop-sofa' },
    });
    expect(added.statusCode).toBe(200);
    const current = added.json().data as SceneState;
    expect(current.descriptor.props).toHaveLength(1);
    expect(current.descriptor.props[0].assetId).toBe('prop-sofa');
    expect(current.descriptor.props[0].name).toBe('沙发');
    const propFile = current.descriptor.props[0].file;
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, propFile))).toBe(true);
    const served = await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/asset/${propFile}` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/svg+xml');
  });

  it('复制场景生成新 assetId 且描述符重新绑定，修改副本不影响原场景', async () => {
    const { app } = await fixture();
    const original = await createScene(app, '原场景');
    const id = original.descriptor.id;
    await upload(app, id, 'background', png(1080, 1920), 'bg.png');
    await upload(app, id, 'prop', png(100, 100), 'cup.png');

    const copied = await app.inject({
      method: 'POST',
      url: `/api/library/assets/${id}/copy`,
      payload: { target: 'global', name: '原场景 副本' },
    });
    expect(copied.statusCode).toBe(200);
    const copyId = (copied.json().data as { id: string }).id;
    expect(copyId).not.toBe(id);
    const copyState = await state(app, copyId);
    expect(copyState.descriptor.id).toBe(copyId);
    expect(copyState.descriptor.name).toBe('原场景 副本');
    expect(copyState.descriptor.props).toHaveLength(1);
    expect(copyState.health).toBe('complete');

    const edited = await state(app, copyId);
    edited.descriptor.props[0].x = 999;
    await save(app, edited);
    expect((await state(app, id)).descriptor.props[0].x).not.toBe(999);
  });

  it('删除场景清理目录；名称与画布尺寸同步回素材库索引', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createScene(app)).descriptor.id;
    await upload(app, id, 'background', png(640, 360), 'bg.png');
    const current = await state(app, id);
    current.descriptor.name = '改过名的场景';
    current.descriptor.canvas = { width: 720, height: 1280 };
    const saved = await save(app, current);
    expect(saved.asset.name).toBe('改过名的场景');
    expect(saved.asset.version).toBeGreaterThan(current.asset.version);
    const list = await app.inject({ method: 'GET', url: '/api/library/global?kind=scene' });
    const record = (list.json().data as { id: string; width: number; height: number; name: string }[])
      .find((item) => item.id === id);
    expect(record).toMatchObject({ name: '改过名的场景', width: 720, height: 1280 });

    const removed = await app.inject({ method: 'DELETE', url: `/api/library/global/${id}` });
    expect(removed.statusCode).toBe(200);
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id))).toBe(false);
  });

  it('V1.0 迁移的 svg 场景可在编辑器打开，原 svg 文件保留为背景且不丢失', async () => {
    const { app, dataDir } = await fixture();
    await app.inject({ method: 'POST', url: '/api/library/migrate' });
    const current = await state(app, 'scene-office');
    expect(current.descriptor.background.file).toBe('office.svg');
    expect(current.descriptor.background.naturalWidth).toBe(1080);
    expect(current.health).toBe('complete');
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', 'scene-office', 'office.svg'))).toBe(true);
    const served = await app.inject({
      method: 'GET',
      url: '/api/library/scenes/scene-office/asset/office.svg',
    });
    expect(served.statusCode).toBe(200);
  });
});
