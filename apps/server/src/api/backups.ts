import { backupRestoreRequestSchema } from '@animation/shared';
import type { FastifyInstance } from 'fastify';
import { errors } from '../errors';
import type { AssetMigrationService } from '../services/assetMigrationService';

/**
 * V1.2 阶段七：备份与恢复 API（PRD 13.3 / 15.5）。
 *
 * 升级前自动备份由迁移服务完成；这里提供「查看 / 主动创建 / 显式确认恢复」，
 * 恢复动作必须带 confirmed: true，且服务端会保留当前项目目录现场。
 */
export function registerBackupRoutes(app: FastifyInstance, migration: AssetMigrationService): void {
  app.get('/api/library/backups', async () => ({ data: migration.listBackups() }));

  /** 主动创建即时备份，便于在误操作前留档。 */
  app.post('/api/library/backups', async () => {
    const dir = migration.createBackup();
    return { data: { id: dir.split(/[\\/]/).pop() ?? '' } };
  });

  app.post('/api/library/backups/restore', async (request) => {
    const parsed = backupRestoreRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw errors.validation('恢复备份前必须确认覆盖影响，未确认不会修改任何数据。');
    }
    return { data: migration.restoreBackupById(parsed.data.id) };
  });
}
