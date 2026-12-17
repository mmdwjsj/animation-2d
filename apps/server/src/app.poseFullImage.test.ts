import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { availablePoses, poseConfigOf } from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-full-image-'));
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

/** 最小合法 VP8X WebP：用于验证替换时扩展名与尺寸真实变化。 */
function webp(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(30);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(22, 4);
  buffer.write('WEBP', 8, 'ascii');
  buffer.write('VP8X', 12, 'ascii');
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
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

async function createCharacter(app: FastifyInstance, mode = 'full_image', name = '多姿态人物'): Promise<string> {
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

async function upload(app: FastifyInstance, id: string, poseId: string, buffer: Buffer, filename = 'full.png') {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
    payload: { filename, base64: buffer.toString('base64') },
  });
}

async function addPose(app: FastifyInstance, id: string, poseId: string, categoryId = 'crouching') {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses`,
    payload: { id: poseId, name: `姿态${poseId}`, categoryId },
  });
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段三：完整图片模式的多姿态素材编辑', () => {
  it('节点与缺失状态按姿态动态生成，可为自定义姿态单独上传并查看尺寸', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const initial = await editor(app, id);
    expect(initial.nodes.map((node: any) => node.node)).toEqual(['standing', 'sitting']);
    expect(initial.nodes[0]).toMatchObject({
      label: '站着 · 完整人物图片', configured: false, exists: false, poseId: 'standing', enabled: true,
    });
    expect((await manager(app, id)).missing.map((item: any) => item.poseId)).toEqual(['standing', 'sitting']);

    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await editor(app, id)).nodes.map((node: any) => node.node))
      .toEqual(['standing', 'sitting', 'crouch_observe']);
    expect((await manager(app, id)).missing.map((item: any) => item.poseId))
      .toEqual(['standing', 'sitting', 'crouch_observe']);

    const image = png(240, 400);
    const uploaded = await upload(app, id, 'crouch_observe', image);
    expect(uploaded.statusCode).toBe(200);
    expect(uploaded.json().data.editor.nodes.find((node: any) => node.node === 'crouch_observe'))
      .toMatchObject({ configured: true, exists: true, width: 240, height: 400 });
    expect(uploaded.json().data.manager.missing.map((item: any) => item.poseId))
      .toEqual(['standing', 'sitting']);

    const descriptor = readJson(descriptorPath(dataDir, id));
    const pose = descriptor.poses.find((item: any) => item.id === 'crouch_observe');
    expect(pose.assets.fullImage).toBe('poses/crouch_observe/full.png');
    expect(pose.assets.fullImageSize).toEqual({ width: 240, height: 400 });
    expect(pose.defaultSize).toEqual({ width: 240, height: 400 });
    // 其他姿态不得自动拿别的图片冒充。
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('');
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.fullImage).toBe('');
    expect(descriptor.fullImage.standing).toBeNull();

    const file = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/poses/crouch_observe/full.png`,
    });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(image)).toBe(true);
    // 刷新后（重新读取编辑器状态）仍然存在。
    expect((await editor(app, id)).nodes.find((node: any) => node.node === 'crouch_observe').exists).toBe(true);
  });

  it('替换与删除只作用于目标姿态，旧文件清理并保留历史版本快照', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const first = png(320, 480);
    expect((await upload(app, id, 'standing', first)).statusCode).toBe(200);
    expect((await upload(app, id, 'sitting', png(200, 300))).statusCode).toBe(200);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.fullImage.standing.file).toBe('poses/standing/full.png');
    expect(descriptor.fullImage.sitting.file).toBe('poses/sitting/full.png');
    const versionBefore = descriptor.version;

    const replacement = webp(180, 260);
    const replaced = await upload(app, id, 'standing', replacement, 'full.webp');
    expect(replaced.statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage)
      .toBe('poses/standing/full.webp');
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImageSize)
      .toEqual({ width: 180, height: 260 });
    expect(descriptor.fullImage.standing).toEqual({ file: 'poses/standing/full.webp', width: 180, height: 260 });
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.fullImage)
      .toBe('poses/sitting/full.png');
    expect(descriptor.version).toBeGreaterThan(versionBefore);
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'full.png'))).toBe(false);
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'full.webp'))).toBe(true);
    // 旧版本快照目录里保留替换前的图片。
    expect(existsSync(path.join(
      dataDir, 'global-assets', 'versions', id, `v${versionBefore}`, 'poses', 'standing', 'full.png',
    ))).toBe(true);

    const oldPath = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/poses/standing/full.png`,
    });
    expect(oldPath.statusCode).toBe(404);
    const newPath = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/poses/standing/full.webp`,
    });
    expect(newPath.statusCode).toBe(200);
    expect(newPath.rawPayload.equals(replacement)).toBe(true);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/standing/full-image`,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.manager.missing.map((item: any) => item.poseId)).toEqual(['standing']);
    // 未配置图片的姿态不应继续显示「图片尺寸」，避免把姿态默认尺寸误当作真实图片。
    expect(removed.json().data.editor.nodes.find((node: any) => node.node === 'standing').width)
      .toBeUndefined();
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('');
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImageSize).toBeUndefined();
    expect(descriptor.fullImage.standing).toBeNull();
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'full.webp'))).toBe(false);
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'sitting', 'full.png'))).toBe(true);
    const secondDelete = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/standing/full-image`,
    });
    expect(secondDelete.statusCode).toBe(400);
    expect(secondDelete.json().error.message).toContain('尚未配置');
  });

  it('复制姿态图片是显式真实复制，复制后两者独立编辑，覆盖需确认', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const source = png(320, 480);
    expect((await upload(app, id, 'standing', source)).statusCode).toBe(200);
    const copy = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/full-image/copy`,
      payload: { fromPoseId: 'standing' },
    });
    expect(copy.statusCode).toBe(200);
    expect(readFileSync(path.join(characterDir(dataDir, id), 'poses', 'sitting', 'full.png')).equals(source)).toBe(true);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'sitting').assets.fullImage).toBe('poses/sitting/full.png');
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('poses/standing/full.png');

    // 目标独立替换，源姿态不受影响。
    expect((await upload(app, id, 'sitting', webp(120, 200), 'full.webp')).statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('poses/standing/full.png');
    expect(existsSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'full.png'))).toBe(true);

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/full-image/copy`,
      payload: { fromPoseId: 'standing' },
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('已配置图片');
    const overwritten = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/full-image/copy`,
      payload: { fromPoseId: 'standing', overwrite: true },
    });
    expect(overwritten.statusCode).toBe(200);
    expect(readJson(descriptorPath(dataDir, id)).poses.find((item: any) => item.id === 'sitting').assets.fullImage)
      .toBe('poses/sitting/full.png');

    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/full-image/copy`,
      payload: { fromPoseId: 'standing' },
    })).statusCode).toBe(400);
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/full-image/copy`,
      payload: { fromPoseId: 'ghost' },
    })).statusCode).toBe(400);
    await addPose(app, id, 'kneel_one', 'kneeling');
    await addPose(app, id, 'blank_pose', 'lying');
    expect((await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/kneel_one/full-image/copy`,
      payload: { fromPoseId: 'sitting' },
    })).statusCode).toBe(200);
    // 来源姿态未配置图片时明确报错，不静默回退到别的图片。
    const missingSource = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/kneel_one/full-image/copy`,
      payload: { fromPoseId: 'blank_pose', overwrite: true },
    });
    expect(missingSource.statusCode).toBe(400);
    expect(missingSource.json().error.message).toContain('尚未配置完整图片');
  });

  it('分层模式拒绝整图通道；旧 /files 通道仍与 poses 双向同步', async () => {
    const { app, dataDir } = await fixture();
    const layeredId = await createCharacter(app, 'layered', '分层人物');
    const rejected = await upload(app, layeredId, 'standing', png(320, 480));
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.message).toContain('完整图片模式');

    const id = await createCharacter(app);
    const legacyUpload = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/files`,
      payload: { node: 'standing', filename: 'standing.png', base64: png(300, 500).toString('base64') },
    });
    expect(legacyUpload.statusCode).toBe(200);
    let descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('standing.png');
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImageSize)
      .toEqual({ width: 300, height: 500 });
    expect(descriptor.fullImage.standing.file).toBe('standing.png');
    const legacyDelete = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/files?node=standing`,
    });
    expect(legacyDelete.statusCode).toBe(200);
    descriptor = readJson(descriptorPath(dataDir, id));
    expect(descriptor.poses.find((item: any) => item.id === 'standing').assets.fullImage).toBe('');
    expect(descriptor.fullImage.standing).toBeNull();
  });

  it('停用姿态不破坏整体健康判定，白名单与旧链路无回归', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await addPose(app, id, 'lie_flat', 'lying')).statusCode).toBe(200);
    expect((await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/lie_flat`,
      payload: { enabled: false },
    })).statusCode).toBe(200);
    expect((await upload(app, id, 'standing', png(320, 480))).statusCode).toBe(200);
    expect((await upload(app, id, 'sitting', png(320, 480))).statusCode).toBe(200);

    const state = await editor(app, id);
    expect(state.health).toBe('complete');
    expect(state.nodes).toHaveLength(3);
    expect(state.nodes.find((node: any) => node.node === 'lie_flat'))
      .toMatchObject({ configured: false, enabled: false });
    const config = poseConfigOf(readJson(descriptorPath(dataDir, id)) as Parameters<typeof poseConfigOf>[0]);
    expect(availablePoses(config, 'full_image').map((pose) => pose.id)).toEqual(['standing', 'sitting']);
    expect((await manager(app, id)).missing.map((item: any) => item.poseId)).toEqual(['lie_flat']);

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/asset/poses/ghost/full.png`,
    });
    expect(forbidden.statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/assets' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/library/status' })).json().data.health
      .some((item: any) => item.assetId === id)).toBe(true);
  });

  it('复制来源文件损坏时明确报错，不产生半成品姿态素材', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await upload(app, id, 'standing', png(320, 480))).statusCode).toBe(200);
    writeFileSync(path.join(characterDir(dataDir, id), 'poses', 'standing', 'full.png'), 'broken');
    const copy = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/sitting/full-image/copy`,
      payload: { fromPoseId: 'standing' },
    });
    expect(copy.statusCode).toBe(400);
    expect(copy.json().error.message).toContain('不支持的图片格式');
    expect(readJson(descriptorPath(dataDir, id)).poses.find((item: any) => item.id === 'sitting').assets.fullImage).toBe('');
  });
});
