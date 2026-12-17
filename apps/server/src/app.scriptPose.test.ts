import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ScriptDraft } from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-script-pose-'));
  roots.push(root);
  const app = await buildApp({ dataDir: path.join(root, 'data') });
  apps.push(app);
  return { app };
}

/** 最小合法 PNG：服务端会真实解析尺寸与 magic bytes。 */
function png(width = 360, height = 600): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

async function createProject(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '剧本姿态项目' } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

/** 真实建人物「老王」：两个默认姿态（改名）+ 一个自定义姿态，全部上传真实图片。 */
async function createCharacterWithPoses(app: FastifyInstance): Promise<string> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name: '老王', mode: 'full_image' },
  });
  expect(created.statusCode).toBe(200);
  const id = created.json().data.descriptor.id as string;

  for (const [poseId, name] of [
    ['standing', '自然站立'],
    ['sitting', '正常坐姿'],
  ] as const) {
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/${poseId}`,
      payload: { name },
    });
    expect(renamed.statusCode).toBe(200);
  }
  const added = await app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses`,
    payload: { id: 'crouch_observe', name: '蹲下观察', categoryId: 'crouching' },
  });
  expect(added.statusCode).toBe(200);

  for (const poseId of ['standing', 'sitting', 'crouch_observe']) {
    const upload = await app.inject({
      method: 'POST',
      url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
      payload: { filename: 'full.png', base64: png().toString('base64') },
    });
    expect(upload.statusCode).toBe(200);
  }
  return id;
}

async function parse(app: FastifyInstance, text: string, projectId?: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/scripts/parse',
    payload: { text, ...(projectId ? { projectId } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as {
    draft: ScriptDraft;
    poseOptions: Record<string, { poseId: string; name: string; status: string }[]>;
  };
}

const SCRIPT = (lines: string[]) => ['# 场景：客厅', '# 角色：老王', ...lines].join('\n');

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段七：剧本姿态名称/ID 解析及错误提示（PRD 6.5.9 / 专项验收 10）', () => {
  it('解析响应按当前项目人物返回真实可用姿态目录', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    await createCharacterWithPoses(app);

    const { poseOptions } = await parse(app, SCRIPT(['老王：你好']), projectId);
    expect(poseOptions['老王'].map((item) => [item.poseId, item.name, item.status])).toEqual([
      ['standing', '自然站立', 'available'],
      ['sitting', '正常坐姿', 'available'],
      ['crouch_observe', '蹲下观察', 'available'],
    ]);
  });

  it('剧本可用姿态名称或稳定 ID 指定姿态，旧别名与省略继承正常', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    await createCharacterWithPoses(app);

    const { draft } = await parse(
      app,
      SCRIPT([
        '老王（自然站立）：你回来了？',
        '老王（sitting）：我在等你。',
        '老王（蹲下观察）：你在看什么？',
        '老王（crouch_observe）：我在找东西。',
        '老王（坐姿）：找到了。',
        '老王：还有吗？',
      ]),
      projectId,
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual([
      'standing',
      'sitting',
      'crouch_observe',
      'crouch_observe',
      'sitting',
      'sitting',
    ]);
    expect(draft.scenes[0].dialogues.map((d) => d.posture)).toEqual([
      'standing',
      'sitting',
      'standing',
      'standing',
      'sitting',
      'sitting',
    ]);
    expect(draft.scenes[0].characters[0].initialPoseId).toBe('standing');
  });

  it('无效姿态报错并给出可用姿态列表，且阻断草稿导入，不静默回退到站立', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    await createCharacterWithPoses(app);

    const { draft } = await parse(app, SCRIPT(['老王（侧躺）：我有点累。']), projectId);
    expect(draft.errors).toHaveLength(1);
    expect(draft.errors[0].type).toBe('posture');
    expect(draft.errors[0].message).toContain('侧躺');
    expect(draft.errors[0].message).toContain('自然站立（standing）');
    expect(draft.errors[0].message).toContain('蹲下观察（crouch_observe）');
    expect(draft.scenes[0].dialogues[0].poseId).toBeUndefined();

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft, confirmed: true },
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.code).toBe('SCRIPT_PARSE_ERROR');
  });

  it('改名不影响稳定 ID 引用：按 ID 仍精确匹配同一姿态', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const id = await createCharacterWithPoses(app);
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/crouch_observe`,
      payload: { name: '蹲低观察' },
    });
    expect(renamed.statusCode).toBe(200);

    const { draft } = await parse(app, SCRIPT(['老王（crouch_observe）：一', '老王：二']), projectId);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((d) => d.poseId)).toEqual(['crouch_observe', 'crouch_observe']);
    const byNewName = await parse(app, SCRIPT(['老王（蹲低观察）：三']), projectId);
    expect(byNewName.draft.scenes[0].dialogues[0].poseId).toBe('crouch_observe');
    const byOldName = await parse(app, SCRIPT(['老王（蹲下观察）：四']), projectId);
    expect(byOldName.draft.errors[0].message).toContain('蹲下观察');
  });

  it('导入草稿后时间轴对白事件携带稳定 poseId', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    await createCharacterWithPoses(app);

    const { draft } = await parse(
      app,
      SCRIPT(['老王（蹲下观察）：一', '老王（sitting）：二', '老王：三']),
      projectId,
    );
    expect(draft.errors).toEqual([]);
    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.scenes[0].dialogueEvents.map((event: { poseId?: string }) => event.poseId)).toEqual([
      'crouch_observe',
      'sitting',
      'sitting',
    ]);
    const stage = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` });
    expect(stage.json().data.scenes[0].dialogueEvents.map((event: { poseId?: string }) => event.poseId)).toEqual([
      'crouch_observe',
      'sitting',
      'sitting',
    ]);
  });

  it('没有姿态配置的人物仍按旧严格规则解析，不因新库人物改变旧行为', async () => {
    const { app } = await fixture();
    await createCharacterWithPoses(app);
    const text = ['# 场景：客厅', '# 角色：小李', '小李（坐着）：一', '小李（蹲下观察）：二'].join('\n');
    const { draft } = await parse(app, text);
    expect(draft.errors).toHaveLength(1);
    expect(draft.errors[0].message).toContain('第一版只支持「站着」「坐着」');
    expect(draft.scenes[0].dialogues[0].poseId).toBe('sitting');
  });
});
