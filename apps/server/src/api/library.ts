import {
  assetKindSchema,
  assetGroupImportRequestSchema,
  copyAssetGroupRequestSchema,
  createAssetGroupRequestSchema,
  createAssetRequestSchema,
  publishAssetRequestSchema,
  saveAssetRequestSchema,
  updateAssetGroupRequestSchema,
  uploadAssetFileRequestSchema,
  type AssetGroupImportResult,
  type AssetKind,
  type GroupZipTransfer,
} from '@animation/shared';
import type { FastifyInstance } from 'fastify';
import { errors } from '../errors';
import { mimeFromPath, type LibraryService } from '../services/libraryService';
import type { GroupZipService } from '../services/groupZipService';
import { parseOrThrow } from '../utils/parse';

function draftFileRef(wildcard: string | undefined): string {
  if (!wildcard || wildcard.length === 0) throw errors.validation('素材文件路径不能为空。');
  return `files/${wildcard}`;
}

/** 素材组、素材库与工作副本文件（PRD 9.1 / 9.2 / 10 / 13）。 */
export function registerLibraryRoutes(
  app: FastifyInstance,
  library: LibraryService,
  groupZip: GroupZipService,
): void {
  // ─── 素材组 ───
  app.get('/api/library/groups', async () => ({ groups: library.listGroups() }));

  app.post('/api/library/groups', async (request, reply) => {
    const body = parseOrThrow(createAssetGroupRequestSchema, request.body ?? {}, '素材组数据不合法');
    const group = library.createGroup(body);
    return reply.code(201).send({ group });
  });

  app.patch<{ Params: { groupId: string } }>(
    '/api/library/groups/:groupId',
    async (request) => {
      const body = parseOrThrow(updateAssetGroupRequestSchema, request.body ?? {}, '素材组数据不合法');
      return { group: library.updateGroup(request.params.groupId, body) };
    },
  );

  app.delete<{ Params: { groupId: string } }>(
    '/api/library/groups/:groupId',
    async (request, reply) => {
      library.deleteGroup(request.params.groupId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { groupId: string } }>(
    '/api/library/groups/:groupId/copy',
    async (request, reply) => {
      const body = parseOrThrow(copyAssetGroupRequestSchema, request.body ?? {}, '复制素材组参数不合法');
      const group = library.copyGroup(request.params.groupId, body);
      return reply.code(201).send({ group });
    },
  );

  app.get<{ Params: { groupId: string } }>(
    '/api/library/groups/:groupId/export',
    async (request): Promise<{ data: GroupZipTransfer }> => {
      return { data: groupZip.exportGroup(request.params.groupId) };
    },
  );

  app.post('/api/library/groups/import', async (request, reply) => {
    const body = parseOrThrow(assetGroupImportRequestSchema, request.body ?? {}, '导入参数不合法');
    const data: AssetGroupImportResult = groupZip.importGroup(body);
    return reply.code(201).send({ data });
  });

  // ─── 素材 ───
  app.get<{ Querystring: { kind?: string; groupId?: string } }>(
    '/api/library/assets',
    async (request) => {
      let kind: AssetKind | undefined;
      if (request.query.kind !== undefined && request.query.kind !== '') {
        const parsed = assetKindSchema.safeParse(request.query.kind);
        if (!parsed.success) throw errors.validation('素材类型参数不合法。');
        kind = parsed.data;
      }
      const groupId =
        request.query.groupId !== undefined && request.query.groupId !== ''
          ? request.query.groupId
          : undefined;
      return { assets: library.listAssets({ ...(kind ? { kind } : {}), ...(groupId ? { groupId } : {}) }) };
    },
  );

  app.post('/api/library/assets', async (request, reply) => {
    const body = parseOrThrow(createAssetRequestSchema, request.body ?? {}, '素材数据不合法');
    const detail = library.createAsset(body);
    return reply.code(201).send({ data: detail });
  });

  app.get<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId',
    async (request) => ({ data: library.getDetail(request.params.assetId) }),
  );

  app.put<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId/descriptor',
    async (request) => {
      const body = parseOrThrow(saveAssetRequestSchema, request.body ?? {}, '素材描述符请求不合法');
      return { data: library.saveDescriptor(request.params.assetId, body.descriptor) };
    },
  );

  app.post<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId/files',
    async (request, reply) => {
      const body = parseOrThrow(uploadAssetFileRequestSchema, request.body ?? {}, '文件上传请求不合法');
      const uploaded = library.uploadFile(request.params.assetId, body);
      return reply.code(201).send({ data: uploaded });
    },
  );

  app.post<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId/publish',
    async (request) => {
      const body = parseOrThrow(publishAssetRequestSchema, request.body ?? {}, '发布请求不合法');
      return { data: library.publishAsset(request.params.assetId, body.note ?? '') };
    },
  );

  app.delete<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId',
    async (request, reply) => {
      library.deleteAsset(request.params.assetId);
      return reply.code(204).send();
    },
  );

  /** 工作副本文件：未发布内容随时可能被编辑替换，禁用缓存。 */
  app.get<{ Params: { assetId: string; '*': string } }>(
    '/api/library/assets/:assetId/files/*',
    async (request, reply) => {
      const ref = draftFileRef(request.params['*']);
      const buffer = library.readDraftFileBuffer(request.params.assetId, ref);
      return reply
        .type(mimeFromPath(ref))
        .header('Cache-Control', 'no-store')
        .header('Content-Length', String(buffer.length))
        .send(buffer);
    },
  );

  /** 已发布版本的不可变文件：按版本号读取，内容永久不变。 */
  app.get<{ Params: { assetId: string; versionNumber: string; '*': string } }>(
    '/api/library/assets/:assetId/versions/:versionNumber/files/*',
    async (request, reply) => {
      const versionNumber = Number(request.params.versionNumber);
      if (!Number.isInteger(versionNumber) || versionNumber <= 0) {
        throw errors.validation('素材版本号不合法。');
      }
      const ref = draftFileRef(request.params['*']);
      try {
        const buffer = library.readVersionFileBuffer(request.params.assetId, versionNumber, ref);
        return reply
          .type(mimeFromPath(ref))
          .header('Cache-Control', 'public, max-age=31536000, immutable')
          .header('Content-Length', String(buffer.length))
          .send(buffer);
      } catch (cause) {
        const statusCode = cause instanceof Error && cause.name === 'AppError' ? (cause as { statusCode?: number }).statusCode : undefined;
        if (statusCode === 404 || statusCode === 409) {
          throw errors.notFound('已发布版本中不存在该文件。');
        }
        throw cause;
      }
    },
  );
}
