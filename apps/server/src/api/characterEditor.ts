import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  characterEditorDeleteNodeRequestSchema,
  characterEditorModeRequestSchema,
  characterEditorUploadRequestSchema,
  type CharacterEditorMode,
} from '@animation/shared';
import type { CharacterEditorService } from '../services/characterEditorService';
import { errors } from '../errors';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

/** V1.2 阶段二：人物素材编辑器 API（PRD 6.2 - 6.7）。 */
export function registerCharacterEditorRoutes(
  app: FastifyInstance,
  editor: CharacterEditorService,
): void {
  app.post('/api/library/characters', async (request) => {
    const body = request.body as {
      name?: unknown;
      description?: unknown;
      category?: unknown;
      mode?: unknown;
      groupId?: unknown;
    };
    if (typeof body?.name !== 'string' || body.name.trim() === '') {
      throw errors.validation('人物名称不能为空。');
    }
    const mode: CharacterEditorMode = body.mode === 'layered' ? 'layered' : 'full_image';
    return {
      data: editor.createCharacter({
        name: body.name,
        mode,
        ...(typeof body.description === 'string' ? { description: body.description } : {}),
        ...(typeof body.category === 'string' ? { category: body.category } : {}),
        ...(typeof body.groupId === 'string' ? { groupId: body.groupId } : {}),
      }),
    };
  });

  app.get<{ Params: { id: string } }>('/api/library/characters/:id/editor', async (request) => ({
    data: editor.getState(request.params.id),
  }));

  app.put<{ Params: { id: string } }>(
    '/api/library/characters/:id/editor',
    async (request) => ({ data: editor.saveDescriptor(request.params.id, request.body) }),
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/characters/:id/files',
    async (request) => ({
      data: editor.uploadNode(
        request.params.id,
        characterEditorUploadRequestSchema.parse(request.body),
      ),
    }),
  );

  app.delete<{ Params: { id: string }; Querystring: { node?: string } }>(
    '/api/library/characters/:id/files',
    async (request) => {
      const parsed = characterEditorDeleteNodeRequestSchema.safeParse({ node: request.query.node });
      if (!parsed.success) throw errors.validation('节点参数不合法。');
      return { data: editor.deleteNode(request.params.id, parsed.data.node) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/library/characters/:id/mode',
    async (request) => ({
      data: editor.setMode(
        request.params.id,
        characterEditorModeRequestSchema.parse(request.body).mode,
      ),
    }),
  );

  /** 节点图片访问：必须命中描述符白名单，白名单外的路径一律 404。 */
  app.get<{ Params: { id: string; '*': string } }>(
    '/api/library/characters/:id/asset/*',
    async (request, reply) => {
      const relative = request.params['*'];
      if (!relative || /\\/.test(relative)) throw errors.assetNotFound('素材文件不存在。');
      const absolute = editor.resolveNodeFile(request.params.id, relative);
      if (!absolute) throw errors.assetNotFound('素材文件不存在或未被人物描述文件声明。');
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
