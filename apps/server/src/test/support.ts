import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import {
  characterAssetSchema,
  imageProfileSchema,
  propAssetSchema,
  rigProfileSchema,
  sceneAssetSchema,
  type AssetDetail,
  type AssetGroupSummary,
  type AssetKind,
  type AssetRecord,
  type CharacterAsset,
  type Project,
  type ProjectLanguage,
  type PropAsset,
  type SceneAsset,
} from '@animation/shared';
import { buildApp, type BuildAppOptions } from '../app';

/** 服务端集成测试的公共夹具：临时数据目录 + Fastify inject 封装 + 素材 / 项目构造器。 */

export interface TestContext {
  app: FastifyInstance;
  dataDir: string;
  close(): Promise<void>;
}

export async function createTestContext(
  options: Omit<BuildAppOptions, 'dataDir'> = {},
): Promise<TestContext> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'animation-server-test-'));
  const app = await buildApp({ dataDir, ...options });
  await app.ready();
  return {
    app,
    dataDir,
    async close() {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
  headers: Record<string, unknown>;
  raw: Buffer;
}

export async function api<T = unknown>(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<ApiResult<T>> {
  const response: LightMyRequestResponse = await app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload: payload as InjectOptions['payload'] } : {}),
  });
  const contentType = String(response.headers['content-type'] ?? '');
  let body = undefined as T;
  if (response.body.length > 0 && contentType.includes('application/json')) {
    body = response.json() as T;
  }
  return { status: response.statusCode, body, headers: response.headers, raw: response.rawPayload };
}

/** 提取统一错误结构 `{ error: { code, message } }` 中的 code / message。 */
export function errorOf(body: unknown): { code: string; message: string } {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as { error?: { code?: string; message?: string } }).error;
    return { code: error?.code ?? '', message: error?.message ?? '' };
  }
  return { code: '', message: '' };
}

function shade(text: string): string {
  let value = 0;
  for (const char of text) value = (value * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** 生成可被 validateImage 识别的最小 SVG 上传载荷；颜色由文件名确定，保证同资产内文件内容不同。 */
export function svgUpload(
  name: string,
  width = 100,
  height = 200,
  color?: string,
): { filename: string; base64: string } {
  const fill = color ?? shade(name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;
  return { filename: `${name}.svg`, base64: Buffer.from(svg, 'utf8').toString('base64') };
}

export async function uploadFile(
  app: FastifyInstance,
  assetId: string,
  name: string,
  width = 100,
  height = 200,
): Promise<{ path: string; size: number; mime: string; width?: number; height?: number }> {
  const res = await api<{ data: { path: string; size: number; mime: string; width?: number; height?: number } }>(
    app,
    'POST',
    `/api/library/assets/${assetId}/files`,
    svgUpload(name, width, height),
  );
  if (res.status !== 201) {
    throw new Error(`上传素材文件失败：${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

export async function createGroup(
  app: FastifyInstance,
  name = '测试素材组',
  description = '',
): Promise<AssetGroupSummary> {
  const res = await api<{ group: AssetGroupSummary }>(app, 'POST', '/api/library/groups', { name, description });
  if (res.status !== 201) throw new Error(`创建素材组失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.group;
}

export async function createAsset(
  app: FastifyInstance,
  kind: AssetKind,
  name: string,
  groupId: string,
): Promise<AssetDetail> {
  const res = await api<{ data: AssetDetail }>(app, 'POST', '/api/library/assets', { kind, name, groupId });
  if (res.status !== 201) throw new Error(`创建素材失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export async function saveDescriptor(
  app: FastifyInstance,
  assetId: string,
  descriptor: unknown,
): Promise<AssetDetail> {
  const res = await api<{ data: AssetDetail }>(app, 'PUT', `/api/library/assets/${assetId}/descriptor`, {
    descriptor,
  });
  if (res.status !== 200) throw new Error(`保存描述符失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export async function publishAsset(
  app: FastifyInstance,
  assetId: string,
  note = '',
): Promise<{ record: AssetRecord; unchanged: boolean }> {
  const res = await api<{ data: { record: AssetRecord; unchanged: boolean } }>(
    app,
    'POST',
    `/api/library/assets/${assetId}/publish`,
    note ? { note } : {},
  );
  if (res.status !== 200) throw new Error(`发布素材失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export async function getAssetDetail(app: FastifyInstance, assetId: string): Promise<AssetDetail> {
  const res = await api<{ data: AssetDetail }>(app, 'GET', `/api/library/assets/${assetId}`);
  if (res.status !== 200) throw new Error(`读取素材失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

// ───────────────────────────── 人物素材夹具 ─────────────────────────────

export interface CharacterFiles {
  standing: string;
  sitting: string;
  mouthClosed: string;
  mouthOpen: string;
  walk1: string;
  walk2: string;
  rigBody: string;
  rigArm: string;
}

/** 双模式人物描述符：图片模式（姿态 + 嘴型图 + 序列 + 交互适配）+ 骨骼模式（骨骼 / 图层 / 姿态 / 动作 / 适配）。 */
export function buildCharacterDescriptor(input: {
  assetId: string;
  groupId: string;
  name: string;
  files: CharacterFiles;
  description?: string;
  defaultAnimationMode?: 'image' | 'rig';
}): CharacterAsset {
  const { assetId, groupId, name, files } = input;
  const now = new Date().toISOString();
  const image = imageProfileSchema.parse({
    mouthType: 'overlay',
    defaultPoseId: 'standing',
    poses: [
      {
        poseId: 'standing',
        name: '站立',
        categoryId: 'standing',
        enabled: true,
        sortOrder: 0,
        image: files.standing,
        width: 100,
        height: 200,
        anchorX: 50,
        anchorY: 200,
        anchorLabel: '已校准',
        mouthImages: { closed: files.mouthClosed, open_large: files.mouthOpen },
        semantics: ['idle'],
      },
      {
        poseId: 'sitting',
        name: '坐下',
        categoryId: 'sitting',
        enabled: true,
        sortOrder: 1,
        image: files.sitting,
        width: 100,
        height: 200,
        anchorX: 50,
        anchorY: 200,
        anchorLabel: '已校准',
        semantics: ['sit_down'],
      },
    ],
    sequences: [
      {
        sequenceId: 'walk',
        name: '行走',
        enabled: true,
        sortOrder: 0,
        frames: [{ image: files.walk1, duration: 100 }, { image: files.walk2 }],
        loopMode: 'loop',
        defaultPoseId: 'standing',
        endPoseId: 'standing',
        width: 100,
        height: 200,
        anchorX: 50,
        anchorY: 200,
        anchorLabel: '已校准',
        semantics: ['walk'],
      },
    ],
    adaptations: [
      {
        adaptationId: 'sit-image',
        name: '椅子坐姿',
        anchorRole: 'seat_center',
        mode: 'image',
        poseId: 'sitting',
        sequenceId: null,
        contactX: 0.5,
        contactY: 0.5,
        offsetX: 0,
        offsetY: 0,
        rotation: 0,
        scaleMultiplier: 1,
        zRelation: 'front',
        semantics: ['sit_down'],
      },
    ],
  });
  const rig = rigProfileSchema.parse({
    base: { width: 600, height: 1000, anchorX: 300, anchorY: 1000 },
    defaultPoseId: 'rig-stand',
    bones: [
      { boneId: 'root', name: '根骨骼', parentId: null, x: 300, y: 1000 },
      { boneId: 'arm', name: '手臂', parentId: 'root', x: 0, y: -260, rotation: 0 },
    ],
    layers: [
      {
        layerId: 'layer-body',
        name: '身体',
        file: files.rigBody,
        width: 600,
        height: 1000,
        x: 300,
        y: 500,
        boneId: 'root',
        zIndex: 0,
        visible: true,
        role: 'body',
      },
      {
        layerId: 'layer-arm',
        name: '手臂',
        file: files.rigArm,
        width: 100,
        height: 300,
        x: 0,
        y: 0,
        boneId: 'arm',
        zIndex: 2,
        visible: true,
        role: 'arm',
      },
    ],
    poses: [
      {
        poseId: 'rig-stand',
        name: '骨骼站姿',
        categoryId: 'standing',
        enabled: true,
        sortOrder: 0,
        overrides: [{ boneId: 'arm', rotation: 10 }],
        layerVisibility: { 'layer-body': true, 'layer-arm': true },
        semantics: ['idle'],
      },
    ],
    motions: [
      {
        motionId: 'wave',
        name: '挥手',
        enabled: true,
        sortOrder: 0,
        durationFrames: 30,
        loop: false,
        startPoseId: 'rig-stand',
        endPoseId: 'rig-stand',
        keyframes: [
          { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
          { frame: 15, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 45, easing: 'easeInOut' },
          { frame: 30, targetType: 'layer', targetId: 'layer-arm', property: 'opacity', value: 1, easing: 'linear' },
        ],
        semantics: ['wave'],
      },
    ],
    adaptations: [
      {
        adaptationId: 'sit-rig',
        name: '骨骼坐姿',
        anchorRole: 'seat_center',
        mode: 'rig',
        poseId: 'rig-stand',
        sequenceId: null,
        contactX: 0.5,
        contactY: 0.8,
        offsetX: 0,
        offsetY: 0,
        rotation: 0,
        scaleMultiplier: 1,
        zRelation: 'front',
        semantics: ['sit_down'],
      },
    ],
  });
  return characterAssetSchema.parse({
    assetId,
    kind: 'character',
    groupId,
    name,
    description: input.description ?? '',
    tags: ['主角'],
    defaultAnimationMode: input.defaultAnimationMode ?? 'image',
    cover: files.standing,
    image,
    rig,
    createdAt: now,
    updatedAt: now,
  });
}

export interface CharacterFixture {
  assetId: string;
  groupId: string;
  name: string;
  files: CharacterFiles;
  descriptor: CharacterAsset;
  detail: AssetDetail;
}

export async function createCharacterFixture(
  app: FastifyInstance,
  groupId: string,
  name: string,
  options: { publish?: boolean; defaultAnimationMode?: 'image' | 'rig' } = {},
): Promise<CharacterFixture> {
  const created = await createAsset(app, 'character', name, groupId);
  const assetId = created.record.assetId;
  const files: CharacterFiles = {
    standing: (await uploadFile(app, assetId, 'stand', 100, 200)).path,
    sitting: (await uploadFile(app, assetId, 'sit', 100, 200)).path,
    mouthClosed: (await uploadFile(app, assetId, 'mouth-closed', 100, 40)).path,
    mouthOpen: (await uploadFile(app, assetId, 'mouth-open', 100, 40)).path,
    walk1: (await uploadFile(app, assetId, 'walk1', 100, 200)).path,
    walk2: (await uploadFile(app, assetId, 'walk2', 100, 200)).path,
    rigBody: (await uploadFile(app, assetId, 'rig-body', 600, 1000)).path,
    rigArm: (await uploadFile(app, assetId, 'rig-arm', 100, 300)).path,
  };
  const descriptor = buildCharacterDescriptor({
    assetId,
    groupId,
    name,
    files,
    ...(options.defaultAnimationMode ? { defaultAnimationMode: options.defaultAnimationMode } : {}),
  });
  await saveDescriptor(app, assetId, descriptor);
  if (options.publish !== false) await publishAsset(app, assetId, '初始发布');
  return { assetId, groupId, name, files, descriptor, detail: await getAssetDetail(app, assetId) };
}

// ───────────────────────────── 道具 / 场景素材夹具 ─────────────────────────────

export interface PropFixture {
  assetId: string;
  groupId: string;
  name: string;
  descriptor: PropAsset;
  detail: AssetDetail;
}

export async function createPropFixture(
  app: FastifyInstance,
  groupId: string,
  name: string,
  options: { publish?: boolean } = {},
): Promise<PropFixture> {
  const created = await createAsset(app, 'prop', name, groupId);
  const assetId = created.record.assetId;
  const image = await uploadFile(app, assetId, 'prop-main', 200, 100);
  const back = await uploadFile(app, assetId, 'prop-back', 200, 100);
  const front = await uploadFile(app, assetId, 'prop-front', 200, 100);
  const now = new Date().toISOString();
  const descriptor = propAssetSchema.parse({
    assetId,
    kind: 'prop',
    groupId,
    name,
    description: '家具',
    tags: ['椅子'],
    category: '家具',
    image: { file: image.path, width: 200, height: 100 },
    cover: image.path,
    anchorX: 0.5,
    anchorY: 1,
    defaultWidth: 260,
    defaultHeight: 160,
    anchors: [{ anchorId: 'seat', role: 'seat_center', name: '座面中心', x: 0.5, y: 0.4, rotation: 0 }],
    occlusion: { back: back.path, front: front.path },
    createdAt: now,
    updatedAt: now,
  });
  await saveDescriptor(app, assetId, descriptor);
  if (options.publish !== false) await publishAsset(app, assetId, '初始发布');
  return { assetId, groupId, name, descriptor, detail: await getAssetDetail(app, assetId) };
}

export interface SceneFixture {
  assetId: string;
  groupId: string;
  name: string;
  descriptor: SceneAsset;
  detail: AssetDetail;
}

export async function createSceneFixture(
  app: FastifyInstance,
  groupId: string,
  name: string,
  options: { publish?: boolean } = {},
): Promise<SceneFixture> {
  const created = await createAsset(app, 'scene', name, groupId);
  const assetId = created.record.assetId;
  const bg = await uploadFile(app, assetId, 'bg', 1080, 1920);
  const now = new Date().toISOString();
  const descriptor = sceneAssetSchema.parse({
    assetId,
    kind: 'scene',
    groupId,
    name,
    description: '场景背景',
    tags: [],
    background: { file: bg.path, width: 1080, height: 1920 },
    cover: bg.path,
    createdAt: now,
    updatedAt: now,
  });
  await saveDescriptor(app, assetId, descriptor);
  if (options.publish !== false) await publishAsset(app, assetId, '初始发布');
  return { assetId, groupId, name, descriptor, detail: await getAssetDetail(app, assetId) };
}

// ───────────────────────────── 项目夹具 ─────────────────────────────

export async function createProject(
  app: FastifyInstance,
  name = '测试项目',
  options: { language?: ProjectLanguage; assetVersionPolicy?: 'fixed' | 'latest' } = {},
): Promise<Project> {
  const res = await api<{ project: Project }>(app, 'POST', '/api/projects', { name, ...options });
  if (res.status !== 201) throw new Error(`创建项目失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.project;
}

export async function linkGroup(app: FastifyInstance, projectId: string, groupId: string): Promise<Project> {
  const res = await api<{ project: Project }>(app, 'POST', `/api/projects/${projectId}/groups/${groupId}`);
  if (res.status !== 200) throw new Error(`关联素材组失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.project;
}

/** 轮询直到条件满足；超时抛错，避免测试无限挂起。 */
export async function waitFor<T>(
  probe: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 8000,
  intervalMs = 25,
): Promise<T> {
  const started = Date.now();
  let last = await probe();
  while (!predicate(last)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`等待条件超时：${JSON.stringify(last).slice(0, 300)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    last = await probe();
  }
  return last;
}
