import type { FastifyInstance } from 'fastify';
import { assetImportAnalyzeRequestSchema, assetImportConfirmRequestSchema } from '@animation/shared';
import type { AssetImportService } from '../services/assetImportService';
import { errors } from '../errors';

/** V1.2 阶段五：ZIP 素材包导入 API（PRD 10.2 / 10.6 / 15.4）。 */
export function registerAssetImportRoutes(app: FastifyInstance, importer: AssetImportService): void {
  // 与图片上传共用 base64 通道；ZIP 最大 24 MB，base64 后约 32 MB。
  const bodyLimit = 36 * 1024 * 1024;

  app.post('/api/library/import/analyze', { bodyLimit }, async (request) => ({
    data: importer.analyze(assetImportAnalyzeRequestSchema.parse(request.body)),
  }));

  app.get<{ Params: { sessionId: string } }>(
    '/api/library/import/sessions/:sessionId',
    async (request) => ({ data: importer.getSession(parseSessionId(request.params.sessionId)) }),
  );

  app.post<{ Params: { sessionId: string } }>(
    '/api/library/import/sessions/:sessionId/discard',
    { bodyLimit },
    async (request) => ({ data: importer.discard(parseSessionId(request.params.sessionId)) }),
  );

  app.post('/api/library/import/confirm', { bodyLimit }, async (request) => ({
    data: importer.confirm(assetImportConfirmRequestSchema.parse(request.body)),
  }));
}

function parseSessionId(value: string): string {
  if (!/^import-[0-9a-f-]{12,}$/i.test(value)) throw errors.validation('导入会话 ID 不合法。');
  return value;
}
