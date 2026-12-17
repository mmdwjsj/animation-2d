import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  propCreateRequestSchema,
  propDeleteFileRequestSchema,
  propSyncRequestSchema,
} from '@animation/shared';
import type { PropEditorService } from '../services/propEditorService';
import { errors } from '../errors';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  // V1.0 迁移进来的 svg 道具仍可读取，但新上传只接受 13.2 规定的四种位图格式。
  svg: 'image/svg+xml',
};

/** V1.2 阶段四：道具素材编辑器 API（PRD 8 / 10.1 / 15.2）。 */
export function registerPropEditorRoutes(app: FastifyInstance, editor: PropEditorService): void {
  app.post('/api/library/props', async (request) => ({
    data: editor.createProp(propCreateRequestSchema.parse(request.body)),
  }));

  app.get<{ Params: { id: string } }>('/api/library/props/:id/editor', async (request) => ({
    data: editor.getState(request.params.id),
  }));

  app.put<{ Params: { id: string } }>(
    '/api/library/props/:id/editor',
    async (request) => ({ data: editor.saveDescriptor(request.params.id, request.body) }),
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/props/:id/files',
    async (request) => ({ data: editor.uploadFile(request.params.id, request.body) }),
  );

  app.delete<{ Params: { id: string }; Querystring: { target?: string } }>(
    '/api/library/props/:id/files',
    async (request) => {
      const parsed = propDeleteFileRequestSchema.safeParse({ target: request.query.target });
      if (!parsed.success) throw errors.validation('删除参数不合法。');
      return { data: editor.deleteFile(request.params.id, parsed.data.target) };
    },
  );

  /** 跨场景复用关系：哪些场景用了该道具、固定了哪个版本。 */
  app.get<{ Params: { id: string } }>(
    '/api/library/props/:id/usages',
    async (request) => ({ data: editor.listUsages(request.params.id) }),
  );

  /** 主动应用新版本到已引用场景，绝不自动覆盖。 */
  app.post<{ Params: { id: string } }>(
    '/api/library/props/:id/sync',
    async (request) => ({
      data: editor.syncToScenes(request.params.id, propSyncRequestSchema.parse(request.body ?? {})),
    }),
  );

  /** 道具图片访问：必须命中描述符白名单，白名单外一律 404。 */
  app.get<{ Params: { id: string; '*': string } }>(
    '/api/library/props/:id/asset/*',
    async (request, reply) => {
      const relative = request.params['*'];
      if (!relative || /\\/.test(relative)) throw errors.assetNotFound('素材文件不存在。');
      const absolute = editor.resolvePropFile(request.params.id, relative);
      if (!absolute) throw errors.assetNotFound('道具文件不存在或未被道具描述文件声明。');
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
