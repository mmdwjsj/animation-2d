import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-prop-api-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

/** 最小合法 PNG 头（IHDR 含真实宽高），与 imageValidation 的二进制解析一致。 */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

interface PropState {
  descriptor: {
    id: string;
    name: string;
    description: string;
    category: string;
    version: number;
    image: { file: string; naturalWidth: number; naturalHeight: number };
    cover: { file: string; naturalWidth: number; naturalHeight: number };
    defaultWidth: number;
    defaultHeight: number;
    anchorX: number;
    anchorY: number;
    defaultZIndex: number;
  };
  asset: {
    id: string;
    name: string;
    version: number;
    file: string;
    category: string;
    width: number;
    height: number;
    anchorX: number;
    anchorY: number;
  };
  health: string;
  missingFiles: string[];
  usages: { sceneId: string; sceneName: string; instances: string[]; version: number; outdated: boolean }[];
}

async function state(app: FastifyInstance, id: string): Promise<PropState> {
  const response = await app.inject({ method: 'GET', url: `/api/library/props/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data as PropState;
}

async function createProp(app: FastifyInstance, name = '新道具'): Promise<PropState> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/props',
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as PropState;
}

async function save(app: FastifyInstance, current: PropState): Promise<PropState> {
  const response = await app.inject({
    method: 'PUT',
    url: `/api/library/props/${current.descriptor.id}/editor`,
    payload: current.descriptor,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as PropState;
}

async function upload(
  app: FastifyInstance,
  id: string,
  target: 'image' | 'cover',
  image: Buffer,
  filename: string,
): Promise<PropState> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/props/${id}/files`,
    payload: { target, filename, base64: image.toString('base64') },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as PropState;
}

async function createScene(app: FastifyInstance, name: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/scenes',
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return (response.json().data as { descriptor: { id: string } }).descriptor.id;
}

async function addProp(app: FastifyInstance, sceneId: string, propId: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/scenes/${sceneId}/props`,
    payload: { assetId: propId },
  });
  expect(response.statusCode).toBe(200);
}

async function sceneState(app: FastifyInstance, id: string): Promise<{
  descriptor: {
    props: { id: string; assetId: string; assetVersion: number; file: string; x: number; y: number }[];
  };
}> {
  const response = await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('道具素材编辑器 API（阶段四）', () => {
  it('创建空白道具草稿：未配置状态如实反映，prop.json 真实落盘且重启后仍存在', async () => {
    const { app, dataDir } = await fixture();
    const created = await createProp(app);
    const id = created.descriptor.id;
    expect(created.health).toBe('unconfigured');
    expect(created.descriptor.image.file).toBe('');
    expect(created.descriptor.defaultWidth).toBe(320);
    expect(created.descriptor.category).toBe('未分类');
    expect(created.asset.file).toBe(`prop/${id}/prop.json`);
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', id, 'prop.json'))).toBe(true);

    const reopened = await buildApp({ dataDir });
    apps.push(reopened);
    expect((await state(reopened, id)).descriptor.id).toBe(id);
  });

  it('上传主图：真实校验尺寸与格式，默认宽高跟随图片，HTTP 图片字节一致', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app)).descriptor.id;
    const image = png(240, 120);
    const uploaded = await upload(app, id, 'image', image, 'sofa.png');
    expect(uploaded.health).toBe('complete');
    expect(uploaded.descriptor.image).toEqual({
      file: 'image.png',
      naturalWidth: 240,
      naturalHeight: 120,
    });
    expect(uploaded.descriptor.defaultWidth).toBe(240);
    expect(uploaded.descriptor.defaultHeight).toBe(120);
    expect(readFileSync(path.join(dataDir, 'global-assets', 'prop', id, 'image.png'))).toEqual(image);

    const served = await app.inject({ method: 'GET', url: `/api/library/props/${id}/asset/image.png` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/png');
    expect(Buffer.from(served.rawPayload)).toEqual(image);

    const outside = await app.inject({ method: 'GET', url: `/api/library/props/${id}/asset/prop.json` });
    expect(outside.statusCode).toBe(404);
  });

  it('非法上传被拒绝且不破坏原有图片：格式、扩展名、base64、文件名', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app)).descriptor.id;
    const image = png(80, 60);
    await upload(app, id, 'image', image, 'ok.png');
    const cases: { filename: string; base64: string; reason: string }[] = [
      { filename: 'bad.png', base64: Buffer.from('not an image').toString('base64'), reason: '不支持的图片格式' },
      { filename: 'bad.jpg', base64: image.toString('base64'), reason: '扩展名与图片实际格式不符' },
      { filename: 'bad.txt', base64: image.toString('base64'), reason: '文件名不合法' },
      { filename: 'bad.png', base64: '@@@not-base64@@@', reason: 'base64' },
    ];
    for (const item of cases) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/library/props/${id}/files`,
        payload: { target: 'image', filename: item.filename, base64: item.base64 },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.message).toContain(item.reason);
    }
    // 校验失败不得改动版本或文件
    expect((await state(app, id)).descriptor.image.file).toBe('image.png');
    expect(readFileSync(path.join(dataDir, 'global-assets', 'prop', id, 'image.png'))).toEqual(image);
  });

  it('保存属性：名称分类描述宽高锚点真实持久化并同步素材库索引', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app)).descriptor.id;
    await upload(app, id, 'image', png(100, 200), 'a.png');
    const before = await state(app, id);
    before.descriptor.name = '自测沙发改名';
    before.descriptor.category = '家具';
    before.descriptor.description = '放在客厅';
    before.descriptor.defaultWidth = 400;
    before.descriptor.defaultHeight = 260;
    before.descriptor.anchorX = 0.25;
    before.descriptor.anchorY = 0.75;
    before.descriptor.defaultZIndex = 7;
    const saved = await save(app, before);
    expect(saved.asset.name).toBe('自测沙发改名');
    expect(saved.asset.version).toBeGreaterThan(before.asset.version);
    expect(saved.descriptor.defaultZIndex).toBe(7);
    const list = await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' });
    const record = (list.json().data as PropState['asset'][]).find((item) => item.id === id);
    expect(record).toMatchObject({
      name: '自测沙发改名',
      category: '家具',
      width: 400,
      height: 260,
      anchorX: 0.25,
      anchorY: 0.75,
    });
    expect(existsSync(path.join(dataDir, 'global-assets', 'versions', id))).toBe(true);
    const disk = JSON.parse(readFileSync(path.join(dataDir, 'global-assets', 'prop', id, 'prop.json'), 'utf8')) as { name: string; defaultZIndex: number };
    expect(disk).toMatchObject({ name: '自测沙发改名', defaultZIndex: 7 });
  });

  it('封面上传与删除、主图删除：文件与状态真实对应', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app)).descriptor.id;
    await upload(app, id, 'image', png(120, 80), 'p.png');
    const cover = await upload(app, id, 'cover', png(60, 40), 'cover.png');
    expect(cover.descriptor.cover.file).toBe('cover.png');
    expect(cover.health).toBe('complete');
    const coverServed = await app.inject({ method: 'GET', url: `/api/library/props/${id}/asset/cover.png` });
    expect(coverServed.statusCode).toBe(200);

    const removedCover = await app.inject({
      method: 'DELETE',
      url: `/api/library/props/${id}/files?target=cover`,
    });
    expect(removedCover.statusCode).toBe(200);
    expect((removedCover.json().data as PropState).descriptor.cover.file).toBe('');
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', id, 'cover.png'))).toBe(false);

    const removedImage = await app.inject({
      method: 'DELETE',
      url: `/api/library/props/${id}/files?target=image`,
    });
    expect(removedImage.statusCode).toBe(200);
    expect((removedImage.json().data as PropState).health).toBe('unconfigured');
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', id, 'image.png'))).toBe(false);
  });

  it('复制道具：新 assetId、描述符重绑定、文件独立，改副本不影响原件', async () => {
    const { app } = await fixture();
    const id = (await createProp(app, '原道具')).descriptor.id;
    await upload(app, id, 'image', png(111, 222), 'x.png');
    const copied = await app.inject({
      method: 'POST',
      url: `/api/library/assets/${id}/copy`,
      payload: { target: 'global', name: '原道具 副本' },
    });
    expect(copied.statusCode).toBe(200);
    const copyId = (copied.json().data as { id: string }).id;
    const copy = await state(app, copyId);
    expect(copy.descriptor.id).toBe(copyId);
    expect(copy.descriptor.name).toBe('原道具 副本');
    expect(copy.descriptor.image.file).toBe('image.png');
    expect(copy.health).toBe('complete');
    copy.descriptor.name = '副本改名';
    await save(app, copy);
    expect((await state(app, id)).descriptor.name).toBe('原道具');
  });

  it('V1.0 迁移的 svg 道具可在编辑器打开，原 svg 保留为主图且不丢失', async () => {
    const { app, dataDir } = await fixture();
    const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate' });
    expect(migrated.statusCode).toBe(200);
    const current = await state(app, 'prop-sofa');
    expect(current.descriptor.image.file).toBe('sofa.svg');
    expect(current.health).toBe('complete');
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', 'prop-sofa', 'sofa.svg'))).toBe(true);
    const served = await app.inject({ method: 'GET', url: '/api/library/props/prop-sofa/asset/sofa.svg' });
    expect(served.statusCode).toBe(200);
  });

  it('跨场景复用：同一道具加入两个场景、引用可查询、删除被阻止', async () => {
    const { app } = await fixture();
    const id = (await createProp(app, '可复用沙发')).descriptor.id;
    await upload(app, id, 'image', png(200, 100), 'sofa.png');
    const sceneA = await createScene(app, '场景甲');
    const sceneB = await createScene(app, '场景乙');
    await addProp(app, sceneA, id);
    await addProp(app, sceneB, id);

    const usages = await app.inject({ method: 'GET', url: `/api/library/props/${id}/usages` });
    expect(usages.statusCode).toBe(200);
    const usageList = usages.json().data as PropState['usages'];
    expect(usageList).toHaveLength(2);
    expect(usageList.map((item) => item.sceneName).sort()).toEqual(['场景乙', '场景甲']);
    expect(usageList.every((item) => item.instances.length === 1 && !item.outdated)).toBe(true);
    expect((await state(app, id)).usages).toHaveLength(2);

    const blocked = await app.inject({ method: 'DELETE', url: `/api/library/global/${id}` });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('场景复用');

    // 从两个场景移除后即可删除
    for (const sceneId of [sceneA, sceneB]) {
      const scene = await sceneState(app, sceneId);
      const propId = scene.descriptor.props[0].id;
      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/library/scenes/${sceneId}/files?target=prop&propId=${propId}`,
      });
      expect(removed.statusCode).toBe(200);
    }
    expect((await state(app, id)).usages).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/library/global/${id}` })).statusCode).toBe(200);
  });

  it('新道具（prop.json 描述符）加入场景时复制真实主图而非描述符文件', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app, '图片道具')).descriptor.id;
    const image = png(220, 110);
    await upload(app, id, 'image', image, 'lamp.png');
    const version = (await state(app, id)).asset.version;
    const sceneId = await createScene(app, '道具图验证');
    await addProp(app, sceneId, id);
    const scene = await sceneState(app, sceneId);
    const prop = scene.descriptor.props[0];
    expect(prop.file).toMatch(/^props\/prop-.*\.png$/);
    expect(prop.assetVersion).toBe(version);
    expect(readFileSync(path.join(dataDir, 'global-assets', 'scene', sceneId, ...prop.file.split('/')))).toEqual(image);
    const served = await app.inject({
      method: 'GET',
      url: `/api/library/scenes/${sceneId}/asset/${prop.file}`,
    });
    expect(served.statusCode).toBe(200);
    expect(Buffer.from(served.rawPayload)).toEqual(image);
  });

  it('主动同步新版本：只更新指定场景的图片副本与固定版本，布局与其他场景不变', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app, '会升级的灯')).descriptor.id;
    await upload(app, id, 'image', png(100, 100), 'lamp.png');
    const versionAtAdd = (await state(app, id)).asset.version;
    const sceneA = await createScene(app, '同步场景甲');
    const sceneB = await createScene(app, '同步场景乙');
    await addProp(app, sceneA, id);
    await addProp(app, sceneB, id);
    const beforeA = await sceneState(app, sceneA);
    const beforeB = await sceneState(app, sceneB);
    expect(beforeA.descriptor.props[0].assetVersion).toBe(versionAtAdd);

    // 替换主图 → 版本递增 → 两个场景都标记为过时
    const newImage = png(160, 90);
    await upload(app, id, 'image', newImage, 'lamp2.png');
    const afterUpload = await state(app, id);
    expect(afterUpload.asset.version).toBeGreaterThan(versionAtAdd);
    expect(afterUpload.usages.every((item) => item.outdated)).toBe(true);
    expect((await sceneState(app, sceneA)).descriptor.props[0].file).toBe(beforeA.descriptor.props[0].file);

    const sync = await app.inject({
      method: 'POST',
      url: `/api/library/props/${id}/sync`,
      payload: { sceneIds: [sceneA] },
    });
    expect(sync.statusCode).toBe(200);
    const result = sync.json().data as { syncedScenes: string[]; skippedScenes: string[]; version: number };
    expect(result.syncedScenes).toEqual([sceneA]);
    expect(result.skippedScenes).toEqual([sceneB]);
    expect(result.version).toBe(afterUpload.asset.version);

    const afterA = await sceneState(app, sceneA);
    expect(afterA.descriptor.props[0].assetVersion).toBe(result.version);
    expect(afterA.descriptor.props[0].file).toBe(`props/${beforeA.descriptor.props[0].id}.png`);
    expect(afterA.descriptor.props[0].x).toBe(beforeA.descriptor.props[0].x);
    expect(readFileSync(path.join(dataDir, 'global-assets', 'scene', sceneA, 'props', `${beforeA.descriptor.props[0].id}.png`))).toEqual(newImage);
    const afterB = await sceneState(app, sceneB);
    expect(afterB.descriptor.props[0].assetVersion).toBe(versionAtAdd);
    expect(afterB.descriptor.props[0].file).toBe(beforeB.descriptor.props[0].file);

    const usages = await app.inject({ method: 'GET', url: `/api/library/props/${id}/usages` });
    const list = usages.json().data as PropState['usages'];
    expect(list.find((item) => item.sceneId === sceneA)?.outdated).toBe(false);
    expect(list.find((item) => item.sceneId === sceneB)?.outdated).toBe(true);

    // 不指定 sceneIds 时同步全部过时场景
    const syncAll = await app.inject({
      method: 'POST',
      url: `/api/library/props/${id}/sync`,
      payload: {},
    });
    expect((syncAll.json().data as { syncedScenes: string[] }).syncedScenes).toEqual([sceneB]);
  });

  it('健康检查与素材库列表状态一致，未配置与损坏如实反映', async () => {
    const { app, dataDir } = await fixture();
    const id = (await createProp(app)).descriptor.id;
    const statusBefore = await app.inject({ method: 'GET', url: '/api/library/status' });
    const healthBefore = (statusBefore.json().data as { health: { assetId: string; health: string }[] }).health.find((item) => item.assetId === id);
    expect(healthBefore?.health).toBe('unconfigured');
    await upload(app, id, 'image', png(30, 30), 't.png');
    const statusAfter = await app.inject({ method: 'GET', url: '/api/library/status' });
    const healthAfter = (statusAfter.json().data as { health: { assetId: string; health: string }[] }).health.find((item) => item.assetId === id);
    expect(healthAfter?.health).toBe('complete');
    expect((await state(app, id)).health).toBe('complete');
    rmSync(path.join(dataDir, 'global-assets', 'prop', id, 'image.png'));
    expect((await state(app, id)).health).toBe('file_error');
  });
});
