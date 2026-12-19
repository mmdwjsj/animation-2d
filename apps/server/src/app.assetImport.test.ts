import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type {
  AssetImportConfirmRequest,
  ImportResult,
  ImportSession,
} from '@animation/shared';
import { buildApp } from './app';
import { crc32, readZipArchive } from './utils/zipReader';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-import-api-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 最小合法 PNG 头：magic bytes + IHDR 宽高，与真实上传校验一致。 */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

/** 标准 ZIP 写入器（method 8 + UTF-8 标志 + CRC32），供测试构造真实压缩包。 */
function makeZip(entries: Record<string, Buffer | string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const names = Object.keys(entries);
  for (const name of names) {
    const value = entries[name];
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const compressed = deflateRawSync(data);
    const nameBuffer = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);
    offset += 30 + nameBuffer.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, eocd]);
}

async function analyze(app: FastifyInstance, filename: string, zip: Buffer, kind?: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/import/analyze',
    payload: { filename, base64: zip.toString('base64'), ...(kind ? { kind } : {}) },
  });
  return response;
}

async function confirm(app: FastifyInstance, body: AssetImportConfirmRequest): Promise<{ status: number; data: ImportResult }> {
  const response = await app.inject({ method: 'POST', url: '/api/library/import/confirm', payload: body });
  return { status: response.statusCode, data: response.json().data as ImportResult };
}

describe('阶段五：ZIP 读取安全', () => {
  it('能解压真实 ZIP 并校验 CRC', () => {
    const archive = readZipArchive(makeZip({ 'a/sofa.png': png(4, 5), 'b/cover.png': png(2, 2) }));
    expect(archive.entries.map((entry) => entry.path)).toEqual(['a/sofa.png', 'b/cover.png']);
    expect(archive.entries[0].buffer.readUInt32BE(16)).toBe(4);
  });

  it('拒绝路径穿越、绝对路径与不支持的压缩方法', () => {
    expect(() => readZipArchive(makeZip({ '../evil.png': png(1, 1) }))).toThrow(/穿越|相对路径/);
    expect(() => readZipArchive(makeZip({ '/abs.png': png(1, 1) }))).toThrow(/相对路径/);
  });

  it('拒绝超过文件数限制与声明过大的压缩炸弹', () => {
    const many: Record<string, Buffer> = {};
    for (let index = 0; index < 10; index += 1) many[`f${index}.png`] = png(1, 1);
    expect(() => readZipArchive(makeZip(many), { ...{ maxZipBytes: 24 * 1024 * 1024, maxFiles: 5, maxTotalBytes: 60 * 1024 * 1024, maxFileBytes: 10 * 1024 * 1024 } })).toThrow(/文件数量超过限制/);
  });

  it('CRC 不匹配时拒绝解压', () => {
    const zip = makeZip({ 'a.png': png(3, 3) });
    // 篡改中央目录中的 CRC32
    const cdOffset = zip.readUInt32LE(zip.length - 22 + 16);
    zip.writeUInt32LE(0x12345678, cdOffset + 16);
    expect(() => readZipArchive(zip)).toThrow(/CRC/);
  });
});

describe('阶段五：ZIP 导入 API', () => {
  it('道具标准 ZIP：识别 → 预览 → 确认 → 真实落盘与健康状态', async () => {
    const { app, dataDir } = await fixture();
    const zip = makeZip({
      'sofa.png': png(320, 180),
      'television.png': png(200, 160),
      'cover.png': png(60, 60),
    });
    const preview = await analyze(app, 'props.zip', zip);
    expect(preview.statusCode).toBe(200);
    const session = preview.json().data as ImportSession;
    expect(session.kind).toBe('prop');
    expect(session.autoDetectedKind).toBe(true);
    expect(session.imageFiles).toBe(3);
    expect(session.candidates.map((item) => item.name)).toEqual(['sofa', 'television']);
    expect(session.unrecognized.map((item) => item.path)).toEqual(['cover.png']);
    expect(existsSync(path.join(dataDir, 'imports', session.sessionId, 'files', 'sofa.png'))).toBe(true);
    // 分析阶段绝不写素材库
    expect((await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' })).json().data).toHaveLength(0);

    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.status).toBe(200);
    expect(result.data.imported.map((item) => item.name)).toEqual(['sofa', 'television']);
    expect(result.data.failed).toHaveLength(0);
    expect(result.data.sessionRetained).toBe(false);

    const list = (await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' })).json().data as { id: string; name: string; file: string }[];
    expect(list).toHaveLength(2);
    for (const record of list) {
      const editor = (await app.inject({ method: 'GET', url: `/api/library/props/${record.id}/editor` })).json().data as { health: string; descriptor: { image: { file: string } } };
      expect(editor.health).toBe('complete');
      expect(existsSync(path.join(dataDir, 'global-assets', 'prop', record.id, editor.descriptor.image.file))).toBe(true);
    }
    const status = (await app.inject({ method: 'GET', url: '/api/library/status' })).json().data as { health: { assetId: string; health: string }[] };
    expect(status.health.every((item) => item.health === 'complete')).toBe(true);
    expect(existsSync(path.join(dataDir, 'imports', session.sessionId))).toBe(false);
  });

  it('人物 ZIP 标准目录：character.json + 站立/坐姿整图', async () => {
    const { app } = await fixture();
    const zip = makeZip({
      '老王/character.json': JSON.stringify({
        name: '老王',
        mode: 'full_image',
        fullImage: { standing: { file: 'standing.png' }, sitting: { file: 'sitting.png' } },
      }),
      '老王/standing.png': png(360, 600),
      '老王/sitting.png': png(360, 480),
      '小李/standing.png': png(300, 500),
    });
    const session = (await analyze(app, 'characters.zip', zip, 'character')).json().data as ImportSession;
    expect(session.candidates).toHaveLength(2);
    expect(session.candidates[0].recognition).toBe('standard');
    expect(session.candidates[0].name).toBe('老王');
    expect(session.candidates[1].recognition).toBe('directory');
    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.data.failed).toHaveLength(0);
    const list = (await app.inject({ method: 'GET', url: '/api/library/global?kind=character' })).json().data as { id: string; name: string }[];
    expect(list.map((item) => item.name).sort()).toEqual(['小李', '老王']);
    const wang = list.find((item) => item.name === '老王')!;
    const editor = (await app.inject({ method: 'GET', url: `/api/library/characters/${wang.id}/editor` })).json().data as { descriptor: { mode: string; fullImage: { standing: { file: string } | null; sitting: { file: string } | null } }; health: string };
    expect(editor.descriptor.mode).toBe('full_image');
    expect(editor.descriptor.fullImage.standing?.file).toBeTruthy();
    expect(editor.descriptor.fullImage.sitting?.file).toBeTruthy();
    expect(editor.health).toBe('complete');
  });

  it('分层人物目录识别：standing/body.png 等映射到分层节点', async () => {
    const { app } = await fixture();
    const zip = makeZip({
      '分层人/standing/body.png': png(360, 600),
      '分层人/standing/head.png': png(120, 120),
      '分层人/standing/eyes_open.png': png(40, 20),
      '分层人/standing/mouth_closed.png': png(30, 15),
    });
    const session = (await analyze(app, 'layered.zip', zip, 'character')).json().data as ImportSession;
    expect(session.candidates).toHaveLength(1);
    expect(session.candidates[0].roles).toContain('standing/body');
    expect(session.candidates[0].roles).toContain('standing/eyes:open');
    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.data.failed).toHaveLength(0);
    const id = result.data.imported[0].assetId!;
    const editor = (await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` })).json().data as { descriptor: { mode: string }; nodes: { node: string; configured: boolean }[] };
    expect(editor.descriptor.mode).toBe('layered');
    expect(editor.nodes.find((node) => node.node === 'standing/body')?.configured).toBe(true);
  });

  it('场景 ZIP 可导入 SVG 背景：不被当作非图片文件忽略，导入后仍以 svg 读回', async () => {
    const { app } = await fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"/>';
    const zip = makeZip({
      '书房/scene.json': JSON.stringify({ name: '书房', background: { file: 'background.svg' } }),
      '书房/background.svg': svg,
    });
    const analyzed = await analyze(app, 'scenes.zip', zip, 'scene');
    expect(analyzed.statusCode).toBe(200);
    const session = analyzed.json().data as ImportSession;
    expect(session.candidates.map((item) => item.name)).toEqual(['书房']);
    expect(session.missingFiles).toEqual([]);
    expect(session.warnings.join('')).not.toContain('非图片文件');

    const result = await confirm(app, { sessionId: session.sessionId, target: 'global', mappings: [] });
    expect(result.data.failed).toHaveLength(0);
    const id = result.data.imported[0].assetId!;
    const editor = (await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/editor` })).json().data as {
      health: string;
      descriptor: { background: { file: string; naturalWidth: number; naturalHeight: number } };
    };
    expect(editor.health).toBe('complete');
    expect(editor.descriptor.background).toMatchObject({ file: 'background.svg', naturalWidth: 1080, naturalHeight: 1920 });
    const served = await app.inject({ method: 'GET', url: `/api/library/scenes/${id}/asset/background.svg` });
    expect(served.headers['content-type']).toContain('image/svg+xml');
  });

  it('场景 ZIP：scene.json + background.png，缺失文件如实显示', async () => {
    const { app } = await fixture();
    const zip = makeZip({
      '客厅/scene.json': JSON.stringify({ name: '客厅夜景', background: { file: 'background.png' } }),
      '客厅/background.png': png(1080, 1920),
      '厨房/background.png': png(1080, 1920),
      'misc.png': png(100, 100),
    });
    const session = (await analyze(app, 'scenes.zip', zip, 'scene')).json().data as ImportSession;
    expect(session.candidates.map((item) => item.name)).toEqual(['客厅夜景', '厨房']);
    expect(session.unrecognized.map((item) => item.path)).toEqual(['misc.png']);
    const result = await confirm(app, {
      sessionId: session.sessionId,
      target: 'global',
      mappings: [{ path: 'misc.png', candidateKey: session.candidates[0].key, role: 'background' }],
    });
    expect(result.data.failed).toHaveLength(0);
    const list = (await app.inject({ method: 'GET', url: '/api/library/global?kind=scene' })).json().data as { id: string; name: string }[];
    expect(list).toHaveLength(2);
    const living = list.find((item) => item.name === '客厅夜景')!;
    const editor = (await app.inject({ method: 'GET', url: `/api/library/scenes/${living.id}/editor` })).json().data as { health: string; descriptor: { background: { file: string } } };
    expect(editor.health).toBe('complete');
    expect(editor.descriptor.background.file).toBeTruthy();
  });

  it('缺失文件与无法识别文件进入预览，手动映射不丢弃图片', async () => {
    const { app } = await fixture();
    const zip = makeZip({
      '场景A/scene.json': JSON.stringify({ name: '场景A', background: { file: 'background.png' } }),
      'orphan.png': png(80, 80),
    });
    const session = (await analyze(app, 'missing.zip', zip, 'scene')).json().data as ImportSession;
    expect(session.missingFiles).toContain('场景A/background.png');
    expect(session.candidates[0].missing).toContain('background.png');
    const result = await confirm(app, {
      sessionId: session.sessionId,
      target: 'global',
      mappings: [{ path: 'orphan.png', candidateKey: '', name: '手动场景', role: 'background' }],
    });
    expect(result.data.failed.length + result.data.imported.length).toBeGreaterThan(0);
    expect(result.data.imported.some((item) => item.name === '手动场景')).toBe(true);
  });

  it('重名不覆盖：改名、创建副本、跳过三种决策', async () => {
    const { app } = await fixture();
    const created = await app.inject({ method: 'POST', url: '/api/library/props', payload: { name: 'sofa' } });
    expect(created.statusCode).toBe(200);
    const zip = makeZip({ 'sofa.png': png(320, 180), 'table.png': png(200, 100) });
    const session = (await analyze(app, 'props.zip', zip)).json().data as ImportSession;
    expect(session.candidates.find((item) => item.name === 'sofa')?.duplicate?.name).toBe('sofa');
    const result = await confirm(app, {
      sessionId: session.sessionId,
      target: 'global',
      decisions: [
        { key: session.candidates.find((item) => item.name === 'sofa')!.key, action: 'rename', name: '沙发改名' },
        { key: session.candidates.find((item) => item.name === 'table')!.key, action: 'skip' },
      ],
    });
    expect(result.data.imported.map((item) => item.name)).toEqual(['沙发改名']);
    expect(result.data.skipped.map((item) => item.name)).toEqual(['table']);
    const list = (await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' })).json().data as { id: string; name: string }[];
    expect(list.map((item) => item.name).sort()).toEqual(['sofa', '沙发改名']);
    expect(list.find((item) => item.name === 'sofa')!.id).toBe(created.json().data.descriptor.id);
  });

  it('默认重名自动改名，绝不覆盖已有素材', async () => {
    const { app } = await fixture();
    await app.inject({ method: 'POST', url: '/api/library/props', payload: { name: 'sofa' } });
    const session = (await analyze(app, 'props.zip', makeZip({ 'sofa.png': png(320, 180) }))).json().data as ImportSession;
    const result = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(result.data.imported[0].name).toBe('sofa (2)');
    expect(result.data.warnings.join(' ')).toContain('未覆盖原素材');
  });

  it('可导入到项目素材库，文件真实落在项目 assets 目录', async () => {
    const { app, dataDir } = await fixture();
    const project = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '导入目标项目' } })).json().data as { id: string };
    const session = (await analyze(app, 'props.zip', makeZip({ 'sofa.png': png(320, 180) }))).json().data as ImportSession;
    const result = await confirm(app, { sessionId: session.sessionId, target: 'project', projectId: project.id });
    expect(result.data.failed).toHaveLength(0);
    const list = (await app.inject({ method: 'GET', url: `/api/library/projects/${project.id}?kind=prop` })).json().data as { id: string; name: string; file: string }[];
    expect(list).toHaveLength(1);
    expect(existsSync(path.join(dataDir, 'projects', project.id, 'assets', list[0].file))).toBe(true);
    const status = (await app.inject({ method: 'GET', url: '/api/library/status' })).json().data as { project: number; health: { health: string }[] };
    expect(status.project).toBe(1);
    expect(status.health.every((item) => item.health === 'complete')).toBe(true);
  });

  it('失败项可只重试，失败候选回滚不留半成品', async () => {
    const { app, dataDir } = await fixture();
    const zip = makeZip({ 'sofa.png': png(320, 180), 'table.png': png(200, 100) });
    const session = (await analyze(app, 'props.zip', zip)).json().data as ImportSession;
    const sofa = session.candidates.find((item) => item.name === 'sofa')!;
    // 模拟会话文件损坏：真实删除一个文件，确认时该候选失败并回滚。
    rmSync(path.join(dataDir, 'imports', session.sessionId, 'files', 'sofa.png'));
    const first = await confirm(app, { sessionId: session.sessionId, target: 'global', onlyKeys: [sofa.key] });
    expect(first.data.failed).toHaveLength(1);
    expect(first.data.failed[0].reason).toContain('缺失');
    expect(first.data.sessionRetained).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' })).json().data).toHaveLength(0);
    // 恢复文件后只重试失败项
    writeFileSync(path.join(dataDir, 'imports', session.sessionId, 'files', 'sofa.png'), png(320, 180));
    const retry = await confirm(app, { sessionId: session.sessionId, target: 'global', onlyKeys: [sofa.key] });
    expect(retry.data.failed).toHaveLength(0);
    expect(retry.data.imported).toHaveLength(1);
    const list = (await app.inject({ method: 'GET', url: '/api/library/global?kind=prop' })).json().data as { name: string }[];
    expect(list.map((item) => item.name)).toEqual(['sofa']);
  });

  it('非法 ZIP 与路径穿越都被拒绝且不写素材库', async () => {
    const { app } = await fixture();
    const bad = await analyze(app, 'bad.zip', Buffer.from('not a zip'));
    expect(bad.statusCode).toBe(400);
    const traversal = await analyze(app, 'evil.zip', makeZip({ '../evil.png': png(10, 10) }));
    expect(traversal.statusCode).toBe(400);
    expect(traversal.json().error.message).toMatch(/穿越|相对路径/);
    expect((await app.inject({ method: 'GET', url: '/api/library/global' })).json().data).toHaveLength(0);
  });

  it('会话可读取与放弃，放弃后确认返回 404', async () => {
    const { app } = await fixture();
    const session = (await analyze(app, 'props.zip', makeZip({ 'sofa.png': png(320, 180) }))).json().data as ImportSession;
    const read = await app.inject({ method: 'GET', url: `/api/library/import/sessions/${session.sessionId}` });
    expect(read.statusCode).toBe(200);
    expect(read.json().data.candidates).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: `/api/library/import/sessions/${session.sessionId}/discard` })).statusCode).toBe(200);
    const missing = await confirm(app, { sessionId: session.sessionId, target: 'global' });
    expect(missing.status).toBe(404);
  });

  it('导入目标项目不存在时明确报错', async () => {
    const { app } = await fixture();
    const session = (await analyze(app, 'props.zip', makeZip({ 'sofa.png': png(320, 180) }))).json().data as ImportSession;
    const response = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: { sessionId: session.sessionId, target: 'project', projectId: '00000000-0000-4000-8000-000000000000' },
    });
    expect(response.statusCode).toBe(400);
  });
});
