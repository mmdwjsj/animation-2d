import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { AssetLibraryService } from './services/assetLibraryService';
import { validateImage } from './utils/imageValidation';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-character-api-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

/** 构造带合法 PNG 签名与 IHDR 的测试图片（尺寸由服务端真实解析）。 */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function webp(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(34);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(26, 4);
  buffer.write('WEBP', 8, 'ascii');
  buffer.write('VP8X', 12, 'ascii');
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}

async function createCharacter(app: FastifyInstance, mode: 'full_image' | 'layered' = 'full_image') {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name: '新人物', mode },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as { descriptor: { id: string; mode: string }; health: string };
}

async function state(app: FastifyInstance, id: string) {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data as {
    descriptor: Record<string, unknown> & {
      id: string;
      name: string;
      mode: string;
      version: number;
      scale: number;
      anchor: { x: number; y: number };
      fullImage: {
        standing: { file: string; width: number; height: number } | null;
        sitting: { file: string; width: number; height: number } | null;
      };
      layered: {
        standing: { layers: { role: string; file: string; box: { x: number; y: number; width: number; height: number }; zIndex: number; visible: boolean; scale: number }[] };
        sitting: { layers: { role: string; file: string; box: { x: number; y: number; width: number; height: number }; zIndex: number; visible: boolean; scale: number }[] };
      };
    };
    asset: { id: string; name: string; version: number; file: string };
    nodes: { node: string; configured: boolean; exists: boolean }[];
    health: string;
  };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('图片上传校验', () => {
  it('真实解析 PNG / WebP 尺寸，拒绝非法格式、超大文件与不符文件名', () => {
    expect(validateImage(png(320, 480), 'standing.png')).toMatchObject({ extension: 'png', width: 320, height: 480 });
    expect(validateImage(webp(1080, 1920), 'bg.webp')).toMatchObject({ extension: 'webp', width: 1080, height: 1920 });
    expect(() => validateImage(Buffer.from('not an image'), 'x.png')).toThrow(/不支持的图片格式/);
    expect(() => validateImage(png(1, 1), 'standing.jpg')).toThrow(/扩展名与图片实际格式不符/);
    expect(() => validateImage(png(1, 1), '../evil.png')).toThrow(/文件名不合法/);
    expect(() => validateImage(Buffer.alloc(11 * 1024 * 1024, 0x89), 'big.png')).toThrow(/超过大小限制/);
  });
});

describe('人物素材编辑器 API', () => {
  it('创建空白人物：状态如实为未配置，描述符真实落盘且刷新后仍存在', async () => {
    const { app, dataDir } = await fixture();
    const created = await createCharacter(app);
    const id = created.descriptor.id;
    expect(created.health).toBe('unconfigured');
    const current = await state(app, id);
    expect(current.nodes.map((node) => node.node)).toEqual(['standing', 'sitting']);
    expect(current.nodes.every((node) => !node.configured)).toBe(true);
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', id, 'character.json'))).toBe(true);

    // 重新构建应用 = 刷新浏览器 / 重启服务
    const reopened = await buildApp({ dataDir });
    apps.push(reopened);
    expect((await state(reopened, id)).descriptor.id).toBe(id);
    expect(new AssetLibraryService(dataDir).listGlobal('character')).toHaveLength(1);
  });

  it('上传、替换、删除节点都是真实文件操作并带白名单访问控制', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createCharacter(app)).descriptor.id;
    const image = png(200, 300);

    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: image.toString('base64') },
    });
    expect(uploaded.statusCode).toBe(200);
    let current = await state(app, id);
    expect(current.health).toBe('partial');
    const libraryStatus = await app.inject({ method: 'GET', url: '/api/library/status' });
    expect(
      (libraryStatus.json().data as { health: { assetId: string; health: string }[] }).health.find(
        (item) => item.assetId === id,
      )?.health,
    ).toBe('partial');
    expect(current.nodes.find((node) => node.node === 'standing')).toMatchObject({ configured: true, exists: true });
    expect((current.descriptor.fullImage as { standing: { width: number; height: number; file: string } }).standing).toMatchObject({ width: 200, height: 300, file: 'standing.png' });
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', id, 'standing.png'))).toBe(true);

    const file = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/asset/standing.png` });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('image/png');
    expect(file.rawPayload.equals(image)).toBe(true);
    const blocked = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/asset/character.json` });
    expect(blocked.statusCode).toBe(404);

    // 替换：WebP 覆盖同一节点
    const replacement = webp(640, 360);
    const replaced = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.webp', base64: replacement.toString('base64') },
    });
    expect(replaced.statusCode).toBe(200);
    expect((await state(app, id)).descriptor.fullImage.standing?.file).toBe('standing.webp');

    // 非法上传全部给出 400，不产生半成品
    const badFormat = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'bad.png', base64: Buffer.from('hello').toString('base64') },
    });
    expect(badFormat.statusCode).toBe(400);
    const badNode = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing/body', filename: 'body.png', base64: image.toString('base64') },
    });
    expect(badNode.statusCode).toBe(400);

    const deleted = await app.inject({ method: 'DELETE', url: `/api/library/characters/${id}/files?node=standing` });
    expect(deleted.statusCode).toBe(200);
    current = await state(app, id);
    expect(current.health).toBe('unconfigured');
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', id, 'standing.webp'))).toBe(false);
  });

  it('分层节点上传、属性保存与模式切换不丢失两种模式的数据', async () => {
    const { app } = await fixture();
    const id = (await createCharacter(app)).descriptor.id;
    const image = png(360, 600);
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: image.toString('base64') },
    });

    const switched = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/mode`,
      payload: { mode: 'layered' },
    });
    expect(switched.statusCode).toBe(200);
    let current = await state(app, id);
    expect(current.descriptor.mode).toBe('layered');
    expect(current.nodes.length).toBe(14);
    // 切到分层模式后，完整图片数据仍在描述符里
    expect((current.descriptor.fullImage as { standing: { file: string } }).standing.file).toBe('standing.png');

    const uploadedLayer = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing/body', filename: 'body.png', base64: image.toString('base64') },
    });
    expect(uploadedLayer.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/library/characters/${id}/asset/standing/body.png` })).statusCode).toBe(200);

    // 保存描述符：层位置、尺寸、图层、显示状态、缩放与人物元数据
    current = await state(app, id);
    const descriptor = current.descriptor as unknown as {
      id: string; name: string; scale: number; anchor: { x: number; y: number };
      layered: { standing: { layers: { role: string; box: { x: number; y: number; width: number; height: number }; zIndex: number; visible: boolean; scale: number }[] } };
    };
    const body = descriptor.layered.standing.layers.find((layer) => layer.role === 'body');
    if (!body) throw new Error('缺少 body 层');
    body.box = { x: 10, y: 20, width: 200, height: 400 };
    body.zIndex = 7;
    body.visible = false;
    body.scale = 1.5;
    descriptor.name = '改过名的人物';
    descriptor.scale = 1.2;
    descriptor.anchor = { x: 0.4, y: 0.9 };
    const versionBefore = current.asset.version;
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/editor`,
      payload: descriptor,
    });
    expect(saved.statusCode).toBe(200);
    current = await state(app, id);
    expect(current.descriptor.name).toBe('改过名的人物');
    expect(current.asset.name).toBe('改过名的人物');
    const indexList = await app.inject({ method: 'GET', url: '/api/library/global?kind=character' });
    expect((indexList.json().data as { id: string; name: string }[]).find((item) => item.id === id)?.name).toBe('改过名的人物');
    expect(current.asset.version).toBeGreaterThan(versionBefore);
    const savedBody = (current.descriptor.layered as typeof descriptor.layered).standing.layers.find((layer) => layer.role === 'body');
    expect(savedBody).toMatchObject({ box: { x: 10, y: 20, width: 200, height: 400 }, zIndex: 7, visible: false, scale: 1.5 });

    // 切回完整图片模式再切回分层，两份数据都还在
    await app.inject({ method: 'POST', url: `/api/library/characters/${id}/mode`, payload: { mode: 'full_image' } });
    expect(((await state(app, id)).descriptor.fullImage as { standing: { file: string } }).standing.file).toBe('standing.png');
    await app.inject({ method: 'POST', url: `/api/library/characters/${id}/mode`, payload: { mode: 'layered' } });
    expect((await state(app, id)).descriptor.layered.standing.layers.find((l) => l.role === 'body')?.file).toBe('standing/body.png');
  });

  it('人物保存生成真实历史版本快照，被项目引用后禁止删除', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createCharacter(app)).descriptor.id;
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: png(10, 20).toString('base64') },
    });
    const current = await state(app, id);
    const library = new AssetLibraryService(dataDir);
    const snapshot = library.resolveFile({ sourceType: 'global' }, id, current.asset.version - 1);
    expect(snapshot).not.toBeNull();
    expect(existsSync(snapshot ?? '')).toBe(true);

    const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '引用项目' } });
    const projectId = project.json().data.id as string;
    library.addReference(projectId, id, 0, 'global', 'char-1');
    const blocked = await app.inject({ method: 'DELETE', url: `/api/library/global/${id}` });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('阻止删除');
  });

  it('复制人物后新描述符重新绑定 ID 且素材文件独立存在', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createCharacter(app)).descriptor.id;
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: png(10, 20).toString('base64') },
    });
    const copy = await app.inject({
      method: 'POST',
      url: `/api/library/assets/${id}/copy`,
      payload: { target: 'global', name: '人物副本' },
    });
    expect(copy.statusCode).toBe(200);
    const copyId = copy.json().data.id as string;
    const copied = await state(app, copyId);
    expect(copied.descriptor.id).toBe(copyId);
    expect(copied.descriptor.name).toBe('人物副本');
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', copyId, 'standing.png'))).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/api/library/characters/${copyId}/asset/standing.png` })).statusCode).toBe(200);
  });

  it('V1.0 迁移进来的分层人物可在编辑器中读取并保留原有层文件', async () => {
    const { app } = await fixture();
    await app.inject({ method: 'POST', url: '/api/library/migrate' });
    const current = await state(app, 'char-old-wang');
    expect(current.descriptor.mode).toBe('layered');
    expect(current.health).toBe('complete');
    expect(current.nodes.length).toBe(14);
    expect(current.nodes.every((node) => node.configured && node.exists)).toBe(true);
    const layers = (
      current.descriptor.layered as {
        standing: { layers: { role: string; file: string }[] };
      }
    ).standing.layers;
    const body = layers.find((layer) => layer.role === 'body');
    expect(body?.file).toBe('standing/body.svg');
    const file = await app.inject({
      method: 'GET',
      url: `/api/library/characters/char-old-wang/asset/${body?.file ?? ''}`,
    });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('image/svg+xml');
  });
});
