import type { FastifyInstance } from 'fastify';
import {
  assetGroupCopyRequestSchema,
  assetGroupCreateRequestSchema,
  assetGroupUpdateRequestSchema,
  assetKindSchema,
  groupIdSchema,
} from '@animation/shared';
import { z } from 'zod';
import { errors } from '../errors';
import type { AssetGroupService } from '../services/assetGroupService';

const projectIdSchema = z.string().uuid();

/** V1.2.2：素材组管理与项目关联 API（PRD 9 / 23 / 24）。 */
export function registerAssetGroupRoutes(app: FastifyInstance, groups: AssetGroupService): void {
  app.get('/api/asset-groups', async () => ({ data: groups.summaries() }));

  app.post('/api/asset-groups', async (request, reply) => {
    const created = groups.create(assetGroupCreateRequestSchema.parse(request.body));
    return reply.code(201).send({ data: groups.summaries().find((item) => item.groupId === created.groupId) });
  });

  app.put<{ Params: { groupId: string } }>('/api/asset-groups/:groupId', async (request) => ({
    data: groups.update(parseGroupId(request.params.groupId), assetGroupUpdateRequestSchema.parse(request.body)),
  }));

  app.delete<{ Params: { groupId: string } }>('/api/asset-groups/:groupId', async (request) => ({
    data: groups.deleteGroup(parseGroupId(request.params.groupId)),
  }));

  app.post<{ Params: { groupId: string } }>('/api/asset-groups/:groupId/copy', async (request) => {
    const body = assetGroupCopyRequestSchema.parse(request.body ?? {});
    return { data: groups.copyGroup(parseGroupId(request.params.groupId), body.name) };
  });

  app.get<{ Params: { groupId: string }; Querystring: { kind?: string } }>(
    '/api/asset-groups/:groupId/assets',
    async (request) => {
      const kind = request.query.kind === undefined ? undefined : parseKind(request.query.kind);
      return { data: groups.groupAssets(parseGroupId(request.params.groupId), kind) };
    },
  );

  /** 共享素材编辑前的影响范围：所属组 + 引用项目数量与名称。 */
  app.get<{ Params: { assetId: string } }>(
    '/api/asset-groups/assets/:assetId/impact',
    async (request) => ({ data: groups.assetImpact(parseAssetId(request.params.assetId)) }),
  );

  /** 手动触发迁移（幂等）；已完成时返回既有报告，不重复备份。 */
  app.get('/api/asset-groups/migration', async () => ({ data: groups.ensureMigration() }));

  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/asset-groups',
    async (request) => ({ data: groups.projectGroupResponse(parseProjectId(request.params.projectId)) }),
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/asset-groups',
    async (request) => {
      const groupId = parseGroupId(
        z.object({ groupId: groupIdSchema }).parse(request.body).groupId,
      );
      groups.linkProject(parseProjectId(request.params.projectId), groupId);
      return { data: groups.projectGroupResponse(request.params.projectId) };
    },
  );

  app.delete<{ Params: { projectId: string; groupId: string } }>(
    '/api/projects/:projectId/asset-groups/:groupId',
    async (request) => {
      groups.unlinkProject(parseProjectId(request.params.projectId), parseGroupId(request.params.groupId));
      return { data: groups.projectGroupResponse(request.params.projectId) };
    },
  );
}

function parseGroupId(value: string): string {
  const parsed = groupIdSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('素材组 ID 格式不正确。');
  return parsed.data;
}

function parseProjectId(value: string): string {
  const parsed = projectIdSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('项目 ID 格式不正确。');
  return parsed.data;
}

function parseAssetId(value: string): string {
  if (!/^[\p{L}\p{N}\p{M}_-]{1,80}$/u.test(value)) throw errors.validation('素材 ID 格式不正确。');
  return value;
}

function parseKind(value: string): ReturnType<typeof assetKindSchema.parse> {
  const parsed = assetKindSchema.safeParse(value);
  if (!parsed.success) throw errors.validation('素材类型不合法。');
  return parsed.data;
}
