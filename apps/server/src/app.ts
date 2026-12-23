import path from 'node:path';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { registerLibraryRoutes } from './api/library';
import { registerProjectRoutes } from './api/projects';
import { registerRenderRoutes } from './api/render';
import { registerScriptRoutes } from './api/script';
import { registerSettingsRoutes } from './api/settings';
import { registerTtsRoutes } from './api/tts';
import { appConfig } from './config';
import { openDatabase } from './db';
import { AppError, errors } from './errors';
import { RenderService } from './render/renderService';
import { AvailabilityService } from './services/availabilityService';
import { ContentStore } from './services/contentStore';
import { GroupZipService } from './services/groupZipService';
import { LibraryService } from './services/libraryService';
import { MaterialService } from './services/materialService';
import { ProjectService } from './services/projectService';
import { ProjectStore } from './services/projectStore';
import { ScriptService } from './services/scriptService';
import { StageService } from './services/stageService';
import { loadBuiltinTtsProviders } from './services/tts/builtinProviders';
import { CommandTtsProvider } from './services/tts/commandTtsProvider';
import { loadConfiguredTtsProviders } from './services/tts/loadConfiguredProviders';
import { LocalToneProvider } from './services/tts/localToneProvider';
import { TtsProviderRegistry } from './services/tts/provider';
import { TtsService } from './services/ttsService';

export interface BuildAppOptions {
  /** 覆盖数据目录，供测试使用。 */
  dataDir?: string;
  logger?: boolean;
  /** 测试用：覆盖 Remotion 入口与浏览器路径，避免在测试里触发真实渲染。 */
  renderEntryPoint?: string;
  renderBrowserExecutable?: string | null;
  renderFfmpegPath?: string;
  /** 测试用：覆盖 Remotion 打包步骤，避免触发真实打包。 */
  renderCreateBundle?: () => Promise<string>;
  /** 测试用：覆盖 TTS 引擎注册表。 */
  ttsProviders?: TtsProviderRegistry;
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return errors.validation(first ? `请求数据不合法：${first.message}` : '请求数据不合法。');
  }
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return errors.validation('请求数据不合法。');
  }
  return errors.io('服务内部错误，请稍后重试。', error);
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const dataDir = options.dataDir ?? appConfig.dataDir;
  const db = openDatabase(path.join(dataDir, 'workbench.sqlite'));
  const contentStore = new ContentStore(path.join(dataDir, 'content'));
  const store = new ProjectStore(dataDir);
  const library = new LibraryService(dataDir, contentStore, store);
  const material = new MaterialService(store, library);
  // 素材库新增 / 保存 / 发布 / 删除后，自动同步所有项目的素材清单（PRD 10.1）。
  library.setChangeHook(() => material.syncAllProjects());
  const projects = new ProjectService(store, library, material);
  const availability = new AvailabilityService(material);
  const stage = new StageService(store, material);
  const script = new ScriptService(store, material);
  const groupZip = new GroupZipService(library, contentStore);

  // TTS 引擎注册表是唯一扩展点：内置离线引擎 + 显式配置的外部引擎 + 本地兜底。
  // 在线引擎（Edge）必须显式开启，默认只用离线引擎。
  let ttsProviders: TtsProviderRegistry;
  if (options.ttsProviders) {
    ttsProviders = options.ttsProviders;
  } else {
    const externalProviders = loadConfiguredTtsProviders();
    const externalIds = new Set(externalProviders.map((provider) => provider.descriptor.id));
    const builtinProviders = loadBuiltinTtsProviders()
      .filter((config) => !externalIds.has(config.id))
      .map((config) => new CommandTtsProvider(config));
    ttsProviders = new TtsProviderRegistry([...builtinProviders, ...externalProviders, new LocalToneProvider()]);
  }
  const tts = new TtsService(ttsProviders, store);

  const render = new RenderService({
    db,
    store,
    material,
    availability,
    library,
    contentStore,
    ...(options.renderEntryPoint ? { entryPoint: options.renderEntryPoint } : {}),
    ...(options.renderBrowserExecutable !== undefined
      ? { browserExecutable: options.renderBrowserExecutable }
      : {}),
    ...(options.renderFfmpegPath ? { ffmpegPath: options.renderFfmpegPath } : {}),
    ...(options.renderCreateBundle ? { createBundle: options.renderCreateBundle } : {}),
  });

  // 图片上传与 ZIP 导入都走 base64 JSON 通道，默认 1 MiB 上限会误伤大图（PRD 10.1）。
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 36 * 1024 * 1024 });
  // 服务关闭时释放 SQLite 连接（Windows 上否则文件会一直被占用）。
  app.addHook('onClose', async () => {
    db.close();
  });
  await app.register(cors, { origin: true });

  app.setErrorHandler((error, _request, reply) => {
    const appError = toAppError(error);
    if (appError.statusCode >= 500) {
      console.error('[animation-video] 服务错误：', error);
    }
    void reply.code(appError.statusCode).send({
      error: { code: appError.code, message: appError.message },
    });
  });

  registerSettingsRoutes(app);
  registerLibraryRoutes(app, library, groupZip);
  registerProjectRoutes(app, { projects, stage, material, availability, library });
  registerScriptRoutes(app, script);
  registerTtsRoutes(app, tts);
  registerRenderRoutes(app, render);

  return app;
}
