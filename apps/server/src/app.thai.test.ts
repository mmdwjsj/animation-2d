import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { detectTextLanguage, wrapSubtitle } from '@animation/shared';
import { buildApp } from './app';
import { createZipArchive } from './utils/zipWriter';
import { readZipArchive } from './utils/zipReader';

/**
 * V1.2.1 泰语最小改造集成验收：
 * 泰文素材名、泰文姿态 ID / 显示名、泰文图片文件名、ZIP 泰文路径、
 * 泰文剧本 → 时间轴 poseId → 泰语 TTS 计划 → 泰文字幕排版，全链路真实文件与 HTTP。
 */

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-thai-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);
  return { app, dataDir };
}

async function createProject(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '泰语项目' } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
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

function zip(entries: Record<string, Buffer | string>): Buffer {
  return createZipArchive(
    Object.entries(entries).map(([file, value]) => ({
      path: file,
      buffer: Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'),
    })),
  );
}

async function editor(app: FastifyInstance, id: string): Promise<any> {
  const response = await app.inject({ method: 'GET', url: `/api/library/characters/${id}/editor` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

/** 含泰文姿态 ID / 名称与泰文目录名的完整图片模式素材包。 */
function thaiZip(name = 'สมหญิง'): Buffer {
  const config = {
    name,
    mode: 'full_image',
    defaultPoseId: 'ท่านั่ง',
    poses: [
      { id: 'ท่ายืน', name: 'ยืน', categoryId: 'standing', anchor: { x: 180, y: 600 } },
      { id: 'ท่านั่ง', name: 'นั่ง', categoryId: 'sitting', anchor: { x: 180, y: 600 } },
    ],
    sharedLayers: {},
  };
  return zip({
    'character.json': JSON.stringify(config),
    'poses/ท่ายืน/full.png': png(360, 600),
    'poses/ท่านั่ง/full.png': png(360, 600),
  });
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    try {
      await app.close();
    } catch {
      // 已关闭时忽略
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('泰语最小改造：泰文素材与剧本全链路', () => {
  it('泰文人物/姿态/图片文件名生效，泰文剧本可解析并落到时间轴与字幕', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);

    const created = await app.inject({
      method: 'POST',
      url: '/api/library/characters',
      payload: { name: 'สมชาย', mode: 'full_image' },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().data.descriptor.id as string;
    for (const [poseId, name] of [
      ['standing', 'ยืน'],
      ['sitting', 'นั่ง'],
    ] as const) {
      const renamed = await app.inject({
        method: 'PUT',
        url: `/api/library/characters/${encodeURIComponent(id)}/poses/${poseId}`,
        payload: { name },
      });
      expect(renamed.statusCode).toBe(200);
    }
    const added = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses`,
      payload: { id: 'ท่ายืน', name: 'ท่าก้มดู', categoryId: 'crouching' },
    });
    expect(added.statusCode).toBe(200);

    // 泰文上传文件名：只影响校验与扩展名，落盘路径由服务端生成。
    for (const poseId of ['standing', 'sitting', 'ท่ายืน']) {
      const upload = await app.inject({
        method: 'POST',
        url: `/api/library/characters/${id}/poses/${encodeURIComponent(poseId)}/full-image`,
        payload: { filename: 'ภาพยืน.png', base64: png().toString('base64') },
      });
      expect(upload.statusCode, poseId).toBe(200);
    }

    const script = [
      '# ฉาก：ห้องนั่งเล่น',
      '# ตัวละคร：สมชาย',
      'สมชาย（ยืน）：สวัสดีครับ',
      'สมชาย（ท่ายืน）：กำลังมองหาอะไร',
      'สมชาย（นั่ง）：เจอแล้ว',
    ].join('\n');
    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: { text: script, projectId },
    });
    expect(parsed.statusCode).toBe(200);
    const data = parsed.json().data;
    expect(data.draft.errors).toEqual([]);
    expect(data.draft.scenes[0].dialogues.map((item: any) => item.poseId)).toEqual([
      'standing',
      'ท่ายืน',
      'sitting',
    ]);
    expect(data.poseOptions['สมชาย'].map((item: any) => item.poseId)).toContain('ท่ายืน');
    expect(data.poseOptions['สมชาย'].map((item: any) => item.name)).toContain('ยืน');

    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft: data.draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);
    const animation = JSON.parse(
      readFileSync(path.join(dataDir, 'projects', projectId, 'animation', 'animation.json'), 'utf8'),
    );
    expect(animation.scenes[0].dialogueEvents.map((item: any) => item.poseId)).toEqual([
      'standing',
      'ท่ายืน',
      'sitting',
    ]);
    expect(animation.scenes[0].dialogueEvents.map((item: any) => item.text)).toEqual([
      'สวัสดีครับ',
      'กำลังมองหาอะไร',
      'เจอแล้ว',
    ]);

    // 泰语 TTS 计划与真实兜底配音；语言由文本确定性推断，不做 AI 猜测。
    expect(detectTextLanguage('สวัสดีครับ')).toBe('th');
    expect(wrapSubtitle('สวัสดีครับ', 'th', 18).join('')).toBe('สวัสดีครับ');
    const plan = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/tts/plan`,
      payload: { providerId: 'local-tone' },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().data.targetCount).toBe(3);
    const generated = await app.inject({
      method: 'POST',
      url: '/api/tts/generate',
      payload: { projectId, providerId: 'local-tone', confirmed: true },
    });
    expect(generated.statusCode).toBe(200);
    expect(generated.json().data.generated).toHaveLength(3);
    const audio = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/audio` });
    expect((audio.json().data.assets as any[]).filter((item) => item.status === 'ready')).toHaveLength(3);

    // 中文剧本在同一项目里仍按原规则解析，零回归。
    const zh = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: { text: '# 场景：客厅\n# 角色：老王\n老王（坐着）：你好', projectId },
    });
    expect(zh.json().data.draft.errors).toEqual([]);
    expect(zh.json().data.draft.scenes[0].dialogues[0].posture).toBe('sitting');
  });

  it('ZIP 泰文目录名/姿态 ID 可真实导入、导出并再次导入', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);

    const analyze = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: 'สมหญิง.zip', base64: thaiZip().toString('base64'), kind: 'character' },
    });
    expect(analyze.statusCode).toBe(200);
    const session = analyze.json().data;
    expect(session.candidates).toHaveLength(1);
    expect(session.candidates[0].name).toBe('สมหญิง');
    expect(session.candidates[0].poseDefinitions.map((item: any) => item.id)).toEqual([
      'ท่ายืน',
      'ท่านั่ง',
    ]);
    expect(session.candidates[0].roles).toContain('pose:ท่ายืน');

    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: { sessionId: session.sessionId, target: 'global' },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.failed).toEqual([]);
    const id = confirmed.json().data.imported[0].assetId as string;
    const state = await editor(app, id);
    expect(state.descriptor.defaultPoseId).toBe('ท่านั่ง');
    expect(state.descriptor.poses.map((pose: any) => [pose.id, pose.name])).toContainEqual(['ท่ายืน', 'ยืน']);
    // 泰文目录作为真实相对路径落盘，且文件字节与 ZIP 内一致。
    const descriptorFile = path.join(dataDir, 'global-assets', 'character', id, 'character.json');
    expect(existsSync(descriptorFile)).toBe(true);
    const root = path.dirname(descriptorFile);
    expect(existsSync(path.join(root, 'poses', 'ท่ายืน', 'full.png'))).toBe(true);
    expect(readFileSync(path.join(root, 'poses', 'ท่านั่ง', 'full.png')).equals(png(360, 600))).toBe(true);

    const selector = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/pose-selector`,
    });
    expect(selector.statusCode).toBe(200);
    expect(selector.json().data.options.map((item: any) => item.poseId)).toContain('ท่ายืน');

    // 剧本姿态目录读取泰文姿态名：按泰文名称或泰文 ID 指定都能解析。
    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: {
        text: ['# ฉาก：ห้อง', '# ตัวละคร：สมหญิง', 'สมหญิง（ยืน）：สวัสดี', 'สมหญิง（ท่านั่ง）：ค่ะ'].join('\n'),
        projectId,
      },
    });
    expect(parsed.json().data.draft.errors).toEqual([]);
    expect(parsed.json().data.draft.scenes[0].dialogues.map((item: any) => item.poseId)).toEqual([
      'ท่ายืน',
      'ท่านั่ง',
    ]);

    // 导出 ZIP 保留泰文路径，内容可由真实 ZIP 读取器解析。
    const exported = await app.inject({ method: 'GET', url: `/api/library/export/characters/${id}` });
    expect(exported.statusCode).toBe(200);
    const exportData = exported.json().data;
    expect(exportData.filename).toContain('สมหญิง');
    expect(exportData.files).toContain('poses/ท่ายืน/full.png');
    expect(exportData.files).toContain('poses/ท่านั่ง/full.png');
    const archive = readZipArchive(Buffer.from(exportData.base64, 'base64'));
    expect(archive.entries.map((entry) => entry.path)).toContain('poses/ท่ายืน/full.png');

    const reanalyze = await app.inject({
      method: 'POST',
      url: '/api/library/import/analyze',
      payload: { filename: exportData.filename, base64: exportData.base64, kind: 'character' },
    });
    expect(reanalyze.statusCode).toBe(200);
    const reconfirmed = await app.inject({
      method: 'POST',
      url: '/api/library/import/confirm',
      payload: {
        sessionId: reanalyze.json().data.sessionId,
        target: 'global',
        decisions: [{ key: '__character__', action: 'rename', name: 'สมหญิง 副本' }],
      },
    });
    expect(reconfirmed.statusCode).toBe(200);
    expect(reconfirmed.json().data.failed).toEqual([]);
    const copy = await editor(app, reconfirmed.json().data.imported[0].assetId);
    expect(copy.descriptor.defaultPoseId).toBe('ท่านั่ง');
    expect(copy.descriptor.poses.map((pose: any) => pose.id)).toContain('ท่ายืน');
  });
});
