import { z } from 'zod';

/**
 * V1.2 阶段七：数据备份与恢复契约（PRD 13.3 / 15.5）。
 *
 * 升级前自动备份（阶段一已实现），本阶段补齐「可查看备份、可主动创建备份、
 * 可显式确认后恢复」的真实闭环。恢复绝不静默删除用户数据：当前项目目录会
 * 先改名保留现场，再用备份还原。
 */

/** 单个备份的摘要信息；id 为备份目录名，不是任意路径。 */
export const assetBackupInfoSchema = z.object({
  id: z.string().min(1).max(120),
  createdAt: z.string().datetime(),
  sources: z.array(z.enum(['projects', 'assets'])),
  projectCount: z.number().int().nonnegative(),
  hasProjects: z.boolean(),
});
export type AssetBackupInfo = z.infer<typeof assetBackupInfoSchema>;

/** 主动创建即时备份无需请求体；恢复必须由用户显式确认。 */
export const backupRestoreRequestSchema = z.object({
  id: z.string().min(1).max(120),
  confirmed: z.literal(true),
});
export type BackupRestoreRequest = z.infer<typeof backupRestoreRequestSchema>;

export const backupRestoreResultSchema = z.object({
  restoredFrom: z.string(),
  /** 恢复前被改名保留的当前项目目录；空数据时为 null。 */
  preservedDir: z.string().nullable(),
});
export type BackupRestoreResult = z.infer<typeof backupRestoreResultSchema>;
