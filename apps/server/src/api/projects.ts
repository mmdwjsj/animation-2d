import {
  createProjectRequestSchema,
  setMaterialEnabledRequestSchema,
  updateProjectRequestSchema,
} from '@animation/shared';
import type { FastifyInstance } from 'fastify';
import { errors } from '../errors';
import type { AvailabilityService } from '../services/availabilityService';
import { mimeFromPath, type LibraryService } from '../services/libraryService';
import type { MaterialService } from '../services/materialService';
import type { ProjectService } from '../services/projectService';
import type { StageService } from '../services/stageService';
import { parseOrThrow } from '../utils/parse';

export interface ProjectRouteDeps {
  projects: ProjectService;
  stage: StageService;
  material: MaterialService;
  availability: AvailabilityService;
  library: LibraryService;
}

/** 项目、素材清单、舞台与可用性（PRD 8 / 9.3 / 10.1 / 12.5）。 */
export function registerProjectRoutes(app: FastifyInstance, deps: ProjectRouteDeps): void {
  const { projects, stage, material, availability, library } = deps;

  app.get('/api/projects', async () => ({ projects: projects.listProjects() }));

  app.post('/api/projects', async (request, reply) => {
    const body = parseOrThrow(createProjectRequestSchema, request.body ?? {}, '项目数据不合法');
    const project = projects.createProject(body);
    return reply.code(201).send({ project });
  });

  app.get<{ Params: { projectId: string } }>('/api/projects/:projectId', async (request) => ({
    project: projects.getProject(request.params.projectId),
  }));

  app.patch<{ Params: { projectId: string } }>('/api/projects/:projectId', async (request) => {
    const body = parseOrThrow(updateProjectRequestSchema, request.body ?? {}, '项目数据不合法');
    return { project: projects.updateProject(request.params.projectId, body) };
  });

  app.delete<{ Params: { projectId: string } }>(
    '/api/projects/:projectId',
    async (request, reply) => {
      projects.deleteProject(request.params.projectId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { projectId: string; groupId: string } }>(
    '/api/projects/:projectId/groups/:groupId',
    async (request) => ({
      project: projects.linkGroup(request.params.projectId, request.params.groupId),
    }),
  );

  app.delete<{ Params: { projectId: string; groupId: string } }>(
    '/api/projects/:projectId/groups/:groupId',
    async (request) => ({
      project: projects.unlinkGroup(request.params.projectId, request.params.groupId),
    }),
  );

  // ─── 素材清单 ───
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/materials',
    async (request) => ({ data: projects.listMaterials(request.params.projectId) }),
  );

  app.patch<{ Params: { projectId: string; assetId: string } }>(
    '/api/projects/:projectId/materials/:assetId',
    async (request) => {
      const body = parseOrThrow(setMaterialEnabledRequestSchema, request.body ?? {}, '素材启用参数不合法');
      return {
        data: projects.setMaterialEnabled(request.params.projectId, request.params.assetId, body.enabled),
      };
    },
  );

  // ─── 舞台与解析视图 ───
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/stage',
    async (request) => ({ data: stage.getStage(request.params.projectId) }),
  );

  app.put<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/stage',
    async (request) => ({ data: stage.saveStage(request.params.projectId, request.body) }),
  );

  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/resolved',
    async (request) => ({ data: stage.resolved(request.params.projectId) }),
  );

  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/availability',
    async (request) => ({ data: availability.check(request.params.projectId) }),
  );

  /**
   * 项目解析后的素材文件：按项目版本策略（fixed / latest）指向当前应显示的
   * 已发布版本文件；版本发布后 URL 不变，因此禁用缓存避免读到旧版本。
   */
  app.get<{ Params: { projectId: string; assetId: string; '*': string } }>(
    '/api/projects/:projectId/assets/:assetId/files/*',
    async (request, reply) => {
      const wildcard = request.params['*'];
      if (!wildcard || wildcard.length === 0) throw errors.validation('素材文件路径不能为空。');
      const ref = `files/${wildcard}`;
      const resolved = material.resolveProject(request.params.projectId);
      const version = resolved.versions[request.params.assetId];
      if (!version) {
        throw errors.versionUnresolved('素材在当前项目中未解析到已发布版本。');
      }
      let buffer: Buffer;
      try {
        buffer = library.readVersionFileBuffer(request.params.assetId, version.versionNumber, ref);
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AppError' && (cause as { statusCode?: number }).statusCode === 404) {
          throw errors.notFound('已发布版本中不存在该文件。');
        }
        throw cause;
      }
      return reply
        .type(mimeFromPath(ref))
        .header('Cache-Control', 'no-store')
        .header('Content-Length', String(buffer.length))
        .send(buffer);
    },
  );
}
