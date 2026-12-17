import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  DEFAULT_LOGICAL_ANCHOR,
  DEFAULT_POSE_SIZE,
  POSE_ANCHOR_AWAITING_CALIBRATION,
  anchorFromCanvasPoint,
  characterPoseSchema,
  defaultPoseAnchor,
  poseAnchorState,
  poseDisplayOffset,
  posePlacementOf,
  poseSwitchPlacement,
  type CharacterPose,
} from '@animation/shared';
import { buildApp } from './app';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-pose-anchor-'));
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

async function createCharacter(app: FastifyInstance, mode = 'full_image', name = '锚点人物'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/library/characters',
    payload: { name, mode },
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

async function anchor(app: FastifyInstance, id: string, poseId: string, query = ''): Promise<any> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/library/characters/${id}/poses/${poseId}/anchor${query}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function setAnchor(app: FastifyInstance, id: string, poseId: string, payload: any) {
  return app.inject({
    method: 'PUT',
    url: `/api/library/characters/${id}/poses/${poseId}/anchor`,
    payload,
  });
}

async function createProject(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '锚点换算项目' } });
  expect(response.statusCode).toBe(201);
  return response.json().data.id as string;
}

function pose(overrides: Partial<CharacterPose> = {}): CharacterPose {
  return characterPoseSchema.parse({
    id: 'sample',
    name: '示例姿态',
    categoryId: 'standing',
    enabled: true,
    sortOrder: 0,
    anchor: { x: 180, y: 600 },
    anchorLabel: '脚底中心',
    defaultSize: { width: 360, height: 600 },
    assets: { fullImage: '', layers: {} },
    ...overrides,
  });
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('V1.2.1 阶段五：姿态锚点与运行时切换（PRD 6.5.5 / 专项验收 7）', () => {
  it('共享纯函数：默认锚点按各自尺寸计算，待校准与已校准状态明确区分', () => {
    expect(defaultPoseAnchor({ width: 360, height: 600 })).toEqual({ x: 180, y: 600 });
    expect(defaultPoseAnchor({ width: 200, height: 400 })).toEqual({ x: 100, y: 400 });

    const awaiting = pose({ anchorLabel: POSE_ANCHOR_AWAITING_CALIBRATION, anchor: { x: 180, y: 600 },
      assets: { fullImage: 'poses/sample/full.png', fullImageSize: { width: 200, height: 400 }, layers: {}, layerGeometry: {} } });
    const state = poseAnchorState(awaiting, 'full_image');
    expect(state.calibrated).toBe(false);
    expect(state.anchorLabel).toBe(POSE_ANCHOR_AWAITING_CALIBRATION);
    expect(state.naturalSize).toEqual({ width: 200, height: 400 });
    // 不假设不同姿态天然对齐：默认锚点取该姿态自己真实图片尺寸的底部中心。
    expect(state.anchor).toEqual({ x: 100, y: 400 });
    expect(state.defaultAnchor).toEqual({ x: 100, y: 400 });

    const calibrated = pose({ anchor: { x: 75, y: 350 }, anchorLabel: '座面接触点' });
    expect(poseAnchorState(calibrated, 'full_image').anchor).toEqual({ x: 75, y: 350 });
    expect(poseAnchorState(calibrated, 'full_image').calibrated).toBe(true);
    // 分层模式用姿态默认尺寸作为局部坐标系。
    expect(poseAnchorState(awaiting, 'layered').naturalSize).toEqual({ width: 360, height: 600 });
  });

  it('共享纯函数：显示偏移按尺寸缩放，切换姿态逻辑位置稳定且给出补偿量', () => {
    const standing = pose({ id: 'standing', anchor: { x: 180, y: 600 }, anchorLabel: '脚底中心' });
    const crouch = pose({
      id: 'crouch',
      anchorLabel: POSE_ANCHOR_AWAITING_CALIBRATION,
      anchor: { x: 180, y: 600 },
      defaultSize: { width: 200, height: 400 },
      assets: { fullImage: '', layers: {}, layerGeometry: {} },
    });
    const displaySize = { width: 360, height: 600 };
    const logical = { x: 540, y: 1600 };
    const from = posePlacementOf(standing, 'full_image', logical, displaySize);
    expect(from.offset).toEqual({ x: 180, y: 600 });
    expect(from.displayRect).toEqual({ x: 360, y: 1000, width: 360, height: 600 });
    expect(poseDisplayOffset(poseAnchorState(standing, 'full_image'), { width: 180, height: 300 }))
      .toEqual({ x: 90, y: 300 });

    const switched = poseSwitchPlacement(standing, crouch, 'full_image', logical, displaySize);
    expect(switched.logicalStable).toBe(true);
    expect(switched.from.logical).toEqual(switched.to.logical);
    expect(switched.to.calibrated).toBe(false);
    expect(switched.to.anchor).toEqual({ x: 100, y: 400 });
    expect(switched.to.offset).toEqual({ x: 180, y: 600 });
    expect(switched.displayDelta).toEqual({ x: 0, y: 0 });
    // 逻辑位置不变时，显示矩形左上角只随锚点偏移变化。
    expect(switched.to.displayRect.x).toBe(logical.x - switched.to.offset.x);
    expect(switched.to.displayRect.y).toBe(logical.y - switched.to.offset.y);
  });

  it('可视化校准：画布点击坐标按显示矩形与真实尺寸换算回局部锚点', () => {
    const rect = { x: 100, y: 200, width: 180, height: 300 };
    expect(anchorFromCanvasPoint({ x: 190, y: 500 }, rect, { width: 360, height: 600 }))
      .toEqual({ x: 180, y: 600 });
    expect(anchorFromCanvasPoint({ x: 100, y: 200 }, rect, { width: 360, height: 600 }))
      .toEqual({ x: 0, y: 0 });
  });

  it('API：未校准姿态使用明确默认锚点并显示待校准，校准后真实落盘并产生版本快照', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'crouch_observe')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'crouch_observe', png(200, 400))).statusCode).toBe(200);

    const before = await anchor(app, id, 'crouch_observe');
    expect(before.poseId).toBe('crouch_observe');
    expect(before.calibrated).toBe(false);
    expect(before.anchorLabel).toBe(POSE_ANCHOR_AWAITING_CALIBRATION);
    expect(before.naturalSize).toEqual({ width: 200, height: 400 });
    expect(before.defaultAnchor).toEqual({ x: 100, y: 400 });
    expect(before.anchor).toEqual({ x: 100, y: 400 });
    expect(before.logical).toEqual(DEFAULT_LOGICAL_ANCHOR);
    expect(before.displaySize).toEqual({ width: DEFAULT_POSE_SIZE.width, height: DEFAULT_POSE_SIZE.height });
    expect(before.offset).toEqual({ x: 180, y: 600 });
    expect(before.displayRect.x).toBe(540 - 180);

    const versionsDir = path.join(dataDir, 'global-assets', 'versions', id);
    const countBefore = existsSync(versionsDir) ? readdirSync(versionsDir).length : 0;

    const set = await setAnchor(app, id, 'crouch_observe', {
      anchor: { x: 80, y: 360 },
      anchorLabel: '蹲姿接触点',
    });
    expect(set.statusCode).toBe(200);
    const descriptor = readJson(descriptorPath(dataDir, id));
    const saved = descriptor.poses.find((item: any) => item.id === 'crouch_observe');
    expect(saved.anchor).toEqual({ x: 80, y: 360 });
    expect(saved.anchorLabel).toBe('蹲姿接触点');
    expect(set.json().data.manager.config.poses.find((item: any) => item.id === 'crouch_observe').anchor)
      .toEqual({ x: 80, y: 360 });
    // 每次锚点写操作都先做版本快照。
    expect(readdirSync(versionsDir).length).toBeGreaterThan(countBefore);

    const after = await anchor(app, id, 'crouch_observe', '?x=800&y=1200&width=100&height=200');
    expect(after.calibrated).toBe(true);
    expect(after.anchor).toEqual({ x: 80, y: 360 });
    expect(after.offset).toEqual({ x: 40, y: 180 });
    expect(after.logical).toEqual({ x: 800, y: 1200 });
    expect(after.displayRect).toEqual({ x: 760, y: 1020, width: 100, height: 200 });

    const reset = await setAnchor(app, id, 'crouch_observe', { reset: true });
    expect(reset.statusCode).toBe(200);
    const resetState = await anchor(app, id, 'crouch_observe');
    expect(resetState.calibrated).toBe(false);
    expect(resetState.anchorLabel).toBe(POSE_ANCHOR_AWAITING_CALIBRATION);
    expect(resetState.anchor).toEqual({ x: 100, y: 400 });
    // 重置不删除已保存的锚点数据，只是回到待校准状态。
    expect(readJson(descriptorPath(dataDir, id)).poses.find((item: any) => item.id === 'crouch_observe').anchor)
      .toEqual({ x: 80, y: 360 });
  });

  it('API：姿态切换换算保持逻辑位置稳定，非法姿态与越界锚点明确报错', async () => {
    const { app } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'lie_flat', 'lying')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'lie_flat', png(600, 240))).statusCode).toBe(200);
    expect((await setAnchor(app, id, 'lie_flat', { anchor: { x: 300, y: 200 } })).statusCode).toBe(200);

    const switched = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/pose-switch?from=standing&to=lie_flat&x=540&y=1600&width=360&height=600`,
    });
    expect(switched.statusCode).toBe(200);
    const result = switched.json().data;
    expect(result.logicalStable).toBe(true);
    expect(result.from.logical).toEqual(result.to.logical);
    expect(result.from.offset).toEqual({ x: 180, y: 600 });
    expect(result.to.offset).toEqual({ x: 180, y: 500 });
    expect(result.displayDelta).toEqual({ x: 0, y: 100 });
    expect(result.to.displayRect.y).toBe(1600 - 500);

    const missing = await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/poses/not_exist/anchor`,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toContain('不存在');

    const outOfRange = await setAnchor(app, id, 'lie_flat', { anchor: { x: 99999, y: 1 } });
    expect(outOfRange.statusCode).toBe(400);
    expect(outOfRange.json().error.message).toContain('超出素材尺寸范围');

    const badBody = await setAnchor(app, id, 'lie_flat', { anchor: { x: 'a', y: 1 } });
    expect(badBody.statusCode).toBe(400);
  });

  it('旧描述符兼容：派生姿态继承旧分层锚点，不丢失用户校准结果', async () => {
    const { app, dataDir } = await fixture();
    const id = await createCharacter(app, 'layered', '旧分层人物');
    const file = descriptorPath(dataDir, id);
    const raw = readJson(file);
    raw.layered.standing.anchor = { x: 145, y: 560 };
    raw.layered.standing.anchorLabel = '旧脚底中心';
    delete raw.poses;
    // 直接写入旧格式描述符，模拟升级前的数据。
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, JSON.stringify(raw, null, 2));

    const state = await anchor(app, id, 'standing');
    expect(state.calibrated).toBe(true);
    expect(state.anchor).toEqual({ x: 145, y: 560 });
    const migrated = readJson(file);
    expect(migrated.poses.find((item: any) => item.id === 'standing').anchor).toEqual({ x: 145, y: 560 });
    expect(migrated.poses.find((item: any) => item.id === 'standing').anchorLabel).toBe('旧脚底中心');
  });

  it('项目实例：按固定版本真实描述符换算，切换姿态不改变逻辑锚点位置', async () => {
    const { app } = await fixture();
    const id = await createCharacter(app);
    expect((await uploadFullImage(app, id, 'standing', png(360, 600))).statusCode).toBe(200);
    expect((await addPose(app, id, 'kneel_one', 'kneeling')).statusCode).toBe(200);
    expect((await uploadFullImage(app, id, 'kneel_one', png(300, 500))).statusCode).toBe(200);
    expect((await setAnchor(app, id, 'kneel_one', { anchor: { x: 150, y: 480 } })).statusCode).toBe(200);
    const version = (await app.inject({
      method: 'GET',
      url: `/api/library/characters/${id}/editor`,
    })).json().data.asset.version as number;

    const projectId = await createProject(app);
    const added = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resources`,
      payload: { source: 'global', kind: 'character', assetId: id },
    });
    expect(added.statusCode).toBe(200);
    const instance = added.json().data;
    expect(instance.assetVersion).toBe(version);
    expect(instance.poseId).toBe('standing');

    const url = `/api/projects/${projectId}/instances/${instance.instanceId}/pose-placement`;
    const placement = await app.inject({ method: 'GET', url: `${url}?poseId=kneel_one` });
    expect(placement.statusCode).toBe(200);
    const data = placement.json().data;
    expect(data.logicalStable).toBe(true);
    expect(data.logical).toEqual({ x: instance.x, y: instance.y });
    expect(data.displaySize).toEqual({ width: instance.width, height: instance.height });
    expect(data.assetVersion).toBe(version);
    expect(data.from.poseId).toBe('standing');
    expect(data.to.poseId).toBe('kneel_one');
    expect(data.to.calibrated).toBe(true);
    expect(data.to.anchor).toEqual({ x: 150, y: 480 });
    expect(data.from.logical).toEqual(data.to.logical);
    expect(data.to.displayRect.x).toBe(instance.x - data.to.offset.x);

    // 切换 poseId 是实例自己的字段，逻辑锚点位置 x/y 保持不变。
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/instances/${instance.instanceId}`,
      payload: { poseId: 'kneel_one' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.x).toBe(instance.x);
    expect(updated.json().data.y).toBe(instance.y);
    const afterSwitch = await app.inject({ method: 'GET', url: `${url}?poseId=standing` });
    expect(afterSwitch.statusCode).toBe(200);
    expect(afterSwitch.json().data.logical).toEqual({ x: instance.x, y: instance.y });
    expect(afterSwitch.json().data.from.poseId).toBe('kneel_one');
    expect(afterSwitch.json().data.logicalStable).toBe(true);

    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `${url}?poseId=no_such_pose` })).statusCode).toBe(400);
  });
});
