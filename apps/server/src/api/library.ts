import type { FastifyInstance } from 'fastify';
import {
  assetCopyRequestSchema,
  assetCreateRequestSchema,
  assetKindSchema,
  assetUpdateRequestSchema,
  type AssetSourceType,
} from '@animation/shared';
import { z } from 'zod';
import type { AssetLibraryService } from '../services/assetLibraryService';
import type { AssetMigrationService } from '../services/assetMigrationService';
import type { LibraryCharacterCatalog } from '../services/libraryCharacterCatalog';
import { errors } from '../errors';

const projectIdSchema = z.string().uuid();
const assetIdSchema = z.string().min(1).max(80);
const copyBodySchema = assetCopyRequestSchema.extend({
  fromProjectId: projectIdSchema.optional(),
});

/**
 * V1.2 阶段一素材库 API。
 * 与 V1.0 /api/assets 完全并存：旧路由一个不改，避免破坏剧本解析、预览与导出。
 */
export function registerLibraryRoutes(
  app: FastifyInstance,
  library: AssetLibraryService,
  migration: AssetMigrationService,
  libraryCharacters?: LibraryCharacterCatalog,
): void {
  app.get<{ Querystring: { kind?: string } }>('/api/library/global', async (request) => {
    const kind = parseKind(request.query.kind);
    return { data: library.listGlobal(kind) };
  });

  app.get<{ Params: { projectId: string }; Querystring: { kind?: string } }>(
    '/api/library/projects/:projectId',
    async (request) => ({
      data: library.listProject(parseProjectId(request.params.projectId), parseKind(request.query.kind)),
    }),
  );

  app.get('/api/library/status', async () => ({ data: library.status() }));

  /** V1.2.2：主画布可用的素材库人物（完整图片模式）姿态目录，按真实描述符投影。 */
  app.get<{ Querystring: { projectId?: string } }>(
    '/api/library/render-characters',
    async (request) => ({
      data: libraryCharacters?.list(request.query.projectId) ?? [],
    }),
  );

  app.get<{ Params: { projectId: string } }>(
    '/api/library/references/:projectId',
    async (request) => {
      const snapshot = library.readReferences(parseProjectId(request.params.projectId));
      return {
        data: {
          references: snapshot.references,
          unknownCount: snapshot.unknownCount,
        },
      };
    },
  );

  /** 哪些项目用了该素材：删除保护与主动更新版本都依赖它。 */
  app.get<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId/usages',
    async (request) => ({ data: library.findUsages(parseAssetId(request.params.assetId)) }),
  );

  /** 手动触发迁移（幂等）；已完成时返回已有迁移报告，不重复备份。 */
  app.post('/api/library/migrate', async () => {
    return { data: migration.migrateIfNeeded() };
  });

  app.post('/api/library/global', async (request) => {
    const input = assetCreateRequestSchema.parse(request.body);
    return { data: library.create({ sourceType: 'global' }, input) };
  });

  app.post<{ Params: { projectId: string } }>(
    '/api/library/projects/:projectId/assets',
    async (request) => {
      const projectId = parseProjectId(request.params.projectId);
      const input = assetCreateRequestSchema.parse(request.body);
      return { data: library.create({ sourceType: 'project', projectId }, input) };
    },
  );

  app.post<{ Params: { assetId: string } }>(
    '/api/library/assets/:assetId/copy',
    async (request) => {
      const assetId = parseAssetId(request.params.assetId);
      const body = copyBodySchema.parse(request.body);
      if (body.target === 'project' && !body.projectId) {
        throw errors.validation('复制到项目素材库时必须指定项目 ID。');
      }
      const from: { sourceType: AssetSourceType; projectId?: string } = body.fromProjectId
        ? { sourceType: 'project', projectId: body.fromProjectId }
        : { sourceType: 'global' };
      return {
        data: library.copy(from, assetId, {
          sourceType: body.target,
          projectId: body.projectId,
          name: body.name,
          ...(body.groupId ? { groupId: body.groupId } : {}),
        }),
      };
    },
  );

  app.put<{ Params: { assetId: string } }>('/api/library/global/:assetId', async (request) => ({
    data: library.update(
      { sourceType: 'global' },
      parseAssetId(request.params.assetId),
      assetUpdateRequestSchema.parse(request.body),
    ),
  }));

  app.put<{ Params: { projectId: string; assetId: string } }>(
    '/api/library/projects/:projectId/assets/:assetId',
    async (request) => ({
      data: library.update(
        { sourceType: 'project', projectId: parseProjectId(request.params.projectId) },
        parseAssetId(request.params.assetId),
        assetUpdateRequestSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { assetId: string } }>('/api/library/global/:assetId', async (request) => {
    library.delete({ sourceType: 'global' }, parseAssetId(request.params.assetId));
    return { data: { deleted: true } };
  });

  app.delete<{ Params: { projectId: string; assetId: string } }>(
    '/api/library/projects/:projectId/assets/:assetId',
    async (request) => {
      library.delete(
        { sourceType: 'project', projectId: parseProjectId(request.params.projectId) },
        parseAssetId(request.params.assetId),
      );
      return { data: { deleted: true } };
    },
  );
}

function parseKind(value: string | undefined) {
  if (value === undefined) return undefined;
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
