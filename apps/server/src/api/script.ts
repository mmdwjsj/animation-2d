import {
  applyScriptRequestSchema,
  parseScriptRequestSchema,
  saveScriptRequestSchema,
} from '@animation/shared';
import type { FastifyInstance } from 'fastify';
import type { ScriptService } from '../services/scriptService';
import { parseOrThrow } from '../utils/parse';

/** 剧本解析、匹配与应用到舞台（PRD 7）。 */
export function registerScriptRoutes(app: FastifyInstance, script: ScriptService): void {
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/script',
    async (request) => ({ data: script.getScript(request.params.projectId) }),
  );

  app.put<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/script',
    async (request) => {
      const body = parseOrThrow(saveScriptRequestSchema, request.body ?? {}, '剧本数据不合法');
      return { data: script.saveScript(request.params.projectId, body) };
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/script/parse',
    async (request) => {
      const body = parseOrThrow(parseScriptRequestSchema, request.body ?? {}, '剧本解析请求不合法');
      return { data: script.parseScript(request.params.projectId, body.text) };
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/script/apply',
    async (request) => {
      const body = parseOrThrow(applyScriptRequestSchema, request.body ?? {}, '应用剧本前必须确认覆盖当前舞台，已取消。');
      return { data: script.applyScript(request.params.projectId, body) };
    },
  );
}
