import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  assetKindSchema,
  assetSourceTypeSchema,
  poseIdSchema,
  projectInstanceUpdateSchema,
  projectResourceAddSchema,
  type AssetSourceType,
} from '@animation/shared';
import { z } from 'zod';
import { errors } from '../errors';
import type { AssetLibraryService } from '../services/assetLibraryService';
import type { ProjectInstanceService } from '../services/projectInstanceService';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const projectIdSchema = z.string().uuid();
const assetIdSchema = z.string().min(1).max(80);
const instanceIdSchema = z.string().min(1).max(120);

/** V1.2 阶段六：工作台资源入口、项目实例与版本绑定 API（PRD 11 / 15.3）。 */
export function registerProjectInstanceRoutes(
  app: FastifyInstance,
  instances: ProjectInstanceService,
  library: AssetLibraryService,
): void {
  app.get<{ Params: { projectId: string }; Querystring: { kind?: string } }>(
    '/api/projects/:projectId/resources',
    async (request) => ({
      data: instances.resources(parseProjectId(request.params.projectId), parseKind(request.query.kind)),
    }),
  );

  app.get<{ Params: { projectId: string }; Querystring: { kind?: string } }>(
    '/api/projects/:projectId/instances',
    async (request) => ({
      data: instances.list(
        parseProjectId(request.params.projectId),
        request.query.kind === undefined ? undefined : parseKind(request.query.kind),
      ),
    }),
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/resources',
    async (request) => ({
      data: instances.add(
        parseProjectId(request.params.projectId),
        projectResourceAddSchema.parse(request.body),
      ),
    }),
  );

  app.put<{ Params: { projectId: string; instanceId: string } }>(
    '/api/projects/:projectId/instances/:instanceId',
    async (request) => ({
      data: instances.update(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
        projectInstanceUpdateSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { projectId: string; instanceId: string } }>(
    '/api/projects/:projectId/instances/:instanceId',
    async (request) => ({
      data: instances.remove(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
      ),
    }),
  );

  /** 阶段六：实例固定版本的姿态选择器，工作台按此禁用不可用姿态。 */
  app.get<{ Params: { projectId: string; instanceId: string } }>(
    '/api/projects/:projectId/instances/:instanceId/pose-selector',
    async (request) => ({
      data: instances.poseSelector(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
      ),
    }),
  );

  /** 阶段五：实例切换姿态的锚点换算，逻辑位置取自实例且保持不变。 */
  app.get<{
    Params: { projectId: string; instanceId: string };
    Querystring: { poseId?: string };
  }>('/api/projects/:projectId/instances/:instanceId/pose-placement', async (request) => {
    const poseId = poseIdSchema.safeParse(request.query.poseId);
    if (!poseId.success) throw errors.validation('请提供合法的 poseId 查询参数。');
    return {
      data: instances.posePlacement(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
        poseId.data,
      ),
    };
  });

  /** 主动更新版本：全局素材更新不会自动改变已有项目，只有本接口会。 */
  app.post<{ Params: { projectId: string; instanceId: string } }>(
    '/api/projects/:projectId/instances/:instanceId/version',
    async (request) => ({
      data: instances.updateVersion(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
      ),
    }),
  );

  /** 实例固定版本的真实图片；版本指向旧快照时读到的仍是旧图。 */
  app.get<{ Params: { projectId: string; instanceId: string } }>(
    '/api/projects/:projectId/instances/:instanceId/file',
    async (request, reply) => {
      const absolute = instances.resolveInstanceFile(
        parseProjectId(request.params.projectId),
        parseInstanceId(request.params.instanceId),
      );
      return sendImage(reply, absolute);
    },
  );

  /** 选择器预览：按素材范围与版本号读取真实图片，路径全部经过素材库白名单。 */
  app.get<{
    Params: { assetId: string };
    Querystring: { source?: string; projectId?: string; version?: string };
  }>('/api/library/assets/:assetId/preview', async (request, reply) => {
    const assetId = parseAssetId(request.params.assetId);
    const source = assetSourceTypeSchema.safeParse(request.query.source ?? 'global');
    if (!source.success) throw errors.validation('素材来源不合法。');
    const projectId =
      source.data === 'project' ? parseProjectId(request.query.projectId ?? '') : undefined;
    const version = parseVersion(request.query.version);
    const scope: { sourceType: AssetSourceType; projectId?: string } = {
      sourceType: source.data,
      ...(projectId ? { projectId } : {}),
    };
    const record = library.get(scope, assetId);
    const absolute = library.resolvePreviewFile(scope, assetId, version ?? record.version);
    return sendImage(reply, absolute);
  });
}

function sendImage(reply: FastifyReply, absolute: string | null) {
  // 空白草稿尚未上传图片：返回 204，避免前端发出一堆无意义的 404。
  if (!absolute) return reply.code(204).send();
  const extension = path.extname(absolute).replace(/^\./, '').toLowerCase();
  const mime = MIME_BY_EXTENSION[extension];
  if (!mime) throw errors.assetNotFound('不支持的素材文件类型。');
  return reply
    .type(mime)
    .header('Cache-Control', 'no-cache')
    .send(readFileSync(absolute));
}

function parseKind(value: string | undefined) {
  const parsed = assetKindSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('素材类型不合法。');
  return parsed.data;
}

function parseProjectId(value: string): string {
  const parsed = projectIdSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('项目 ID 格式不正确。');
  return parsed.data;
}

function parseAssetId(value: string): string {
  const parsed = assetIdSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('素材 ID 格式不正确。');
  return parsed.data;
}

function parseInstanceId(value: string): string {
  const parsed = instanceIdSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('实例 ID 格式不正确。');
  return parsed.data;
}

function parseVersion(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = z.coerce.number().int().nonnegative().safeParse(value);
  if (!parsed.success) throw errors.validation('素材版本号不合法。');
  return parsed.data;
}
