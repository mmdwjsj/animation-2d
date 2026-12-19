import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RENDER_CONFIG,
  libraryCharacterFrame,
  libraryPoseOf,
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
import { frameAtFrame } from './render/composition/props';
import { buildSceneSpans, totalProjectFrames } from './render/sceneSpans';
import { createZipArchive } from './utils/zipWriter';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-library-render-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir, renderEntryPoint: path.join(root, 'missing.tsx'), renderBrowserExecutable: null });
  apps.push(app);
  return { app, dataDir };
}

function png(width = 360, height = 600): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

/** 完整图片模式人物 ZIP：两个姿态，默认 crouch_observe。 */
function poseZip(): Buffer {
  return createZipArchive([
    {
      path: 'character.json',
      buffer: Buffer.from(
        JSON.stringify({
          name: '老李',
          mode: 'full_image',
          defaultPoseId: 'crouch_observe',
          poses: [
            { id: 'standing', name: '自然站立', categoryId: 'standing', anchor: { x: 180, y: 600 } },
            { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching', anchor: { x: 180, y: 600 } },
          ],
        }),
        'utf8',
      ),
    },
    { path: 'poses/standing/full.png', buffer: png() },
    { path: 'poses/crouch_observe/full.png', buffer: png() },
  ]);
}

const SCRIPT = [
  '# 场景：客厅',
  '# 角色：老李',
  '老李（自然站立）：你回来了？',
  '老李（蹲下观察）：我在看什么。',
].join('\n');

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.2：素材库人物进入主画布与导出链路', () => {
  it('ZIP 导入 → 渲染目录 → 剧本匹配 → 舞台人物 → 导出编译全程使用素材库人物', async () => {
    const { app, dataDir } = await fixture();
    const buffer = poseZip();
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: 'pose-pack.zip', base64: buffer.toString('base64'), kind: 'character' },
    });
    expect(analyzed.statusCode).toBe(200);
    const session = analyzed.json().data;
    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: { sessionId: session.sessionId, target: 'global' },
    });
    expect(confirmed.json().data.imported).toHaveLength(1);
    const assetId = confirmed.json().data.imported[0].assetId as string;

    // 1. 工作台可用的渲染目录：真实描述符投影，含每个姿态的图片与归一化锚点。
    const catalogResponse = await app.inject({ method: 'GET', url: '/api/library/render-characters' });
    expect(catalogResponse.statusCode).toBe(200);
    const list = catalogResponse.json().data as LibraryCharacterRender[];
    expect(list).toHaveLength(1);
    expect(list[0].assetId).toBe(assetId);
    expect(list[0].name).toBe('老李');
    expect(list[0].defaultPoseId).toBe('crouch_observe');
    expect(list[0].poses.map((pose) => pose.poseId)).toEqual(['standing', 'crouch_observe']);
    expect(list[0].poses.every((pose) => pose.file.startsWith('poses/'))).toBe(true);
    expect(list[0].poses[0]).toMatchObject({ width: 360, height: 600, anchorX: 0.5, anchorY: 1 });

    // 2. 剧本按人物名与姿态名精确解析，草稿导入后画布人物指向素材库 ID。
    const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '画布验收' } });
    const projectId = created.json().data.id as string;
    const parsed = await app.inject({
      method: 'POST', url: '/api/scripts/parse', payload: { text: SCRIPT, projectId },
    });
    expect(parsed.json().data.draft.errors).toEqual([]);
    expect(parsed.json().data.draft.scenes[0].dialogues.map((item: { poseId: string }) => item.poseId))
      .toEqual(['standing', 'crouch_observe']);
    // 严格按组：本 fixture 的组里只有人物老李，没有「客厅」背景，场景应明确提示关联组。
    expect(parsed.json().data.match.unmatched).toEqual([
      '场景「客厅」未匹配到背景素材（不在项目已关联的素材组中，请先到「素材组管理」关联对应组）',
    ]);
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
    expect(stage.scenes[0].characters).toHaveLength(1);
    expect(stage.scenes[0].characters[0].assetId).toBe(assetId);
    expect(stage.scenes[0].characters[0].poseId).toBe('standing');
    expect(stage.scenes[0].dialogueEvents.map((item) => item.poseId)).toEqual(['standing', 'crouch_observe']);

    // 3. 导出前检查放行素材库人物（不再要求 V1.0 分层描述文件）。
    const validated = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/render/validate` });
    expect(validated.statusCode).toBe(200);
    const check = validated.json().data.checks.find((item: { id: string }) => item.id === 'assets');
    expect(check.ok).toBe(true);

    // 4. Remotion 画面编译：姿态图内联为 PNG data URI，帧块按 poseId 切整图。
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
    const standingKey = `${assetId}:poses/standing/full.png`;
    const crouchKey = `${assetId}:poses/crouch_observe/full.png`;
    expect(props.assets[standingKey]).toMatch(/^data:image\/png;base64,/);
    expect(props.assets[crouchKey]).toMatch(/^data:image\/png;base64,/);
    const sources = props.frameChunks.flatMap((chunk) => chunk.frame.layers.map((layer) => layer.src));
    expect(sources).toContain(standingKey);
    expect(sources).toContain(crouchKey);
    const first = frameAtFrame(props, 0);
    const layer = first?.layers.find((item) => item.src === standingKey);
    expect(layer).toBeDefined();
    const pose = libraryPoseOf(list[0], 'standing')!;
    const frame = libraryCharacterFrame(
      { x: stage.scenes[0].characters[0].x, y: stage.scenes[0].characters[0].y, width: stage.scenes[0].characters[0].width },
      pose,
    );
    expect(layer).toMatchObject({ x: frame.originX, y: frame.originY, width: frame.width, height: frame.height });
  });
});
