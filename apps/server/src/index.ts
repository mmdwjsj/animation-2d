import { buildApp } from './app';
import { appConfig } from './config';
import { AssetLibraryService } from './services/assetLibraryService';
import { AssetMigrationService } from './services/assetMigrationService';

// V1.2 阶段一：启动前执行 V1.0 数据迁移（幂等，不改动旧 assets/ 与已有动画数据）。
// 失败时迁移服务会自行恢复备份；这里只把结果如实输出，不静默吞掉错误。
try {
  const library = new AssetLibraryService(appConfig.dataDir);
  const report = new AssetMigrationService(appConfig.dataDir, library).migrateIfNeeded();
  if (report) {
    console.log(
      `[animation-video] V1.2 素材迁移完成：素材 ${report.migratedAssets} 个，项目 ${report.migratedProjects} 个，引用 ${report.referencesWritten} 条，备份 ${report.backupDir}`,
    );
    if (report.warnings.length > 0) {
      console.warn(`[animation-video] 迁移提示：${report.warnings.join('；')}`);
    }
  }
} catch (error) {
  console.error('[animation-video] V1.2 素材迁移失败：', error);
  process.exit(1);
}

const app = await buildApp({ logger: true });

const shutdown = async (): Promise<void> => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

try {
  await app.listen({ port: appConfig.port, host: appConfig.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
