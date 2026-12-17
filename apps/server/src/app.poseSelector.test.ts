import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  POSE_SELECTOR_STATUS_LABELS,
  characterEditorDescriptorSchema,
  poseRefOf,
  poseSelectorStateOf,
  withSyncedPoses,
  type CharacterEditorDescriptor,
  type PoseSelectorState,
} from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-selector-'));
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

function descriptorPath(dataDir: string, id: string): string {
  return path.join(dataDir, 'global-assets', 'character', id, 'character.json');
}
function readJson(absolute: string): Record<string, any> {
  return JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, any>;
}
function descriptorOf(dataDir: string, id: string): CharacterEditorDescriptor {
  return withSyncedPoses(
    characterEditorDescriptorSchema.parse(readJson(descriptorPath(dataDir, id)) as unknown),
  );
}

async function createCharacter(app: FastifyInstance, name = '选择器人物'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name, mode: 'full_image' },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.descriptor.id as string;
}

async function addPose(app: FastifyInstance, id: string, poseId: string, categoryId = 'crouching') {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses`,
    payload: { id: poseId, name: `姿态${poseId}`, categoryId },
  });
}

async function uploadFullImage(app: FastifyInstance, id: string, poseId: string, image: Buffer) {
  return app.inject({
    method: 'POST',
    url: `/api/library/characters/${id}/poses/${poseId}/full-image`,
    payload: { filename: `${poseId}.png`, base64: image.toString('base64') },
  });
}

async function selector(app: FastifyInstance, id: string, version?: number): Promise<any> {
  const query = version === undefined ? '' : `?version=${version}`;
  return app.inject({ method: 'GET', url: `/api/library/characters/${id}/pose-selector${query}` });
}

async function createProject(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '选择器项目' } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

async function addCharacterInstance(app: FastifyInstance, projectId: string, assetId: string) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/resources`,
    payload: { source: 'global', kind: 'character', assetId },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as { instanceId: string; poseId?: string; posture: string; assetVersion: number };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段六：工作台姿态选择器与时间轴 poseId 引用（PRD 6.5.8 / 专项验收 9、12）', () => {
  it('共享纯函数：poseRefOf 稳定 ID 优先、旧 posture 兼容回退', () => {
    expect(poseRefOf({ posture: 'sitting' })).toBe('sitting');
    expect(poseRefOf({ poseId: 'crouch_observe', posture: 'standing' })).toBe('crouch_observe');
    expect(poseRefOf({ poseId: '', posture: 'standing' })).toBe('standing');
    expect(poseRefOf(null)).toBe('standing');
    expect(POSE_SELECTOR_STATUS_LABELS.missing).toBe('素材缺失');
  });

  it('共享纯函数：poseSelectorStateOf 按真实描述符计算缩略图、类别与缺失槽位', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    // 停用 sitting，验证 disabled 优先于 missing。
    expect((await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/sitting`,
      payload: { enabled: false },
    })).statusCode).toBe(200);

    const state: PoseSelectorState = poseSelectorStateOf(descriptorOf(dataDir, id));
    expect(state.assetId).toBe(id);
    expect(state.mode).toBe('full_image');
    expect(state.totalCount).toBe(3);
    expect(state.availableCount).toBe(1);
    expect(state.options.map((item) => item.poseId)).toEqual(['standing', 'sitting', 'crouch_observe']);
    const standing = state.options[0];
    expect(standing.status).toBe('available');
    expect(standing.reason).toBeNull();
    expect(standing.thumbnail).toBe('poses/standing/full.png');
    expect(standing.isDefault).toBe(true);
    expect(standing.categoryName).toBe('站立类');
    const sitting = state.options[1];
    expect(sitting.status).toBe('disabled');
    expect(sitting.reason).toContain('停用');
    const crouch = state.options[2];
    expect(crouch.status).toBe('missing');
    expect(crouch.reason).toContain('缺少素材');
    expect(crouch.missingNodes).toContain('fullImage');
    expect(crouch.thumbnail).toBe('');
  });

  it('API：选择器只暴露真实姿态定义，指定版本读取版本快照而不跟随全局更新', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    const initial = await selector(app, id);
    expect(initial.statusCode).toBe(200);
    const initialState = initial.json().data as PoseSelectorState;
    expect(initialState.assetVersion).toBe(0);
    expect(initialState.totalCount).toBe(2);
    expect(initialState.availableCount).toBe(0);
    expect(initialState.options.every((item) => item.status === 'missing')).toBe(true);

    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'crouch_observe', png(200, 400))).statusCode).toBe(200);
    const current = (await selector(app, id)).json().data as PoseSelectorState;
    expect(current.assetVersion).toBeGreaterThan(initialState.assetVersion);
    expect(current.totalCount).toBe(3);
    expect(current.availableCount).toBe(2);
    expect(current.options.find((item) => item.poseId === 'crouch_observe')?.thumbnail)
      .toBe('poses/crouch_observe/full.png');

    // v0 快照是创建时的描述符：没有新姿态、没有图片，选择器如实反映固定版本。
    const fixed = await selector(app, id, 0);
    expect(fixed.statusCode).toBe(200);
    const fixedState = fixed.json().data as PoseSelectorState;
    expect(fixedState.assetVersion).toBe(0);
    expect(fixedState.totalCount).toBe(2);
    expect(fixedState.availableCount).toBe(0);
    expect(fixedState.options.some((item) => item.poseId === 'crouch_observe')).toBe(false);
    // 不存在的版本与非人物素材明确报错。
    expect((await selector(app, id, 999)).statusCode).toBe(400);
    expect((await selector(app, 'not-exists')).statusCode).toBeGreaterThanOrEqual(400);
    expect(existsSync(descriptorPath(dataDir, id))).toBe(true);
  });

  it('API：项目实例按固定版本给出选择器，更新实例只写 poseId', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'crouch_observe', png(200, 400))).statusCode).toBe(200);
    const projectId = await createProject(app);
    const instance = await addCharacterInstance(app, projectId, id);

    const response = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}/pose-selector`,
    });
    expect(response.statusCode).toBe(200);
    const state = response.json().data;
    expect(state.instanceId).toBe(instance.instanceId);
    expect(state.currentPoseId).toBe('standing');
    expect(state.assetVersion).toBe(instance.assetVersion);
    expect(state.availableCount).toBe(2);
    expect(state.options.find((item: any) => item.poseId === 'sitting').status).toBe('missing');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}`,
      payload: { poseId: 'crouch_observe' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.poseId).toBe('crouch_observe');
    const after = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}/pose-selector`,
    });
    expect(after.json().data.currentPoseId).toBe('crouch_observe');
    const instancesFile = path.join(dataDir, 'projects', projectId, 'instances.json');
    expect(readJson(instancesFile).instances[0].poseId).toBe('crouch_observe');
  });

  it('时间轴 poseId 引用：舞台人物与对白事件落盘稳定 ID，重命名姿态不破坏引用', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'crouch_observe', png(200, 400))).statusCode).toBe(200);
    const projectId = await createProject(app);
    const characters = (await app.inject({ method: 'GET', url: '/api/assets/characters' })).json().data;
    expect(characters.length).toBeGreaterThan(0);
    const legacyAssetId = characters[0].id as string;

    const stage = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` })).json().data;
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/stage`,
      payload: {
        ...stage,
        scenes: [
          {
            ...stage.scenes[0],
            characters: [
              {
                id: 'char-1',
                assetId: legacyAssetId,
                name: '老王',
                x: 540,
                y: 1600,
                width: 360,
                posture: 'standing',
                poseId: 'crouch_observe',
                eyeState: 'open',
                mouthState: 'closed',
                visible: true,
                zIndex: 0,
              },
            ],
            dialogueEvents: [
              {
                id: 'dlg-1',
                characterId: 'char-1',
                text: '你回来了？',
                posture: 'standing',
                poseId: 'crouch_observe',
                startFrame: 0,
                durationFrames: 60,
              },
            ],
          },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    const animationFile = path.join(dataDir, 'projects', projectId, 'animation', 'animation.json');
    const animation = readJson(animationFile);
    expect(animation.scenes[0].characters[0].poseId).toBe('crouch_observe');
    expect(animation.scenes[0].dialogueEvents[0].poseId).toBe('crouch_observe');

    // 重命名姿态后，舞台数据里的稳定 ID 不变。
    expect((await app.inject({
      method: 'PUT',
      url: `/api/library/characters/${id}/poses/crouch_observe`,
      payload: { name: '蹲下观察（改名）' },
    })).statusCode).toBe(200);
    expect((await selector(app, id)).json().data.options.find((item: any) => item.poseId === 'crouch_observe').name)
      .toBe('蹲下观察（改名）');
    expect(readJson(animationFile).scenes[0].dialogueEvents[0].poseId).toBe('crouch_observe');
    expect(readJson(animationFile).scenes[0].characters[0].poseId).toBe('crouch_observe');
  });

  it('删除保护：时间轴 poseId 引用被检出且阻止删除，实例引用可确认替换', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'crouch_observe', png(200, 400))).statusCode).toBe(200);
    const projectId = await createProject(app);
    await addCharacterInstance(app, projectId, id);
    const characters = (await app.inject({ method: 'GET', url: '/api/assets/characters' })).json().data;
    const stage = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` })).json().data;
    expect((await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/stage`,
      payload: {
        ...stage,
        scenes: [
          {
            ...stage.scenes[0],
            characters: [
              {
                id: 'char-1', assetId: characters[0].id, name: '老王', x: 540, y: 1600,
                width: 360, posture: 'standing', poseId: 'crouch_observe', eyeState: 'open',
                mouthState: 'closed', visible: true, zIndex: 0,
              },
            ],
            dialogueEvents: [
              {
                id: 'dlg-1', characterId: 'char-1', text: '蹲下看看', posture: 'standing',
                poseId: 'crouch_observe', startFrame: 0, durationFrames: 60,
              },
            ],
          },
        ],
      },
    })).statusCode).toBe(200);

    const usages = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/poses/crouch_observe/usages`,
    });
    expect(usages.statusCode).toBe(200);
    const body = usages.json().data;
    expect(body.usages.some((item: any) => item.source === 'timeline')).toBe(true);
    expect(body.usages.some((item: any) => item.detail.includes('poseId'))).toBe(true);
    expect(body.blocking).toBe(true);

    // 时间轴引用不允许通过 confirmed 强制删除。
    const blocked = await app.inject({
      method: 'DELETE',
      url: `/api/library/characters/${id}/poses/crouch_observe?confirmed=true`,
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toContain('时间轴');
    expect(descriptorOf(dataDir, id).poses.some((pose) => pose.id === 'crouch_observe')).toBe(true);
  });

  it('旧数据兼容：无 poseId 的旧舞台与实例仍按 posture 读取', async () => {
    const { app } = await fixture();
    const projectId = await createProject(app);
    const stage = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` })).json().data;
    expect((await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/stage`,
      payload: {
        ...stage,
        scenes: [
          {
            ...stage.scenes[0],
            characters: [
              {
                id: 'char-old', assetId: 'char-old-wang', name: '老王', x: 540, y: 1600,
                width: 360, posture: 'sitting', eyeState: 'open', mouthState: 'closed',
                visible: true, zIndex: 0,
              },
            ],
            dialogueEvents: [
              { id: 'dlg-old', characterId: 'char-old', text: '旧台词', posture: 'sitting', startFrame: 0, durationFrames: 60 },
            ],
          },
        ],
      },
    })).statusCode).toBe(200);
    expect(poseRefOf({ posture: 'sitting' })).toBe('sitting');
    const reread = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/stage` })).json().data;
    expect(reread.scenes[0].characters[0].poseId).toBeUndefined();
    expect(reread.scenes[0].dialogueEvents[0].poseId).toBeUndefined();
  });
});
