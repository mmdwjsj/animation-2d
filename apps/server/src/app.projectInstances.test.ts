import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-instances-api-'));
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

interface AssetRecord {
  id: string;
  name: string;
  version: number;
  file: string;
  kind: string;
  sourceType: string;
}

interface Instance {
  instanceId: string;
  assetId: string;
  assetVersion: number;
  sourceType: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  posture: string;
  zIndex: number;
  visible: boolean;
  scale: number;
  sceneLayout?: {
    backgroundFit: string;
    props: { id: string; assetId: string; x: number; zIndex: number }[];
    anchors: { id: string }[];
    timeline: unknown[];
  };
}

interface ResourcesResponse {
  items: {
    assetId: string;
    sourceType: string;
    latestVersion: number;
    fixedVersion: number | null;
    instanceCount: number;
    outdated: boolean;
    health: string;
    previewUrl: string;
  }[];
  instances: Instance[];
  unknownReferences: number;
}

async function createProject(app: FastifyInstance, name = '测试项目'): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return (response.json().data as { id: string }).id;
}

async function createProp(app: FastifyInstance, name = '沙发'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/props',
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return (response.json().data as { descriptor: { id: string } }).descriptor.id;
}

async function uploadPropImage(
  app: FastifyInstance,
  id: string,
  image: Buffer,
  filename = 'sofa.png',
): Promise<number> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/props/${id}/files`,
    payload: { target: 'image', filename, base64: image.toString('base64') },
  });
  expect(response.statusCode).toBe(200);
  return (response.json().data as { asset: AssetRecord }).asset.version;
}

async function createScene(app: FastifyInstance, name = '客厅'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/scenes',
    payload: { name },
  });
  expect(response.statusCode).toBe(200);
  return (response.json().data as { descriptor: { id: string } }).descriptor.id;
}

async function uploadSceneBackground(app: FastifyInstance, id: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/scenes/${id}/files`,
    payload: { target: 'background', filename: 'bg.png', base64: png(1080, 1920).toString('base64') },
  });
  expect(response.statusCode).toBe(200);
}

async function addSceneProp(app: FastifyInstance, sceneId: string, propId: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/scenes/${sceneId}/props`,
    payload: { assetId: propId },
  });
  expect(response.statusCode).toBe(200);
}

async function addResource(
  app: FastifyInstance,
  projectId: string,
  body: Record<string, unknown>,
): Promise<Instance> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/resources`,
    payload: body,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as Instance;
}

async function resources(
  app: FastifyInstance,
  projectId: string,
  kind: string,
): Promise<ResourcesResponse> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/resources?kind=${kind}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as ResourcesResponse;
}

async function instances(app: FastifyInstance, projectId: string): Promise<Instance[]> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/instances`,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as Instance[];
}

function instancesFile(dataDir: string, projectId: string): {
  version: number;
  instances: Instance[];
} {
  return JSON.parse(
    readFileSync(path.join(dataDir, 'projects', projectId, 'instances.json'), 'utf8'),
  ) as { version: number; instances: Instance[] };
}

function referencesFile(dataDir: string, projectId: string): {
  assets: { assetId: string; version: number; sourceType: string; instances: string[] }[];
} {
  return JSON.parse(
    readFileSync(path.join(dataDir, 'projects', projectId, 'references.json'), 'utf8'),
  ) as { assets: { assetId: string; version: number; sourceType: string; instances: string[] }[] };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('工作台项目实例与版本绑定 API（阶段六）', () => {
  it('资源选择器返回真实全局素材，未添加时无固定版本与实例', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    await uploadPropImage(app, propId, png(240, 120));

    const data = await resources(app, projectId, 'prop');
    expect(data.items.length).toBe(1);
    expect(data.items[0]).toMatchObject({
      assetId: propId,
      sourceType: 'global',
      fixedVersion: null,
      instanceCount: 0,
      outdated: false,
      health: 'complete',
    });
    expect(data.items[0].previewUrl).toContain(`/api/library/assets/${propId}/preview`);
    expect(data.instances).toEqual([]);
  });

  it('从全局添加素材会生成项目实例、固定版本并落盘 instances.json 与 references.json', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    const version = await uploadPropImage(app, propId, png(240, 120));

    const instance = await addResource(app, projectId, {
      source: 'global',
      kind: 'prop',
      assetId: propId,
    });
    expect(instance).toMatchObject({
      assetId: propId,
      assetVersion: version,
      sourceType: 'global',
      kind: 'prop',
      visible: true,
      posture: 'standing',
      zIndex: 0,
    });
    expect(instance.instanceId.startsWith('inst-')).toBe(true);

    expect(instancesFile(dataDir, projectId).instances).toHaveLength(1);
    const references = referencesFile(dataDir, projectId);
    expect(references.assets).toEqual([
      { assetId: propId, version, sourceType: 'global', instances: [instance.instanceId] },
    ]);
    expect((await instances(app, projectId)).map((item) => item.instanceId)).toEqual([
      instance.instanceId,
    ]);
    expect((await resources(app, projectId, 'prop')).items[0].instanceCount).toBe(1);
  });

  it('实例文件读取固定版本图片；全局更新后项目不受影响，可主动更新版本', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    const oldImage = png(240, 120);
    const fixedVersion = await uploadPropImage(app, propId, oldImage);
    const instance = await addResource(app, projectId, {
      source: 'global',
      kind: 'prop',
      assetId: propId,
    });

    const fileUrl = `/api/projects/${projectId}/instances/${instance.instanceId}/file`;
    const first = await app.inject({ method: 'GET', url: fileUrl });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toContain('image/png');
    expect(first.rawPayload.equals(oldImage)).toBe(true);

    // 全局素材更新：新版本 + 新图片，旧项目必须继续读到 v<fixedVersion> 快照。
    const newImage = png(320, 180);
    const latest = await uploadPropImage(app, propId, newImage, 'sofa2.png');
    expect(latest).toBeGreaterThan(fixedVersion);
    const data = await resources(app, projectId, 'prop');
    expect(data.items[0].latestVersion).toBe(latest);
    expect(data.items[0].fixedVersion).toBe(fixedVersion);
    expect(data.items[0].outdated).toBe(true);
    expect((await instances(app, projectId))[0].assetVersion).toBe(fixedVersion);

    const stillOld = await app.inject({ method: 'GET', url: fileUrl });
    expect(stillOld.rawPayload.equals(oldImage)).toBe(true);
    expect(stillOld.rawPayload.equals(newImage)).toBe(false);

    // 版本预览路由也按版本号读真实快照。
    const oldPreview = await app.inject({
      method: 'GET',
      url: `/api/library/assets/${propId}/preview?source=global&version=${fixedVersion}`,
    });
    expect(oldPreview.rawPayload.equals(oldImage)).toBe(true);

    // 主动更新版本：实例与引用关系一起推进。
    const updated = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}/version`,
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json().data as Instance).assetVersion).toBe(latest);
    expect(referencesFile(dataDir, projectId).assets[0].version).toBe(latest);
    expect((await resources(app, projectId, 'prop')).items[0].outdated).toBe(false);
    const nowNew = await app.inject({ method: 'GET', url: fileUrl });
    expect(nowNew.rawPayload.equals(newImage)).toBe(true);
  });

  it('有引用的全局素材禁止删除；移除实例后原始素材仍在且可删除', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    await uploadPropImage(app, propId, png(240, 120));
    const instance = await addResource(app, projectId, {
      source: 'global',
      kind: 'prop',
      assetId: propId,
    });

    const blocked = await app.inject({
      method: 'DELETE',
      url: `/api/library/global/${propId}`,
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('已阻止删除');

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(instancesFile(dataDir, projectId).instances).toHaveLength(0);
    expect(referencesFile(dataDir, projectId).assets).toEqual([]);
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', propId, 'prop.json'))).toBe(true);

    const deleted = await app.inject({ method: 'DELETE', url: `/api/library/global/${propId}` });
    expect(deleted.statusCode).toBe(200);
  });

  it('编辑实例只改实例字段，不触碰素材版本与原始文件', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    const version = await uploadPropImage(app, propId, png(240, 120));
    const instance = await addResource(app, projectId, {
      source: 'global',
      kind: 'prop',
      assetId: propId,
    });

    const response = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}`,
      payload: { name: '客厅的沙发', x: 700, y: 1200, width: 400, rotation: 15, posture: 'sitting', zIndex: 3, visible: false, scale: 1.5 },
    });
    expect(response.statusCode).toBe(200);
    const updated = response.json().data as Instance;
    expect(updated).toMatchObject({
      name: '客厅的沙发',
      x: 700,
      y: 1200,
      width: 400,
      rotation: 15,
      posture: 'sitting',
      zIndex: 3,
      visible: false,
      scale: 1.5,
      assetVersion: version,
    });
    const onDisk = instancesFile(dataDir, projectId).instances[0];
    expect(onDisk.name).toBe('客厅的沙发');
    expect(onDisk.assetVersion).toBe(version);
    expect(referencesFile(dataDir, projectId).assets[0].version).toBe(version);
  });

  it('新建项目素材与从项目素材库添加：素材落在项目库，实例固定其版本', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);

    const created = await addResource(app, projectId, {
      source: 'new',
      kind: 'prop',
      name: '本地台灯',
      category: '室内',
    });
    expect(created.sourceType).toBe('project');
    expect(created.assetVersion).toBe(0);

    const projectLibrary = JSON.parse(
      readFileSync(path.join(dataDir, 'projects', projectId, 'assets', 'library.json'), 'utf8'),
    ) as { assets: AssetRecord[] };
    expect(projectLibrary.assets.map((item) => item.name)).toEqual(['本地台灯']);

    const second = await addResource(app, projectId, {
      source: 'project',
      kind: 'prop',
      assetId: created.assetId,
    });
    expect(second.instanceId).not.toBe(created.instanceId);
    expect(second.zIndex).toBe(1);
    expect((await instances(app, projectId))).toHaveLength(2);
    expect(referencesFile(dataDir, projectId).assets[0].instances).toHaveLength(2);

    const data = await resources(app, projectId, 'prop');
    expect(data.items[0].sourceType).toBe('project');
    expect(data.items[0].fixedVersion).toBe(0);
    expect(data.items[0].instanceCount).toBe(2);
  });

  it('场景实例独立保存背景适配、道具摆放与人物锚点（PRD 11.4）', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    await uploadPropImage(app, propId, png(240, 120));
    const sceneId = await createScene(app);
    await uploadSceneBackground(app, sceneId);
    await addSceneProp(app, sceneId, propId);

    const instance = await addResource(app, projectId, {
      source: 'global',
      kind: 'scene',
      assetId: sceneId,
    });
    expect(instance.kind).toBe('scene');
    expect(instance.sceneLayout).toBeDefined();
    expect(instance.sceneLayout?.backgroundFit).toBe('cover');
    expect(instance.sceneLayout?.props).toHaveLength(1);
    expect(instance.sceneLayout?.props[0].assetId).toBe(propId);
    expect(instance.sceneLayout?.timeline).toEqual([]);
  });

  it('非法请求被拒绝且不产生半成品数据', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);

    const badProject = await app.inject({
      method: 'GET',
      url: '/api/projects/not-a-uuid/resources?kind=prop',
    });
    expect(badProject.statusCode).toBe(400);

    const badKind = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/resources?kind=unknown`,
    });
    expect(badKind.statusCode).toBe(400);

    const newWithoutName = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'new', kind: 'prop' },
    });
    expect(newWithoutName.statusCode).toBe(400);

    const wrongKind = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'scene', assetId: propId },
    });
    expect(wrongKind.statusCode).toBe(400);

    const missingAsset = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'prop', assetId: 'prop-not-exist' },
    });
    expect(missingAsset.statusCode).toBe(404);

    expect(existsSync(path.join(dataDir, 'projects', projectId, 'instances.json'))).toBe(false);
    expect(referencesFile(dataDir, projectId).assets).toEqual([]);
  });

  it('V1.0 舞台、素材索引与素材库状态不受阶段六影响', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    await addResource(app, projectId, { source: 'global', kind: 'prop', assetId: propId });

    for (const [url, expected] of [
      [`/api/projects/${projectId}/stage`, 200],
      ['/api/assets', 200],
      ['/api/assets/scenes', 200],
      ['/api/library/status', 200],
      [`/api/library/references/${projectId}`, 200],
    ] as const) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(expected);
    }
    const stage = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` });
    expect((stage.json().data as { projectId: string }).projectId).toBe(projectId);
  });
});
