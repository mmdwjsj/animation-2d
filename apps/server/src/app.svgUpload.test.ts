import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-svg-upload-'));
  roots.push(root);
  const app = await buildApp({ dataDir: path.join(root, 'data') });
  apps.push(app);
  return { app, dataDir: path.join(root, 'data') };
}

function svg(width = 1080, height = 1920): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="10" height="10"/></svg>`,
    'utf8',
  );
}

function upload(app: FastifyInstance, url: string, filename: string, buffer: Buffer, extra: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url,
    payload: { filename, base64: buffer.toString('base64'), ...extra },
  });
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('SVG 原生上传全链路', () => {
  it('场景背景可传 SVG：落盘、尺寸写入描述符并能按 image/svg+xml 读回', async () => {
    const { app, dataDir } = await fixture();
    const created = await app.inject({ method: 'POST', url: '/api/library/scenes', payload: { name: 'SVG 场景' } });
    expect(created.statusCode).toBe(200);
    const id = (created.json().data as { descriptor: { id: string } }).descriptor.id;

    const uploaded = await upload(app, `/api/library/scenes/${id}/files`, '客厅.svg', svg(), { target: 'background' });
    expect(uploaded.statusCode).toBe(200);
    const state = uploaded.json().data as { descriptor: { background: { file: string; naturalWidth: number; naturalHeight: number } } };
    expect(state.descriptor.background).toMatchObject({ file: 'background.svg', naturalWidth: 1080, naturalHeight: 1920 });
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, 'background.svg'))).toBe(true);

    const served = await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/asset/background.svg` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/svg+xml');
    expect(served.body).toContain('<svg');
  });

  it('道具主图可传 SVG，且替换时不丢失扩展名', async () => {
    const { app } = await fixture();
    const created = await app.inject({ method: 'POST', url: '/api/library/props', payload: { name: 'SVG 道具' } });
    const id = (created.json().data as { descriptor: { id: string } }).descriptor.id;

    const uploaded = await upload(app, `/api/library/props/${id}/files`, '沙发.svg', svg(320, 180), { target: 'image' });
    expect(uploaded.statusCode).toBe(200);
    const state = uploaded.json().data as { descriptor: { image: { file: string; naturalWidth: number; naturalHeight: number } } };
    expect(state.descriptor.image).toMatchObject({ file: 'image.svg', naturalWidth: 320, naturalHeight: 180 });

    const served = await app.inject({ method: 'GET', url: `/api/library/props/${id}/asset/image.svg` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/svg+xml');
  });

  it('人物姿态完整图片可传 SVG：写入 poses/<id>/full.svg 并进入姿态目录', async () => {
    const { app, dataDir } = await fixture();
    const created = await app.inject({
      method: 'POST', url: '/api/library/characters', payload: { name: 'SVG 人物', mode: 'full_image' },
    });
    const id = (created.json().data as { descriptor: { id: string } }).descriptor.id;

    const uploaded = await upload(app, `/api/library/characters/${id}/poses/standing/full-image`, 'full.svg', svg(360, 600));
    expect(uploaded.statusCode).toBe(200);
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', id, 'poses', 'standing', 'full.svg'))).toBe(true);

    const manager = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/poses` });
    const config = manager.json().data as { config: { poses: { id: string; assets: { fullImage?: string; fullImageSize?: { width: number; height: number } } }[] } };
    expect(config.config.poses.find((pose) => pose.id === 'standing')?.assets)
      .toMatchObject({ fullImage: 'poses/standing/full.svg', fullImageSize: { width: 360, height: 600 } });

    const served = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/asset/poses/standing/full.svg` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/svg+xml');
  });

  it('缺宽高的 SVG 会被明确拒绝，不写入任何文件', async () => {
    const { app, dataDir } = await fixture();
    const created = await app.inject({ method: 'POST', url: '/api/library/scenes', payload: { name: '坏 SVG 场景' } });
    const id = (created.json().data as { descriptor: { id: string } }).descriptor.id;

    const failed = await upload(app, `/api/library/scenes/${id}/files`, 'bad.svg', Buffer.from('<svg/>'), { target: 'background' });
    expect(failed.statusCode).toBe(400);
    expect(failed.json().error.message).toContain('宽高');
    expect(existsSync(path.join(dataDir, 'global-assets', 'scene', id, 'background.svg'))).toBe(false);
  });
});
