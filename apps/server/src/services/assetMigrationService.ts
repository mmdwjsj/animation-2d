import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  assetIndexSchema,
  assetMigrationReportSchema,
  assetRecordSchema,
  assetBackupInfoSchema,
  type AssetBackupInfo,
  type AssetMigrationReport,
  type AssetRecord,
  type AssetReference,
} from '@animation/shared';
import { appConfig } from '../config';
import { errors } from '../errors';
import { atomicWriteJson } from '../utils/atomicWrite';
import { AssetLibraryService, collectStageReferences } from './assetLibraryService';

/**
 * V1.0 → V1.2 数据迁移（PRD 13.3 / 阶段一）。
 *
 * 原则：升级前备份；保留已有项目、素材、坐标和时间轴；为旧素材补充稳定 ID；
 * 把旧素材纳入全局素材体系；不改动 V1.0 只读 assets/ 目录与任何已有项目动画数据；
 * 失败时恢复备份；重复运行幂等，绝不覆盖已有素材。
 */
export class AssetMigrationService {
  private readonly dataDir: string;
  private readonly legacyAssetsDir: string;
  private readonly globalRoot: string;
  private readonly projectsDir: string;
  /** 阶段七：恢复后同步 SQLite 项目索引，由 buildApp 注入（避免服务层依赖 db）。 */
  private indexSync: (() => void) | null = null;

  constructor(
    dataDir: string,
    private readonly library: AssetLibraryService,
    legacyAssetsDir: string = path.join(appConfig.repoRoot, 'assets'),
  ) {
    this.dataDir = path.resolve(dataDir);
    this.legacyAssetsDir = path.resolve(legacyAssetsDir);
    this.globalRoot = library.globalAssetsDir;
    this.projectsDir = library.projectsDirectory;
  }

  private get markerPath(): string {
    return path.join(this.globalRoot, 'migration.json');
  }

  private get backupsRoot(): string {
    return path.join(this.dataDir, 'backups');
  }

  setIndexSync(sync: () => void): void {
    this.indexSync = sync;
  }

  /** 启动时调用：已完成则直接返回 null，不重复迁移、不重复备份。 */
  migrateIfNeeded(): AssetMigrationReport | null {
    if (existsSync(this.markerPath)) {
      try {
        return assetMigrationReportSchema.parse(
          JSON.parse(readFileSync(this.markerPath, 'utf8')) as unknown,
        );
      } catch {
        // 迁移标记损坏时重新迁移（迁移本身幂等，不会覆盖已有素材）。
      }
    }
    return this.migrate();
  }

  migrate(): AssetMigrationReport {
    const now = new Date().toISOString();
    const createdGlobalRoot = !existsSync(this.globalRoot);
    let report: AssetMigrationReport = assetMigrationReportSchema.parse({
      version: 1,
      createdAt: now,
      backupDir: '',
      migratedAssets: 0,
      migratedProjects: 0,
      referencesWritten: 0,
      skipped: [],
      warnings: [],
    });

    const backupDir = this.createBackup();
    report = { ...report, backupDir };
    try {
      report = this.migrateLegacyAssets(report);
      report = this.migrateProjects(report);
      libraryEnsure(this.globalRoot);
      atomicWriteJson(this.markerPath, assetMigrationReportSchema.parse(report));
      return report;
    } catch (cause) {
      // 先恢复备份（保留现场，不删除任何文件），再清理本次新建的半成品标记。
      this.restoreBackup(backupDir);
      try {
        if (existsSync(this.markerPath)) rmSync(this.markerPath, { force: true });
        if (createdGlobalRoot && existsSync(this.globalRoot)) {
          rmSync(this.globalRoot, { recursive: true, force: true });
        }
      } catch (cleanupError) {
        console.error('[animation-video] 迁移失败后清理半成品目录失败：', cleanupError);
      }
      if (cause instanceof Error && cause.message.startsWith('[migration]')) {
        throw errors.io(`V1.0 数据迁移失败，已恢复备份：${cause.message}`, cause);
      }
      throw errors.io('V1.0 数据迁移失败，已恢复备份，请检查数据目录后重试。', cause);
    }
  }

  /** 升级前备份：项目目录 + 旧只读素材目录，并写清单便于定位与恢复。 */
  createBackup(): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let dir = path.join(this.backupsRoot, `v1.2-${stamp}`);
    // 同一毫秒内连续创建时追加序号，绝不覆盖已有备份。
    for (let index = 2; existsSync(dir); index += 1) {
      dir = path.join(this.backupsRoot, `v1.2-${stamp}-${index}`);
    }
    try {
      mkdirSync(dir, { recursive: true });
      const sources: string[] = [];
      if (existsSync(this.projectsDir)) {
        cpSync(this.projectsDir, path.join(dir, 'projects'), { recursive: true });
        sources.push('projects');
      }
      if (existsSync(this.legacyAssetsDir)) {
        cpSync(this.legacyAssetsDir, path.join(dir, 'assets'), { recursive: true });
        sources.push('assets');
      }
      atomicWriteJson(path.join(dir, 'manifest.json'), {
        createdAt: new Date().toISOString(),
        dataDir: this.dataDir,
        sources,
      });
      return dir;
    } catch (cause) {
      throw errors.io('[migration] 创建升级备份失败，未改动任何数据。', cause);
    }
  }

  /** 阶段七：列出真实备份目录与清单，供数据恢复入口展示（PRD 15.5）。 */
  listBackups(): AssetBackupInfo[] {
    if (!existsSync(this.backupsRoot)) return [];
    const result: AssetBackupInfo[] = [];
    for (const entry of readdirSync(this.backupsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) continue;
      const dir = path.join(this.backupsRoot, entry.name);
      const manifestPath = path.join(dir, 'manifest.json');
      let createdAt: string;
      let sources: ('projects' | 'assets')[] = [];
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          createdAt?: unknown;
          sources?: unknown;
        };
        createdAt = typeof manifest.createdAt === 'string' ? manifest.createdAt : '';
        if (Array.isArray(manifest.sources)) {
          sources = manifest.sources.filter(
            (item): item is 'projects' | 'assets' => item === 'projects' || item === 'assets',
          );
        }
      } catch {
        // 清单损坏的备份仍然列出（不隐藏数据），但时间未知，排在最后。
        createdAt = '';
      }
      const projectsDir = path.join(dir, 'projects');
      const hasProjects = existsSync(projectsDir);
      const projectCount = hasProjects
        ? readdirSync(projectsDir, { withFileTypes: true }).filter(
            (item) => item.isDirectory() && /^[0-9a-f-]{36}$/i.test(item.name),
          ).length
        : 0;
      result.push(
        assetBackupInfoSchema.parse({
          id: entry.name,
          createdAt: createdAt || new Date(0).toISOString(),
          sources,
          projectCount,
          hasProjects,
        }),
      );
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** 阶段七：显式确认后按 id 恢复备份，返回保留现场目录供用户核对。 */
  restoreBackupById(id: string): { restoredFrom: string; preservedDir: string | null } {
    const dir = path.resolve(this.backupsRoot, id);
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ||
      id.includes('..') ||
      !dir.startsWith(this.backupsRoot + path.sep) ||
      !existsSync(dir)
    ) {
      throw errors.validation('备份不存在或备份标识不合法。');
    }
    if (!existsSync(path.join(dir, 'projects'))) {
      throw errors.validation('该备份不含项目数据，无法恢复。');
    }
    return { restoredFrom: dir, preservedDir: this.restoreBackup(dir) };
  }

  /** 恢复备份：当前项目目录改名保留现场，再用备份还原，绝不静默删除用户数据。 */
  restoreBackup(backupDir: string): string | null {
    const source = path.join(backupDir, 'projects');
    if (!existsSync(source)) {
      // 备份里没有项目目录（空数据目录），无需恢复。
      return null;
    }
    let preservedDir: string | null = null;
    try {
      if (existsSync(this.projectsDir)) {
        preservedDir = `${this.projectsDir}.before-restore-${Date.now()}`;
        renameSync(this.projectsDir, preservedDir);
      }
      cpSync(source, this.projectsDir, { recursive: true });
      // 迁移标记改名保留现场：下次启动重新迁移（幂等，不覆盖已有素材）。
      if (existsSync(this.markerPath)) {
        renameSync(this.markerPath, `${this.markerPath}.before-restore-${Date.now()}`);
      }
      // 索引同步失败不影响已完成的磁盘恢复，但必须明确告知用户。
      try {
        this.indexSync?.();
      } catch (syncError) {
        console.error('[animation-video] 恢复备份后同步项目索引失败：', syncError);
      }
      return preservedDir;
    } catch (cause) {
      throw errors.io('[migration] 恢复备份失败，请手动检查备份目录。', cause);
    }
  }

  /** 把 V1.0 只读素材索引纳入全局素材库，保留原有 assetId（稳定 ID 已存在）。 */
  private migrateLegacyAssets(report: AssetMigrationReport): AssetMigrationReport {
    const indexPath = path.join(this.legacyAssetsDir, 'index.json');
    if (!existsSync(indexPath)) {
      return {
        ...report,
        warnings: [...report.warnings, '未找到 V1.0 素材索引 assets/index.json，跳过旧素材迁移。'],
      };
    }
    let index: ReturnType<typeof assetIndexSchema.parse>;
    try {
      index = assetIndexSchema.parse(JSON.parse(readFileSync(indexPath, 'utf8')) as unknown);
    } catch (cause) {
      throw new Error(`[migration] V1.0 素材索引校验失败：${String(cause)}`);
    }

    const skipped = [...report.skipped];
    const warnings = [...report.warnings];
    const records: AssetRecord[] = [];
    for (const asset of index.assets) {
      const source = path.join(this.legacyAssetsDir, ...asset.file.split('/'));
      if (!existsSync(source)) {
        skipped.push(`${asset.id}:源文件缺失`);
        warnings.push(`素材「${asset.name}」(${asset.id}) 源文件缺失，已标记待检查。`);
        continue;
      }
      const destDir = path.join(this.globalRoot, asset.kind, asset.id);
      const basename = path.basename(asset.file);
      try {
        mkdirSync(destDir, { recursive: true });
        if (asset.kind === 'character') {
          // 分层人物：复制 character.json 所在目录（含 standing/ sitting/ faces/）。
          cpSync(path.dirname(source), destDir, { recursive: true });
        } else {
          cpSync(source, path.join(destDir, basename));
        }
      } catch (cause) {
        throw new Error(`[migration] 复制素材「${asset.name}」失败：${String(cause)}`);
      }
      const timestamp = statSync(source).mtime.toISOString();
      records.push(
        assetRecordSchema.parse({
          id: asset.id,
          name: asset.name,
          kind: asset.kind,
          sourceType: 'global',
          version: 0,
          file: `${asset.kind}/${asset.id}/${basename}`,
          width: asset.width,
          height: asset.height,
          category: asset.category,
          anchorX: asset.anchorX,
          anchorY: asset.anchorY,
          mode: asset.kind === 'character' ? 'layered' : 'svg',
          description: '',
          createdAt: timestamp,
          updatedAt: timestamp,
          versions: [],
        }),
      );
    }
    // addGlobalRecords 内部跳过已存在 ID，保证幂等且不覆盖。
    const existing = this.library.ensureGlobalLibrary();
    const existingIds = new Set(existing.assets.map((item) => item.id));
    for (const record of records) {
      if (existingIds.has(record.id)) skipped.push(`${record.id}:全局库已存在`);
    }
    const added = this.library.addGlobalRecords(records);
    return { ...report, migratedAssets: added, skipped, warnings };
  }

  /** 为旧项目建立项目素材库，并把 animation.json 中的真实引用写入 references.json。 */
  private migrateProjects(report: AssetMigrationReport): AssetMigrationReport {
    let migratedProjects = report.migratedProjects;
    let referencesWritten = report.referencesWritten;
    const warnings = [...report.warnings];
    for (const projectId of this.library.listProjectIds()) {
      this.library.ensureProjectLibrary(projectId);
      const stagePath = path.join(this.projectsDir, projectId, 'animation', 'animation.json');
      const collected = collectStageReferences(stagePath);
      if (existsSync(stagePath) && collected.size === 0) {
        warnings.push(`项目 ${projectId} 的动画数据无法解析或无素材引用，已保留原文件不动。`);
      }
      const incoming: AssetReference[] = [...collected.entries()].map(([assetId, instances]) => ({
        assetId,
        version: 0,
        sourceType: 'global',
        instances: [...instances].sort(),
      }));
      const { unknownCount } = this.library.readReferences(projectId);
      if (unknownCount > 0) {
        warnings.push(`项目 ${projectId} 有 ${unknownCount} 条无法识别的旧引用，已标记待检查并原样保留。`);
      }
      referencesWritten += this.library.mergeReferences(projectId, incoming);
      migratedProjects += 1;
    }
    return { ...report, migratedProjects, referencesWritten, warnings };
  }
}

function libraryEnsure(globalRoot: string): void {
  mkdirSync(globalRoot, { recursive: true });
}
