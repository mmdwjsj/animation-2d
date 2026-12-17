import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-migration-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

/** 带合法 PNG 签名与 IHDR 的测试图片，服务端会真实解析尺寸。 */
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

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段一：数据模型与旧数据兼容迁移', () => {
  it('新建人物落盘含动态 poses、六大默认类别与默认姿态，兼容视图保留', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.map((pose: { id: string }) => pose.id)).toEqual(['standing', 'sitting']);
    expect(descriptor.poseCategories.map((item: { id: string }) => item.id)).toEqual([
      'standing', 'sitting', 'crouching', 'kneeling', 'lying', 'bending_leaning',
    ]);
    expect(descriptor.defaultPoseId).toBe('standing');
    expect(descriptor.fullImage).toEqual({ standing: null, sitting: null });
    expect(descriptor.layered.standing.layers.length).toBeGreaterThan(0);
    expect(descriptor.mode).toBe('full_image');
  });

  it('上传真实图片后 poses 与兼容视图同步，图片可按白名单读取', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const image = png(320, 480);
    const upload = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: image.toString('base64') },
    });
    expect(upload.statusCode).toBe(200);
    const descriptor = readJson(descriptorPath(dataDir, id));
    const standing = descriptor.poses.find((pose: { id: string }) => pose.id === 'standing');
    expect(standing.assets.fullImage).toBe('standing.png');
    expect(standing.defaultSize).toEqual({ width: 320, height: 480 });
    expect(descriptor.fullImage.standing.file).toBe('standing.png');
    expect(descriptor.poses.find((pose: { id: string }) => pose.id === 'sitting').assets.fullImage).toBe('');
    const file = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/standing.png`,
    });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(image)).toBe(true);
  });

  it('旧版本描述符（无 poses）读取时自动派生并写回，不覆盖已有素材', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: png(300, 500).toString('base64') },
    });
    const absolute = descriptorPath(dataDir, id);
    const legacy = readJson(absolute);
    delete legacy.poses;
    delete legacy.poseCategories;
    delete legacy.defaultPoseId;
    writeFileSync(absolute, JSON.stringify(legacy, null, 2));

    const state = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` });
    expect(state.statusCode).toBe(200);
    expect(state.json().data.descriptor.poses.map((pose: { id: string }) => pose.id)).toEqual([
      'standing', 'sitting',
    ]);
    const migrated = readJson(absolute);
    expect(migrated.poses.find((pose: { id: string }) => pose.id === 'standing').assets.fullImage).toBe('standing.png');
    expect(migrated.poseCategories).toHaveLength(6);
    expect(migrated.defaultPoseId).toBe('standing');
    expect(migrated.fullImage.standing.file).toBe('standing.png');
    expect(existsSync(path.join(path.dirname(absolute), 'standing.png'))).toBe(true);
  });

  it('V1.0 迁移素材的旧分层描述符可派生 poses 且不改动原始 svg 文件', async () => {
    const { app, dataDir } = await fixture();
    // buildApp 不自动迁移（由启动入口触发），此处显式走真实迁移入口。
    const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
    expect(migrated.statusCode).toBe(200);
    expect(migrated.json().data.migratedAssets).toBeGreaterThan(0);
    const state = await app.inject({
      method: 'GET',
      url: '/api/library/characters/char-old-wang/editor',
    });
    expect(state.statusCode).toBe(200);
    const descriptor = state.json().data.descriptor;
    expect(descriptor.poses.map((pose: { id: string }) => pose.id)).toEqual(['standing', 'sitting']);
    const standing = descriptor.poses.find((pose: { id: string }) => pose.id === 'standing');
    expect(standing.assets.layers.body).toBe('standing/body.svg');
    expect(standing.assets.layers['eyes:open']).toBe('faces/eyes_open.svg');
    expect(descriptor.layered.sitting.layers.length).toBe(7);
    const legacyDir = path.join(dataDir, 'global-assets', 'character', 'char-old-wang');
    expect(existsSync(path.join(legacyDir, 'standing', 'body.svg'))).toBe(true);
    expect(existsSync(path.join(legacyDir, 'faces', 'mouth_open_large.svg'))).toBe(true);
    expect(readJson(path.join(legacyDir, 'character.json')).poses).toHaveLength(2);
  });

  it('项目实例写入 poseId，旧 posture 兼容字段同步且任意姿态 ID 可用', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '姿态项目' },
    });
    expect(project.statusCode).toBe(201);
    const projectId = project.json().data.id as string;
    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'character', assetId: id },
    });
    expect(added.statusCode).toBe(200);
    const instanceId = added.json().data.instanceId as string;
    expect(added.json().data.poseId).toBe('standing');
    const file = readJson(path.join(dataDir, 'projects', projectId, 'instances.json'));
    expect(file.instances[0].poseId).toBe('standing');
    expect(file.instances[0].posture).toBe('standing');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instanceId}`,
      payload: { posture: 'sitting' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.poseId).toBe('sitting');
    const custom = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instanceId}`,
      payload: { poseId: 'crouching_observe' },
    });
    expect(custom.statusCode).toBe(200);
    expect(custom.json().data.poseId).toBe('crouching_observe');
    // 兼容字段不被伪造为新姿态，仍保留旧语义。
    expect(custom.json().data.posture).toBe('sitting');
  });

  it('旧 /api/assets 与 V1.0 素材索引不受姿态迁移影响', async () => {
    const { app } = await fixture();
    const legacy = await app.inject({ method: 'GET', url: '/api/assets' });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json().data).toHaveLength(11);
    const characters = await app.inject({ method: 'GET', url: '/api/assets/characters' });
    expect(characters.statusCode).toBe(200);
    expect(characters.json().data[0].descriptor.postures.standing.layers.length).toBeGreaterThan(0);
    expect(characters.json().data[0].descriptor.postures.sitting.layers.length).toBeGreaterThan(0);
  });
});
