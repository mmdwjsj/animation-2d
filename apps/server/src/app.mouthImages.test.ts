import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RENDER_CONFIG,
  libraryCharacterFrame,
  libraryMouthFileOf,
  MOUTH_VALUES,
  POSE_MOUTH_VARIANTS,
  resampleFrames,
  stageDataSchema,
  type LibraryCharacterRender,
} from '@animation/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { AssetService } from './services/assetService';
import { AssetLibraryService } from './services/assetLibraryService';
import { CharacterEditorService } from './services/characterEditorService';
import { LibraryCharacterCatalog } from './services/libraryCharacterCatalog';
import { buildCompositionProps } from './render/buildCompositionProps';
import { buildSceneSpans, totalProjectFrames } from './render/sceneSpans';
import { createZipArchive } from './utils/zipWriter';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-mouth-images-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({
    dataDir,
    renderEntryPoint: path.join(root, 'missing.tsx'),
    renderBrowserExecutable: null,
  });
  apps.push(app);
  return { app, dataDir };
}

/** 最小合法 PNG：服务端会从 IHDR 真实解析宽高。 */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

const VARIANT_FILES: Record<string, string> = {
  closed: 'poses/standing/mouth_closed.png',
  open_small: 'poses/standing/mouth_open_small.png',
  open_large: 'poses/standing/mouth_open_large.png',
};

/** character.json 声明嘴型变体的完整图片人物包，尺寸全部 360×600。 */
function mouthZip(variantSize: { width: number; height: number } = { width: 360, height: 600 }): Buffer {
  return createZipArchive([
    {
      path: 'character.json',
      buffer: Buffer.from(JSON.stringify({
        name: '嘴型验收',
        mode: 'full_image',
        defaultPoseId: 'standing',
        poses: [{
          id: 'standing',
          name: '站着',
          categoryId: 'standing',
          anchor: { x: 180, y: 600 },
          assets: { fullImage: 'poses/standing/full.png', mouthImages: VARIANT_FILES },
        }],
      }), 'utf8'),
    },
    { path: 'poses/standing/full.png', buffer: png(360, 600) },
    ...Object.values(VARIANT_FILES).map((file) => ({
      path: file,
      buffer: png(variantSize.width, variantSize.height),
    })),
  ]);
}

async function importGlobal(app: FastifyInstance, buffer: Buffer): Promise<string> {
  const analyzed = await app.inject({
    method: 'POST',
    url: '/api/library/import/analyze',
    payload: { filename: 'mouth-pack.zip', base64: buffer.toString('base64'), kind: 'character' },
  });
  expect(analyzed.statusCode).toBe(200);
  const session = analyzed.json().data;
  expect(session.candidates[0].issues).toEqual([]);
  const confirmed = await app.inject({
    method: 'POST',
    url: '/api/library/import/confirm',
    payload: { sessionId: session.sessionId, target: 'global' },
  });
  expect(confirmed.statusCode).toBe(200);
  expect(confirmed.json().data.imported).toHaveLength(1);
  return confirmed.json().data.imported[0].assetId as string;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('方案 A：完整图片人物嘴型变体（对齐约束）', () => {
  it('嘴型变体与 MOUTH_VALUES 同源，选图只换 file、不碰几何', () => {
    expect(POSE_MOUTH_VARIANTS).toEqual(MOUTH_VALUES);
    const pose = {
      poseId: 'standing',
      file: 'poses/standing/full.png',
      width: 360,
      height: 600,
      anchorX: 0.5,
      anchorY: 1,
      mouthImages: VARIANT_FILES,
    };
    expect(libraryMouthFileOf(pose, 'closed')).toBe(VARIANT_FILES.closed);
    expect(libraryMouthFileOf(pose, 'open_small')).toBe(VARIANT_FILES.open_small);
    expect(libraryMouthFileOf(pose, 'open_large')).toBe(VARIANT_FILES.open_large);
    expect(libraryMouthFileOf(pose, null)).toBe(pose.file);
    expect(libraryMouthFileOf(pose, 'unknown')).toBe(pose.file);
    expect(libraryMouthFileOf({ ...pose, mouthImages: undefined }, 'open_large')).toBe(pose.file);
    // 三种嘴型的绘制几何必须逐字段完全一致。
    const instance = { x: 540, y: 1600, width: 300 };
    const frames = MOUTH_VALUES.map(() => libraryCharacterFrame(instance, pose));
    expect(new Set(frames.map((frame) => JSON.stringify(frame))).size).toBe(1);
  });

  it('ZIP 导入 → 目录 → 导出编译：逐帧换嘴型图，人物几何恒定', async () => {
    const { app, dataDir } = await fixture();
    const assetId = await importGlobal(app, mouthZip());

    const catalogResponse = await app.inject({ method: 'GET', url: '/api/library/render-characters' });
    expect(catalogResponse.statusCode).toBe(200);
    const list = catalogResponse.json().data as LibraryCharacterRender[];
    expect(list).toHaveLength(1);
    expect(list[0].poses[0].mouthImages).toEqual(VARIANT_FILES);
    // 目录只收录真实存在的图片：伪造一个不存在的变体不应出现。
    expect(list[0].poses[0].mouthImages).not.toHaveProperty('missing_variant');

    const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '嘴型导出验收' } });
    const projectId = created.json().data.id as string;
    const script = [
      '# 场景：客厅',
      '# 角色：嘴型验收',
      '嘴型验收：你好呀今天天气真不错，我们出去走走吧，顺便买点东西回来。',
    ].join('\n');
    const parsed = await app.inject({
      method: 'POST', url: '/api/scripts/parse', payload: { text: script, projectId },
    });
    expect(parsed.json().data.draft.errors).toEqual([]);
    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft: parsed.json().data.draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);
    const projectDir = path.join(dataDir, 'projects', projectId);
    const stage = stageDataSchema.parse(
      JSON.parse(readFileSync(path.join(projectDir, 'animation', 'animation.json'), 'utf8')) as unknown,
    );
    expect(stage.scenes[0].characters[0].assetId).toBe(assetId);

    const validated = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/render/validate` });
    expect(validated.statusCode).toBe(200);
    expect(validated.json().data.checks.find((item: { id: string }) => item.id === 'assets').ok).toBe(true);

    const library = new AssetLibraryService(dataDir);
    const catalog = new LibraryCharacterCatalog(library, new CharacterEditorService(library));
    const spans = buildSceneSpans(stage.scenes);
    const totalFrames = resampleFrames(totalProjectFrames(spans), DEFAULT_RENDER_CONFIG.fps);
    const { props } = buildCompositionProps({
      projectDir,
      assets: new AssetService(),
      libraryCharacters: catalog,
      scenes: stage.scenes,
      spans,
      config: DEFAULT_RENDER_CONFIG,
      totalFrames,
    });

    // 主图与 3 张嘴型变体全部内联为 PNG data URI。
    for (const file of ['poses/standing/full.png', ...Object.values(VARIANT_FILES)]) {
      expect(props.assets[`${assetId}:${file}`]).toMatch(/^data:image\/png;base64,/);
    }
    const characterLayers = props.frameChunks.flatMap((chunk) =>
      chunk.frame.layers.filter((layer) => layer.src.startsWith(`${assetId}:`)),
    );
    expect(characterLayers.length).toBeGreaterThan(3);
    const sources = new Set(characterLayers.map((layer) => layer.src));
    for (const file of Object.values(VARIANT_FILES)) {
      expect(sources).toContain(`${assetId}:${file}`);
    }
    // 核心对齐断言：换嘴型时 x/y/width/height/rotation/anchor 一帧都不变。
    const geometry = new Set(characterLayers.map((layer) => JSON.stringify({
      x: layer.x, y: layer.y, width: layer.width, height: layer.height,
      rotation: layer.rotation, anchorX: layer.anchorX, anchorY: layer.anchorY,
    })));
    expect(geometry.size).toBe(1);
  });

  it('上传嘴型图强制与主图同尺寸，不一致拒绝且不落盘', async () => {
    const { app, dataDir } = await fixture();
    const created = await app.inject({
      method: 'POST', url: '/api/library/characters', payload: { name: '手传嘴型', mode: 'full_image' },
    });
    const id = created.json().data.descriptor.id as string;
    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/full-image`,
      payload: { filename: 'full.png', base64: png(360, 600).toString('base64') },
    });
    expect(uploaded.statusCode).toBe(200);

    const ok = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/mouth-images/open_small`,
      payload: { filename: 'mouth.png', base64: png(360, 600).toString('base64') },
    });
    expect(ok.statusCode).toBe(200);
    const variantFile = path.join(dataDir, 'global-assets', 'character', id, 'poses', 'standing', 'mouth_open_small.png');
    expect(existsSync(variantFile)).toBe(true);

    const bad = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/mouth-images/open_large`,
      payload: { filename: 'mouth.png', base64: png(400, 600).toString('base64') },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toContain('360×600');
    expect(bad.json().error.message).toContain('对歪');
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', id, 'poses', 'standing', 'mouth_open_large.png'))).toBe(false);

    const invalidVariant = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/standing/mouth-images/nope`,
      payload: { filename: 'mouth.png', base64: png(360, 600).toString('base64') },
    });
    expect(invalidVariant.statusCode).toBe(400);

    const catalogResponse = await app.inject({ method: 'GET', url: '/api/library/render-characters' });
    const list = catalogResponse.json().data as LibraryCharacterRender[];
    expect(list[0].poses.find((pose) => pose.poseId === 'standing')?.mouthImages).toEqual({
      open_small: 'poses/standing/mouth_open_small.png',
    });

    // 删掉主图会连带清掉变体并回收文件，避免失去尺寸基准的悬空变体。
    const removed = await app.inject({
      method: 'DELETE', url: `/api/library/characters/${id}/poses/standing/full-image`,
    });
    expect(removed.statusCode).toBe(200);
    expect(existsSync(variantFile)).toBe(false);
    const after = await app.inject({ method: 'GET', url: '/api/library/render-characters' });
    expect(after.json().data).toEqual([]);
  });

  it('无 character.json 时按 mouth_full_<嘴型>.png 文件名识别整图变体', async () => {
    const { app } = await fixture();
    const buffer = createZipArchive([
      { path: 'poses/standing/full.png', buffer: png(360, 600) },
      { path: 'poses/standing/mouth_full_closed.png', buffer: png(360, 600) },
      { path: 'poses/standing/mouth_full_open_small.png', buffer: png(360, 600) },
    ]);
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: 'mouth-by-name.zip', base64: buffer.toString('base64'), kind: 'character' },
    });
    expect(analyzed.statusCode).toBe(200);
    const roles = analyzed.json().data.candidates[0].poseRoleOptions as string[];
    expect(roles).toEqual(expect.arrayContaining([
      'pose:standing', 'mouth:standing:closed', 'mouth:standing:open_small',
    ]));
    const assetId = await importGlobal(app, buffer);
    const list = (await app.inject({ method: 'GET', url: '/api/library/render-characters' }))
      .json().data as LibraryCharacterRender[];
    expect(list.find((item) => item.assetId === assetId)?.poses[0].mouthImages).toEqual({
      closed: 'poses/standing/mouth_closed.png',
      open_small: 'poses/standing/mouth_open_small.png',
    });
  });

  it('导出的素材包包含全部嘴型变体文件，可原样回导', async () => {
    const { app } = await fixture();
    const assetId = await importGlobal(app, mouthZip());
    const exported = await app.inject({ method: 'GET', url: `/api/library/export/characters/${assetId}` });
    expect(exported.statusCode).toBe(200);
    const files = exported.json().data.files as string[];
    for (const file of Object.values(VARIANT_FILES)) expect(files).toContain(file);

    // 真正回导一次：重名按默认重命名导入，新人物仍带 3 张嘴型图。
    const reimported = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: {
        filename: exported.json().data.filename,
        base64: exported.json().data.base64,
        kind: 'character',
      },
    });
    expect(reimported.statusCode).toBe(200);
    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: { sessionId: reimported.json().data.sessionId, target: 'global' },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.imported).toHaveLength(1);
    const list = (await app.inject({ method: 'GET', url: '/api/library/render-characters' }))
      .json().data as LibraryCharacterRender[];
    expect(list).toHaveLength(2);
    expect(list.every((item) => item.poses.some((pose) =>
      Object.keys(pose.mouthImages ?? {}).length === 3 &&
      Object.values(pose.mouthImages ?? {}).every((file) => Object.values(VARIANT_FILES).includes(file)),
    ))).toBe(true);
  });

  it('ZIP 中嘴型图尺寸与主图不一致时明确拒绝，不允许对歪的数据入库', async () => {
    const { app } = await fixture();
    const buffer = mouthZip({ width: 400, height: 600 });
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: 'bad-mouth.zip', base64: buffer.toString('base64'), kind: 'character' },
    });
    expect(analyzed.statusCode).toBe(200);
    expect(analyzed.json().data.candidates[0].poseRoleOptions).toEqual(
      expect.arrayContaining(['mouth:standing:closed', 'mouth:standing:open_small', 'mouth:standing:open_large']),
    );
    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: { sessionId: analyzed.json().data.sessionId, target: 'global' },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.failed.length).toBeGreaterThan(0);
    expect(confirmed.json().data.failed[0].reason).toContain('不一致');
    const catalogResponse = await app.inject({ method: 'GET', url: '/api/library/render-characters' });
    expect(catalogResponse.json().data).toEqual([]);
  });
});
