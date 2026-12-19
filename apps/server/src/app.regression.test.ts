import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app';

/**
 * V1.2 阶段七：回归验收（PRD 15.5 / 阶段表「无回归性破坏」）。
 *
 * 重点不是重复已有单测，而是在「素材库 + 项目实例 + 备份恢复」全部接入之后，
 * 用真实 HTTP 请求走一遍 V1.0 全链路，并验证删除保护、版本绑定、
 * 数据刷新 / 重新打开 / 备份恢复 / 损坏提示没有回归性破坏。
 */

const roots: string[] = [];
const apps: FastifyInstance[] = [];

const ACCEPTANCE_SCRIPT = [
  '# 场景：客厅',
  '',
  '# 角色：老王、小李',
  '',
  '老王（坐着）：你回来了？',
  '小李（站着）：我的蛋糕呢？',
  '老王：我不知道啊。',
  '小李：那你嘴角的奶油是什么？',
  '老王（站着）：这是牙膏！',
].join('\n');

async function fixture(seedDefaultGroup = false) {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-regression-api-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const app = await buildApp({
    dataDir,
    renderEntryPoint: path.join(root, 'missing-entry.tsx'),
    renderBrowserExecutable: null,
  });
  apps.push(app);
  if (seedDefaultGroup) {
    // V1.2.2 严格按组：把内置 V1.0 素材真正迁入默认组，项目关联默认组后才可见。
    const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
    expect(migrated.statusCode).toBe(200);
  }
  return { app, dataDir, root };
}

async function createProject(app: FastifyInstance, name = '回归项目'): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

async function createProp(app: FastifyInstance, name = '台灯'): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/library/props', payload: { name } });
  expect(response.statusCode).toBe(200);
  return response.json().data.descriptor.id as string;
}

async function uploadPropImage(app: FastifyInstance, id: string, image: Buffer, filename = 'lamp.png'): Promise<number> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/library/props/${id}/files`,
    payload: { target: 'image', filename, base64: image.toString('base64') },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.asset.version as number;
}

async function addResource(app: FastifyInstance, projectId: string, body: Record<string, unknown>) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/resources`,
    payload: body,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as { instanceId: string; assetId: string; assetVersion: number };
}

function readJson<T>(absolute: string): T {
  return JSON.parse(readFileSync(absolute, 'utf8')) as T;
}

function animationFile(dataDir: string, projectId: string) {
  return readJson<{
    projectId: string;
    scenes: Array<{
      dialogueEvents: Array<{
        id: string;
        text: string;
        audioAssetId: string | null;
        startFrame: number;
        durationFrames: number;
      }>;
      characters: unknown[];
    }>;
  }>(path.join(dataDir, 'projects', projectId, 'animation', 'animation.json'));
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

describe('阶段七：V1.0 全流程回归（PRD 15.5）', () => {
  it('项目、剧本解析、时间轴、TTS、字幕嘴型数据与导出检查全链路无回归', async () => {
    const { app, dataDir } = await fixture(true);
    const projectId = await createProject(app);

    // 1) 固定语法剧本解析（确定性程序，不调用 LLM）与素材匹配。
    const parsed = await app.inject({
      method: 'POST',
      url: '/api/scripts/parse',
      payload: { text: ACCEPTANCE_SCRIPT, projectId },
    });
    expect(parsed.statusCode).toBe(200);
    const draft = parsed.json().data.draft;
    expect(draft.errors).toEqual([]);
    expect(draft.scenes).toHaveLength(1);
    expect(draft.scenes[0].dialogues).toHaveLength(5);
    expect(parsed.json().data.match.unmatched).toEqual([]);

    // 2) 原始剧本与草稿保存、影响预览、未确认拒绝、确认导入。
    const savedScript = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/script`,
      payload: { original: ACCEPTANCE_SCRIPT, draft },
    });
    expect(savedScript.statusCode).toBe(200);
    const script = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/script` });
    expect(script.json().data.original).toBe(ACCEPTANCE_SCRIPT);
    expect(readFileSync(path.join(dataDir, 'projects', projectId, 'scripts', 'original.txt'), 'utf8')).toBe(
      ACCEPTANCE_SCRIPT,
    );

    const preview = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/preview`,
      payload: { draft },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.next).toEqual({ scenes: 1, characters: 2, dialogues: 5 });
    const unconfirmed = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft },
    });
    expect(unconfirmed.statusCode).toBe(400);
    const imported = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft, confirmed: true },
    });
    expect(imported.statusCode).toBe(200);

    // 3) 舞台 / 时间轴 / 角色姿态数据真实落盘。
    const stage = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` });
    expect(stage.statusCode).toBe(200);
    expect(stage.json().data.projectId).toBe(projectId);
    const onDisk = animationFile(dataDir, projectId);
    expect(onDisk.scenes).toHaveLength(1);
    expect(onDisk.scenes[0].dialogueEvents).toHaveLength(5);
    expect(onDisk.scenes[0].characters).toHaveLength(2);
    expect(onDisk.scenes[0].dialogueEvents.every((item) => item.text.length > 0)).toBe(true);

    // 4) TTS Provider、影响预览、真实配音生成与音频索引（嘴型求值依赖 envelope）。
    const providers = await app.inject({ method: 'GET', url: '/api/tts/providers' });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.map((item: { id: string }) => item.id)).toContain('local-tone');
    const plan = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/tts/plan`,
      payload: { providerId: 'local-tone' },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().data.targetCount).toBe(5);
    expect(plan.json().data.dialogues).toHaveLength(5);

    const blockedGenerate = await app.inject({
      method: 'POST',
      url: '/api/tts/generate',
      payload: { projectId, providerId: 'local-tone' },
    });
    expect(blockedGenerate.statusCode).toBe(400);
    const generated = await app.inject({
      method: 'POST',
      url: '/api/tts/generate',
      payload: { projectId, providerId: 'local-tone', confirmed: true },
    });
    expect(generated.statusCode).toBe(200);
    expect(generated.json().data.generated).toHaveLength(5);

    const audio = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/audio` });
    expect(audio.statusCode).toBe(200);
    const audioAssets = audio.json().data.assets as Array<{
      id: string;
      status: string;
      durationMs: number;
      envelope: number[];
    }>;
    expect(audioAssets.filter((item) => item.status === 'ready')).toHaveLength(5);
    expect(audioAssets.every((item) => item.envelope.length > 0 && item.durationMs > 0)).toBe(true);
    const wav = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/audio/${audioAssets[0].id}`,
    });
    expect(wav.statusCode).toBe(200);
    expect(wav.headers['content-type']).toContain('audio/wav');
    expect(wav.rawPayload.subarray(0, 4).toString('ascii')).toBe('RIFF');

    const afterAudio = animationFile(dataDir, projectId);
    expect(afterAudio.scenes[0].dialogueEvents.every((item) => item.audioAssetId)).toBe(true);
    expect(afterAudio.scenes[0].dialogueEvents.every((item) => item.durationFrames > 0)).toBe(true);

    // 5) 导出前检查与任务创建（网页预览与导出使用同一份动画数据）。
    const validation = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/render/validate?fps=30`,
    });
    expect(validation.statusCode).toBe(200);
    expect(validation.json().data.canRender).toBe(true);
    expect(validation.json().data.totalFrames).toBeGreaterThan(0);
    const createdJob = await app.inject({
      method: 'POST',
      url: '/api/render',
      payload: {
        projectId,
        config: { fileName: 'stage7-regression', resolution: '540x960', fps: 30, quality: 'draft', outputDir: 'renders' },
      },
    });
    expect(createdJob.statusCode).toBe(200);
    expect(createdJob.json().data.projectId).toBe(projectId);

    // 6) 旧 /api/assets 与运行配置零回归。
    for (const url of ['/api/assets', '/api/assets/scenes', '/api/assets/status', '/api/settings', '/api/library/status']) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(200);
    }
    const settings = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(settings.json().data.fps).toBe(30);
  });

  it('删除保护、版本绑定与实例隔离在回归中仍有效', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app, '删除保护验收');
    const propId = await createProp(app);
    const oldImage = png(240, 120);
    const fixedVersion = await uploadPropImage(app, propId, oldImage);
    const instance = await addResource(app, projectId, { source: 'global', kind: 'prop', assetId: propId });

    // 有引用时禁止永久删除，并列出引用项目名。
    const blocked = await app.inject({ method: 'DELETE', url: `/api/library/global/${propId}` });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('删除保护验收');
    const usages = await app.inject({ method: 'GET', url: `/api/library/assets/${propId}/usages` });
    expect(usages.json().data[0].version).toBe(fixedVersion);

    // 全局更新不得自动覆盖项目：实例与文件仍读旧版本快照。
    const newImage = png(320, 180);
    const latest = await uploadPropImage(app, propId, newImage, 'lamp2.png');
    expect(latest).toBeGreaterThan(fixedVersion);
    const fileUrl = `/api/projects/${projectId}/instances/${instance.instanceId}/file`;
    expect((await app.inject({ method: 'GET', url: fileUrl })).rawPayload.equals(oldImage)).toBe(true);
    expect(readJson<{ assets: Array<{ version: number }> }>(path.join(dataDir, 'projects', projectId, 'references.json')).assets[0].version).toBe(fixedVersion);

    // 项目素材仍带实例时同样不可删除。
    const local = await addResource(app, projectId, { source: 'new', kind: 'prop', name: '本地椅子' });
    const blockedLocal = await app.inject({
      method: 'DELETE',
      url: `/api/library/projects/${projectId}/assets/${local.assetId}`,
    });
    expect(blockedLocal.statusCode).toBe(400);

    // 主动推进版本同时更新实例与引用。
    const versionUp = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}/version`,
    });
    expect(versionUp.statusCode).toBe(200);
    expect(versionUp.json().data.assetVersion).toBe(latest);
    expect((await app.inject({ method: 'GET', url: fileUrl })).rawPayload.equals(newImage)).toBe(true);

    // 移除实例不删除原始素材，随后可删除。
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(existsSync(path.join(dataDir, 'global-assets', 'prop', propId, 'prop.json'))).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/library/global/${propId}` })).statusCode).toBe(200);
  });
});

describe('阶段七：数据刷新、重新打开与备份恢复（PRD 13.3 / 15.5）', () => {
  it('备份清单、即时留档、显式确认恢复与现场保留', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const parsed = await app.inject({ method: 'POST', url: '/api/scripts/parse', payload: { text: ACCEPTANCE_SCRIPT, projectId } });
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft: parsed.json().data.draft, confirmed: true },
    });
    const propId = await createProp(app);
    await uploadPropImage(app, propId, png(240, 120));
    const instance = await addResource(app, projectId, { source: 'global', kind: 'prop', assetId: propId });
    const stageBefore = animationFile(dataDir, projectId);
    const scriptBefore = readFileSync(path.join(dataDir, 'projects', projectId, 'scripts', 'original.txt'), 'utf8');

    // 空数据目录没有备份；主动留档后立即出现在清单里。
    expect((await app.inject({ method: 'GET', url: '/api/library/backups' })).json().data).toEqual([]);
    const created = await app.inject({ method: 'POST', url: '/api/library/backups', payload: {} });
    expect(created.statusCode).toBe(200);
    const backupId = created.json().data.id as string;
    expect(backupId.startsWith('v1.2-')).toBe(true);
    const listed = await app.inject({ method: 'GET', url: '/api/library/backups' });
    expect(listed.statusCode).toBe(200);
    const backups = listed.json().data as Array<{
      id: string;
      sources: string[];
      projectCount: number;
      hasProjects: boolean;
      createdAt: string;
    }>;
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ id: backupId, projectCount: 1, hasProjects: true });
    expect(backups[0].sources).toContain('projects');
    expect(new Date(backups[0].createdAt).getTime()).toBeGreaterThan(0);
    expect(existsSync(path.join(dataDir, 'backups', backupId, 'manifest.json'))).toBe(true);

    // 误删项目后：未确认恢复必须被拒绝且不改动数据。
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().data).toHaveLength(0);
    const unconfirmed = await app.inject({
      method: 'POST',
      url: '/api/library/backups/restore',
      payload: { id: backupId },
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().data).toHaveLength(0);

    // 确认恢复：项目索引同步、剧本 / 舞台 / 引用 / 实例全部还原，现场目录保留。
    const restored = await app.inject({
      method: 'POST',
      url: '/api/library/backups/restore',
      payload: { id: backupId, confirmed: true },
    });
    expect(restored.statusCode).toBe(200);
    const preservedDir = restored.json().data.preservedDir as string;
    expect(restored.json().data.restoredFrom.endsWith(backupId)).toBe(true);
    expect(preservedDir && existsSync(preservedDir)).toBe(true);
    expect(preservedDir).not.toBe(path.join(dataDir, 'projects'));

    const projects = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(projects.json().data.map((item: { id: string }) => item.id)).toEqual([projectId]);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}` })).statusCode).toBe(200);
    expect(animationFile(dataDir, projectId)).toEqual(stageBefore);
    expect(readFileSync(path.join(dataDir, 'projects', projectId, 'scripts', 'original.txt'), 'utf8')).toBe(scriptBefore);
    expect(readJson<{ instances: Array<{ instanceId: string }> }>(path.join(dataDir, 'projects', projectId, 'instances.json')).instances[0].instanceId).toBe(instance.instanceId);
    expect(readJson<{ assets: Array<{ assetId: string }> }>(path.join(dataDir, 'projects', projectId, 'references.json')).assets[0].assetId).toBe(propId);
    const instances = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/instances` });
    expect(instances.json().data).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` })).statusCode).toBe(200);
  });

  it('重复留档不覆盖、非法标识与无项目数据备份被明确拒绝', async () => {
    const { app, dataDir } = await fixture();
    await createProject(app);
    const first = await app.inject({ method: 'POST', url: '/api/library/backups', payload: {} });
    const second = await app.inject({ method: 'POST', url: '/api/library/backups', payload: {} });
    expect(first.json().data.id).not.toBe(second.json().data.id);
    const listed = await app.inject({ method: 'GET', url: '/api/library/backups' });
    expect(listed.json().data).toHaveLength(2);
    expect(existsSync(path.join(dataDir, 'backups', first.json().data.id, 'projects'))).toBe(true);
    expect(existsSync(path.join(dataDir, 'backups', second.json().data.id, 'projects'))).toBe(true);

    for (const id of ['..', '../workbench.sqlite', '/etc', 'v1.2-not-exist', 'a/b']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/library/backups/restore',
        payload: { id, confirmed: true },
      });
      expect(response.statusCode, id).toBe(400);
    }
    // 人为造一个只有清单、没有 projects 的备份，也必须明确拒绝而不是伪造恢复。
    mkdirSync(path.join(dataDir, 'backups', 'v1.2-empty'), { recursive: true });
    writeFileSync(
      path.join(dataDir, 'backups', 'v1.2-empty', 'manifest.json'),
      JSON.stringify({ createdAt: new Date().toISOString(), dataDir, sources: [] }),
      'utf8',
    );
    const empty = await app.inject({
      method: 'POST',
      url: '/api/library/backups/restore',
      payload: { id: 'v1.2-empty', confirmed: true },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.message).toContain('不含项目数据');
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().data).toHaveLength(1);
  });

  it('迁移产生的自动备份可由恢复入口查看，重复迁移不新增备份', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const migrated = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
    expect(migrated.statusCode).toBe(200);
    const report = migrated.json().data as { backupDir: string; migratedAssets: number; migratedProjects: number };
    expect(report.migratedProjects).toBe(1);
    expect(report.migratedAssets).toBeGreaterThan(0);
    expect(existsSync(path.join(dataDir, 'global-assets', 'migration.json'))).toBe(true);

    const backups = (await app.inject({ method: 'GET', url: '/api/library/backups' })).json().data as Array<{ id: string }>;
    expect(backups.map((item) => item.id)).toContain(path.basename(report.backupDir));
    const again = await app.inject({ method: 'POST', url: '/api/library/migrate', payload: {} });
    expect(again.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/library/backups' })).json().data).toHaveLength(1);

    // 恢复迁移备份后标记改名保留现场，项目仍可正常打开。
    const restored = await app.inject({
      method: 'POST',
      url: '/api/library/backups/restore',
      payload: { id: path.basename(report.backupDir), confirmed: true },
    });
    expect(restored.statusCode).toBe(200);
    expect(existsSync(path.join(dataDir, 'global-assets', 'migration.json'))).toBe(false);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}` })).statusCode).toBe(200);
  });

  it('关闭并重新打开服务后项目、剧本、实例、引用与备份仍在', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const parsed = await app.inject({ method: 'POST', url: '/api/scripts/parse', payload: { text: ACCEPTANCE_SCRIPT, projectId } });
    await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/script`,
      payload: { original: ACCEPTANCE_SCRIPT, draft: parsed.json().data.draft },
    });
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/draft/import`,
      payload: { draft: parsed.json().data.draft, confirmed: true },
    });
    const propId = await createProp(app);
    await uploadPropImage(app, propId, png(240, 120));
    await addResource(app, projectId, { source: 'global', kind: 'prop', assetId: propId });
    const created = await app.inject({ method: 'POST', url: '/api/library/backups', payload: {} });
    const backupId = created.json().data.id as string;
    const stageBefore = animationFile(dataDir, projectId);

    await app.close();
    const reopened = await buildApp({
      dataDir,
      renderEntryPoint: path.join(path.dirname(dataDir), 'missing-entry.tsx'),
      renderBrowserExecutable: null,
    });
    apps.push(reopened);

    const projects = await reopened.inject({ method: 'GET', url: '/api/projects' });
    expect(projects.json().data.map((item: { id: string }) => item.id)).toEqual([projectId]);
    expect((await reopened.inject({ method: 'GET', url: `/api/projects/${projectId}/script` })).json().data.original).toBe(ACCEPTANCE_SCRIPT);
    expect(animationFile(dataDir, projectId)).toEqual(stageBefore);
    expect((await reopened.inject({ method: 'GET', url: `/api/projects/${projectId}/instances` })).json().data).toHaveLength(1);
    expect((await reopened.inject({ method: 'GET', url: `/api/library/references/${projectId}` })).json().data.references).toHaveLength(1);
    const backups = (await reopened.inject({ method: 'GET', url: '/api/library/backups' })).json().data as Array<{ id: string }>;
    expect(backups.map((item) => item.id)).toContain(backupId);
    expect((await reopened.inject({ method: 'GET', url: '/api/library/status' })).json().data.total).toBe(1);
  });

  it('索引文件损坏时明确报错、不静默覆盖，修复后可正常读取', async () => {
    const { app, dataDir } = await fixture();
    const projectId = await createProject(app);
    const propId = await createProp(app);
    const indexPath = path.join(dataDir, 'global-assets', 'library.json');
    const original = readFileSync(indexPath, 'utf8');

    writeFileSync(indexPath, '{ 这不是合法 JSON', 'utf8');
    const broken = await app.inject({ method: 'GET', url: '/api/library/status' });
    expect(broken.statusCode).toBe(500);
    expect(broken.json().error.message).toContain('校验失败');
    expect(readFileSync(indexPath, 'utf8')).toBe('{ 这不是合法 JSON');

    writeFileSync(indexPath, original, 'utf8');
    const healthy = await app.inject({ method: 'GET', url: '/api/library/status' });
    expect(healthy.statusCode).toBe(200);
    expect(healthy.json().data.health.some((item: { assetId: string }) => item.assetId === propId)).toBe(true);

    // 引用文件损坏同样给出明确信息，且项目本身仍可打开。
    const referencesPath = path.join(dataDir, 'projects', projectId, 'references.json');
    const originalRefs = readFileSync(referencesPath, 'utf8');
    writeFileSync(referencesPath, 'not-json', 'utf8');
    const badRefs = await app.inject({ method: 'GET', url: `/api/library/references/${projectId}` });
    expect(badRefs.statusCode).toBe(500);
    expect(badRefs.json().error.message).toContain('校验失败');
    writeFileSync(referencesPath, originalRefs, 'utf8');
    expect((await app.inject({ method: 'GET', url: `/api/library/references/${projectId}` })).statusCode).toBe(200);
  });
});
