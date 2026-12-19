import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { detectSubtitleLanguage, detectTextLanguage, wrapSubtitle } from '@animation/shared';
import { buildApp } from './app';

/**
 * 三语能力验收：中文 / 泰文 / 英文剧本都能解析、导入时间轴、按各自语言配音与排版字幕，
 * 并通过视频导出前检查。界面文案仍为中文，不做国际化。
 */

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-english-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({ dataDir });
  apps.push(app);

  // V1.2.2 严格按组：把内置 V1.0 素材真正迁入默认组，项目关联默认组后才可见。
  const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
  expect(migrated.statusCode).toBe(200);
  return { app, dataDir };
}

async function createProject(app: FastifyInstance, name: string): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

async function setLanguage(app: FastifyInstance, id: string, language: string): Promise<void> {
  const got = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
  const put = await app.inject({
    method: 'PUT',
    url: `/api/projects/${id}`,
    payload: { ...got.json().data, language },
  });
  expect(put.statusCode).toBe(200);
  expect(put.json().data.language).toBe(language);
  // 舞台语言与项目元数据是两份数据，草稿导入按舞台语言继承，需一并设置。
  const stage = await app.inject({ method: 'GET', url: `/api/projects/${id}/stage` });
  const stagePut = await app.inject({
    method: 'PUT',
    url: `/api/projects/${id}/stage`,
    payload: { ...stage.json().data, language },
  });
  expect(stagePut.statusCode).toBe(200);
  expect(stagePut.json().data.language).toBe(language);
}

async function parse(app: FastifyInstance, text: string, projectId: string): Promise<any> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/scripts/parse',
    payload: { text, projectId },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function importDraft(app: FastifyInstance, projectId: string, draft: any): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/draft/import`,
    payload: { draft, confirmed: true },
  });
  expect(response.statusCode).toBe(200);
}

async function generateAudio(app: FastifyInstance, projectId: string, count: number): Promise<void> {
  const plan = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/tts/plan`,
    payload: { providerId: 'local-tone' },
  });
  expect(plan.statusCode).toBe(200);
  expect(plan.json().data.targetCount).toBe(count);
  const generated = await app.inject({
    method: 'POST',
    url: '/api/tts/generate',
    payload: { projectId, providerId: 'local-tone', confirmed: true },
  });
  expect(generated.statusCode).toBe(200);
  expect(generated.json().data.generated).toHaveLength(count);
  const audio = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/audio` });
  expect((audio.json().data.assets as any[]).filter((item) => item.status === 'ready')).toHaveLength(count);
}

async function validateRender(app: FastifyInstance, projectId: string): Promise<number> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/render/validate?fps=30`,
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data.canRender).toBe(true);
  expect(response.json().data.totalFrames).toBeGreaterThan(0);
  return response.json().data.totalFrames as number;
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

/** 角色名是素材库资源标识，与剧本语言无关；台词/语法/姿态别名按三种语言分别写。 */
const SCRIPTS = {
  zh: ['# 场景：客厅', '# 角色：老王、小李', '老王（坐着）：你回来了？', '小李：我在等你。'].join('\n'),
  th: ['# ฉาก：客厅', '# ตัวละคร：老王', '老王（ยืน）：สวัสดีครับ', '老王（นั่ง）：สบายดีไหม'].join('\n'),
  en: [
    '# Scene: Living Room',
    '# Characters: 老王, 小李',
    '老王 (sitting): You came back?',
    '小李: I was waiting for you.',
  ].join('\n'),
} as const;

describe('中/泰/英三语剧本与视频链路', () => {
  it('英文项目：英文剧本 → 英文对白语言 → 英文音色/字幕 → 导出检查', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app, '英文项目');
    await setLanguage(app, projectId, 'en');

    // 三种语言的引擎都在，英文有独立默认音色。
    const providers = await app.inject({ method: 'GET', url: '/api/tts/providers' });
    expect(providers.statusCode).toBe(200);
    const local = (providers.json().data.providers as any[]).find((item) => item.id === 'local-tone');
    expect(local.languages).toEqual(['zh', 'th', 'en']);
    expect(local.defaultVoiceByLanguage.en).toBe('voice-en-warm');

    const { draft } = await parse(app, SCRIPTS.en, projectId);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((item: any) => item.poseId)).toEqual(['sitting', 'standing']);
    await importDraft(app, projectId, draft);

    const animation = JSON.parse(
      readFileSync(path.join(dataDir, 'projects', projectId, 'animation', 'animation.json'), 'utf8'),
    );
    expect(animation.language).toBe('en');
    expect(animation.scenes[0].dialogueEvents.map((item: any) => item.text)).toEqual([
      'You came back?',
      'I was waiting for you.',
    ]);
    // 对白语言与项目语言一致时保持继承（不写冗余字段），TTS 按 en 路由。
    expect(animation.scenes[0].dialogueEvents.every((item: any) => item.language === undefined)).toBe(true);

    expect(detectTextLanguage('You came back?')).toBe('en');
    expect(detectSubtitleLanguage('You came back?')).toBe('en');
    const lines = wrapSubtitle('You came back, my dear friend', 'en', 12);
    expect(lines.join(' ').replace(/\s+/g, ' ').trim()).toBe('You came back, my dear friend');
    expect(lines).toEqual(['You came back,', 'my dear friend']);

    await generateAudio(app, projectId, 2);
    const totalFrames = await validateRender(app, projectId);
    const created = await app.inject({
      method: 'POST',
      url: '/api/render',
      payload: {
        projectId,
        config: { fileName: 'english-check', resolution: '540x960', fps: 30, quality: 'draft', outputDir: 'renders' },
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.totalFrames).toBe(totalFrames);
  }, 30000);

  it('三种语言各建一个项目，解析/导入/配音/字幕/导出检查互不干扰', async () => {
    const { app } = await fixture();
    const expected: Record<string, string> = { zh: 'zh', th: 'th', en: 'en' };
    const frames: number[] = [];

    for (const language of ['zh', 'th', 'en'] as const) {
      const projectId = await createProject(app, `${language} 项目`);
      await setLanguage(app, projectId, language);
      const { draft } = await parse(app, SCRIPTS[language], projectId);
      expect(draft.errors, language).toEqual([]);
      expect(draft.scenes[0].dialogues).toHaveLength(2);
      await importDraft(app, projectId, draft);

      const stage = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` });
      expect(stage.statusCode).toBe(200);
      const text = stage.json().data.scenes[0].dialogueEvents[0].text as string;
      expect(detectSubtitleLanguage(text)).toBe(expected[language]);
      expect(detectTextLanguage(text)).toBe(expected[language]);
      expect(wrapSubtitle(text, expected[language] as any, 18).join(language === 'en' ? ' ' : '')).toContain(
        text.slice(0, 2),
      );

      await generateAudio(app, projectId, 2);
      frames.push(await validateRender(app, projectId));
    }
    expect(frames.every((frame) => frame > 0)).toBe(true);
  }, 30000);
});
