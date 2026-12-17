import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  sceneAddPropRequestSchema,
  sceneCreateRequestSchema,
  sceneDeleteFileRequestSchema,
} from '@animation/shared';
import type { SceneEditorService } from '../services/sceneEditorService';
import { errors } from '../errors';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

/** V1.2 阶段三：场景素材编辑器 API（PRD 7.1 - 7.4）。 */
export function registerSceneEditorRoutes(app: FastifyInstance, editor: SceneEditorService): void {
  app.post('/api/library/scenes', async (request) => ({
    data: editor.createScene(sceneCreateRequestSchema.parse(request.body)),
  }));

  app.get<{ Params: { id: string } }>('/api/library/scenes/:id/editor', async (request) => ({
    data: editor.getState(request.params.id),
  }));

  app.put<{ Params: { id: string } }>(
    '/api/library/scenes/:id/editor',
    async (request) => ({ data: editor.saveDescriptor(request.params.id, request.body) }),
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/scenes/:id/files',
    async (request) => ({ data: editor.uploadFile(request.params.id, request.body) }),
  );

  app.delete<{ Params: { id: string }; Querystring: { target?: string; propId?: string } }>(
    '/api/library/scenes/:id/files',
    async (request) => {
      const parsed = sceneDeleteFileRequestSchema.safeParse({
        target: request.query.target,
        ...(request.query.propId ? { propId: request.query.propId } : {}),
      });
      if (!parsed.success) throw errors.validation('删除参数不合法。');
      return { data: editor.deleteFile(request.params.id, parsed.data) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/scenes/:id/props',
    async (request) => {
      const body = sceneAddPropRequestSchema.parse(request.body);
      return { data: editor.addPropFromLibrary(request.params.id, body.assetId, body.name) };
    },
  );

  /** 场景图片访问：必须命中描述符白名单，白名单外一律 404。 */
  app.get<{ Params: { id: string; '*': string } }>(
    '/api/library/scenes/:id/asset/*',
    async (request, reply) => {
      const relative = request.params['*'];
      if (!relative || /\\/.test(relative)) throw errors.assetNotFound('素材文件不存在。');
      const absolute = editor.resolveSceneFile(request.params.id, relative);
      if (!absolute) throw errors.assetNotFound('场景文件不存在或未被场景描述文件声明。');
      const extension = relative.split('.').pop()?.toLowerCase() ?? '';
      const mime = MIME_BY_EXTENSION[extension];
      if (!mime) throw errors.assetNotFound('不支持的素材文件类型。');
      return reply
        .type(mime)
        .header('Cache-Control', 'no-cache')
        .send(readFileSync(absolute));
    },
  );
}
