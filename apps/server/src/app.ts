import path from 'node:path';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { registerAssetGroupRoutes } from './api/assetGroups';
import { registerAssetRoutes } from './api/assets';
import { registerLibraryRoutes } from './api/library';
import { registerAssetImportRoutes } from './api/assetImport';
import { registerBackupRoutes } from './api/backups';
import { registerCharacterEditorRoutes } from './api/characterEditor';
import { registerPoseRoutes } from './api/poses';
import { registerSceneEditorRoutes } from './api/sceneEditor';
import { registerPropEditorRoutes } from './api/propEditor';
import { registerProjectInstanceRoutes } from './api/projectInstances';
import { registerProjectRoutes } from './api/projects';
import { registerRenderRoutes } from './api/render';
import { registerScriptRoutes } from './api/scripts';
import { registerSettingsRoutes } from './api/settings';
import { registerStageRoutes } from './api/stage';
import { registerTtsRoutes } from './api/tts';
import { appConfig } from './config';
import { openDatabase } from './db';
import { AppError, errors } from './errors';
import { ProjectRepository } from './repositories/projectRepository';
import { AssetService } from './services/assetService';
import { AssetLibraryService } from './services/assetLibraryService';
import { AssetGroupService } from './services/assetGroupService';
import { AssetMigrationService } from './services/assetMigrationService';
import { AssetImportService } from './services/assetImportService';
import { AssetExportService } from './services/assetExportService';
import { CharacterEditorService } from './services/characterEditorService';
import { SceneEditorService } from './services/sceneEditorService';
import { PropEditorService } from './services/propEditorService';
import { DraftImportService } from './services/draftImportService';
import { LibraryCharacterCatalog } from './services/libraryCharacterCatalog';
import { ProjectService } from './services/projectService';
import { ProjectInstanceService } from './services/projectInstanceService';
import { PoseUsageService } from './services/poseUsageService';
import { ScriptPoseCatalogService } from './services/scriptPoseCatalog';
import { ScriptService } from './services/scriptService';
import { StageService } from './services/stageService';
import { LocalToneProvider } from './services/tts/localToneProvider';
import { loadBuiltinTtsProviders } from './services/tts/builtinProviders';
import { CommandTtsProvider } from './services/tts/commandTtsProvider';
import { loadConfiguredTtsProviders } from './services/tts/loadConfiguredProviders';
import { TtsProviderRegistry } from './services/tts/provider';
import { TtsService } from './services/ttsService';
import { RenderService } from './render/renderService';

export interface BuildAppOptions {
  /** 覆盖数据目录与素材目录，供测试使用。 */
  dataDir?: string;
  assetsDir?: string;
  logger?: boolean;
  /** 测试用：覆盖 Remotion 入口与浏览器路径，避免在测试里触发真实渲染。 */
  renderEntryPoint?: string;
  renderBrowserExecutable?: string | null;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const dataDir = options.dataDir ?? appConfig.dataDir;
  const db = openDatabase(path.join(dataDir, 'workbench.sqlite'));
  const repository = new ProjectRepository(db);
  // V1.2.2：素材库人物渲染目录需要提前装配，草稿匹配、导出校验与导出编译共用同一份。
  const assetLibrary = new AssetLibraryService(dataDir);
  // V1.2.2：统一素材组。先做幂等迁移（只追加 groupId 与关联文件），再注入新建素材的组解析器。
  const assetGroups = new AssetGroupService(dataDir, assetLibrary);
  assetGroups.ensureMigration();
  assetLibrary.setGroupResolver((scope) => assetGroups.groupIdForScope(scope));
  const service = new ProjectService(repository, path.join(dataDir, 'projects'), (id) =>
    assetGroups.onProjectDeleted(id),
  );
  const assetService = new AssetService(options.assetsDir);
  const characterEditor = new CharacterEditorService(assetLibrary);
  const libraryCharacters = new LibraryCharacterCatalog(assetLibrary, characterEditor, assetGroups);
  const stageService = new StageService(
    assetService,
    path.join(dataDir, 'projects'),
    () => libraryCharacters.list().map((item) => item.assetId),
    () => assetLibrary.listAll().map(({ asset }) => ({ id: asset.id, kind: asset.kind })),
  );
  const scriptService = new ScriptService(path.join(dataDir, 'projects'));
  const draftService = new DraftImportService(
    assetService, stageService, libraryCharacters,
    (id) => assetGroups.visibleAssetIds(id),
    assetLibrary,
  );
  // 阶段 7 / 双语：注册表是唯一扩展点。
  // 1) 内置 4 个引擎（Kokoro / Windows SAPI / VoxCPM2 / Edge TTS）开箱即用；
  // 2) ANIMATION_TTS_PROVIDERS_FILE 里的同名配置覆盖内置定义，其余作为额外引擎追加；
  // 3) 本地离线音色始终保留为显式可选的最后兜底，不会静默顶替真实引擎。
  const externalProviders = loadConfiguredTtsProviders();
  const externalIds = new Set(externalProviders.map((provider) => provider.descriptor.id));
  const builtinProviders = loadBuiltinTtsProviders()
    .filter((config) => !externalIds.has(config.id))
    .map((config) => new CommandTtsProvider(config));
  const ttsProviders = new TtsProviderRegistry([
    ...builtinProviders,
    ...externalProviders,
    new LocalToneProvider(),
  ]);
  const ttsService = new TtsService(ttsProviders, stageService, path.join(dataDir, 'projects'));
  // 阶段 8：导出任务元数据存 SQLite，成品 MP4 落项目 renders/。
  const renderService = new RenderService({
    db,
    projectsDir: path.join(dataDir, 'projects'),
    assets: assetService,
    stage: stageService,
    libraryCharacters,
    ...(options.renderEntryPoint ? { entryPoint: options.renderEntryPoint } : {}),
    ...(options.renderBrowserExecutable !== undefined
      ? { browserExecutable: options.renderBrowserExecutable }
      : {}),
  });

  // 图片上传与 ZIP 导入都走 base64 JSON 通道，默认 1 MiB 上限会误伤 10 MB 图片（PRD 10.1）。
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 36 * 1024 * 1024 });
  // 服务关闭时释放 SQLite 连接（Windows 上否则文件会一直被占用）。
  app.addHook('onClose', async () => {
    db.close();
  });
  await app.register(cors, { origin: true });

  app.setErrorHandler((error, _request, reply) => {
    const appError = toAppError(error);
    // 开发环境记录详细堆栈，界面只返回可理解的信息。
    if (appError.statusCode >= 500) {
      console.error('[animation-video] 服务错误：', error);
    }
    void reply.code(appError.statusCode).send({
      error: { code: appError.code, message: appError.message },
    });
  });

  // V1.2 阶段一：可写的全局/项目素材库，与旧 AssetService 完全并存。
  // 迁移只在进程启动时由 index.ts 触发，测试用 buildApp 不受影响（零回归）。
  const assetMigration = new AssetMigrationService(dataDir, assetLibrary);
  // 阶段七：备份恢复会替换 projects/ 目录，需同步 SQLite 项目索引才能正常打开。
  assetMigration.setIndexSync(() => service.syncFromDisk());

  registerProjectRoutes(app, service);
  registerSettingsRoutes(app);
  registerAssetRoutes(app, assetService);
  registerLibraryRoutes(app, assetLibrary, assetMigration, libraryCharacters);
  registerAssetGroupRoutes(app, assetGroups);
  const poseUsages = new PoseUsageService(path.join(dataDir, 'projects'));
  characterEditor.setPoseUsageService(poseUsages);
  assetLibrary.setCharacterHealthChecker((record) => characterEditor.healthFor(record));
  registerCharacterEditorRoutes(app, characterEditor);
  registerPoseRoutes(app, characterEditor);
  const sceneEditor = new SceneEditorService(assetLibrary);
  assetLibrary.setHealthChecker('scene', (record) => sceneEditor.healthFor(record));
  registerSceneEditorRoutes(app, sceneEditor);
  const propEditor = new PropEditorService(assetLibrary);
  propEditor.setSceneEditor(sceneEditor);
  sceneEditor.setPropImageResolver((id) => propEditor.resolveImageFile(id));
  assetLibrary.setHealthChecker('prop', (record) => propEditor.healthFor(record));
  assetLibrary.setDeletionGuard('prop', (record) => propEditor.deletionGuard(record));
  registerPropEditorRoutes(app, propEditor);
  // 阶段七：升级备份与数据恢复入口，独立于素材编辑流程。
  registerBackupRoutes(app, assetMigration);
  const assetImport = new AssetImportService(
    dataDir,
    assetLibrary,
    characterEditor,
    sceneEditor,
    propEditor,
  );
  const assetExport = new AssetExportService(assetLibrary, characterEditor);
  registerAssetImportRoutes(app, assetImport, assetExport);
  // 阶段六：项目实例层与工作台资源入口，独立于 V1.0 舞台数据。
  const projectInstances = new ProjectInstanceService(assetLibrary, assetGroups);
  registerProjectInstanceRoutes(app, projectInstances, assetLibrary);
  registerStageRoutes(app, stageService);
  // 阶段七（V1.2.1）：剧本姿态目录按当前项目真实人物素材构建，注入纯解析器。
  const scriptPoseCatalog = new ScriptPoseCatalogService(assetLibrary, characterEditor, assetGroups);
  registerScriptRoutes(app, scriptService, draftService, scriptPoseCatalog);
  registerTtsRoutes(app, ttsService);
  registerRenderRoutes(app, renderService);
  return app;
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return errors.validation(first ? `请求数据不合法：${first.message}` : '请求数据不合法。');
  }
  return errors.io('服务内部错误，请稍后重试。', error);
}
