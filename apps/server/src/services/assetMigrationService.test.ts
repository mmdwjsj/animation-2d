import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetMigrationReportSchema, assetReferenceSchema } from '@animation/shared';
import { appConfig } from '../config';
import { AssetLibraryService } from './assetLibraryService';
import { AssetMigrationService } from './assetMigrationService';

const roots: string[] = [];
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const LEGACY_ASSETS = path.join(appConfig.repoRoot, 'assets');

function makeFixture(): { dataDir: string; projectDir: string; stagePath: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-migration-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const projectDir = path.join(dataDir, 'projects', PROJECT_ID);
  mkdirSync(path.join(projectDir, 'animation'), { recursive: true });
  writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      id: PROJECT_ID,
      name: '老王和小李',
      version: 3,
      fps: 30,
      width: 1080,
      height: 1920,
      aspectRatio: '9:16',
      language: 'zh',
      sceneIds: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }),
    'utf8',
  );
  writeFileSync(path.join(projectDir, 'references.json'), JSON.stringify({ version: 1, assets: [] }), 'utf8');
  const stagePath = path.join(projectDir, 'animation', 'animation.json');
  writeFileSync(
    stagePath,
    JSON.stringify(
      {
        projectId: PROJECT_ID,
        version: 8,
        activeSceneId: 'scene-1',
        language: 'zh',
        scenes: [
          {
            id: 'scene-1',
            name: '公司办公室',
            backgroundAssetId: 'scene-office',
            objects: [{ id: 'obj-1', assetId: 'prop-sofa', name: '沙发', x: 200, y: 1600, width: 320, height: 180, rotation: 0, zIndex: 0, visible: true }],
            characters: [
              { id: 'char-1', assetId: 'char-old-wang', name: '老王', x: 823.2, y: 1621.6, width: 300, posture: 'standing', eyeState: 'open', mouthState: 'closed', visible: true, zIndex: 1 },
            ],
            dialogueEvents: [
              { id: 'dlg-1', characterId: 'char-1', text: '你回来了？', posture: 'sitting', startFrame: 0, durationFrames: 60 },
            ],
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  return { dataDir, projectDir, stagePath };
}

function readReferences(projectDir: string) {
  const raw = JSON.parse(readFileSync(path.join(projectDir, 'references.json'), 'utf8')) as {
    assets: unknown[];
  };
  return raw.assets.map((item) => assetReferenceSchema.parse(item));
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('AssetMigrationService — V1.0 数据迁移', () => {
  it('备份 + 保留旧 assetId + 建立项目素材库与真实引用，旧动画数据一字不改', () => {
    const { dataDir, projectDir, stagePath } = makeFixture();
    const originalStage = readFileSync(stagePath, 'utf8');
    const library = new AssetLibraryService(dataDir);
    const report = new AssetMigrationService(dataDir, library, LEGACY_ASSETS).migrate();

    // 备份真实存在且包含迁移前的项目与素材
    expect(existsSync(path.join(report.backupDir, 'manifest.json'))).toBe(true);
    expect(readFileSync(path.join(report.backupDir, 'projects', PROJECT_ID, 'animation', 'animation.json'), 'utf8')).toBe(originalStage);
    expect(existsSync(path.join(report.backupDir, 'assets', 'index.json'))).toBe(true);

    // 旧素材纳入全局素材库，稳定 ID 不变，文件真实复制
    const ids = library.listGlobal().map((item) => item.id);
    expect(ids).toContain('char-old-wang');
    expect(ids).toContain('scene-office');
    expect(ids).toContain('prop-sofa');
    expect(report.migratedAssets).toBe(ids.length);
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', 'char-old-wang', 'character.json'))).toBe(true);
    expect(existsSync(path.join(dataDir, 'global-assets', 'character', 'char-old-wang', 'standing', 'body.svg'))).toBe(true);
    expect(existsSync(path.join(LEGACY_ASSETS, 'characters', 'old-wang', 'character.json'))).toBe(true);

    // 分层人物健康检查来自真实文件
    expect(library.status().health.find((h) => h.assetId === 'char-old-wang')?.health).toBe('complete');

    // 项目独立素材库 + 真实引用关系
    expect(existsSync(library.projectIndexPath(PROJECT_ID))).toBe(true);
    expect(library.listProject(PROJECT_ID)).toHaveLength(0);
    const references = readReferences(projectDir);
    expect(references.map((item) => item.assetId).sort()).toEqual(['char-old-wang', 'prop-sofa', 'scene-office']);
    for (const reference of references) {
      expect(reference.version).toBe(0);
      expect(reference.sourceType).toBe('global');
      expect(reference.instances.length).toBeGreaterThan(0);
    }
    expect(references.find((item) => item.assetId === 'scene-office')?.instances).toEqual(['scene-1:background']);
    expect(report.referencesWritten).toBe(3);
    expect(report.migratedProjects).toBe(1);

    // 回归底线：旧项目动画数据完全未改动
    expect(readFileSync(stagePath, 'utf8')).toBe(originalStage);
    expect(assetMigrationReportSchema.parse(JSON.parse(readFileSync(path.join(dataDir, 'global-assets', 'migration.json'), 'utf8')) as unknown)).toEqual(report);
  });

  it('重复运行幂等：不新增加备份、不重复素材、不覆盖已有引用', () => {
    const { dataDir, projectDir } = makeFixture();
    const library = new AssetLibraryService(dataDir);
    const migration = new AssetMigrationService(dataDir, library, LEGACY_ASSETS);
    const first = migration.migrate();
    const countBefore = library.listGlobal().length;
    library.addReference(PROJECT_ID, 'char-old-wang', 0, 'global', 'char-manual');
    const second = migration.migrateIfNeeded();

    expect(second?.createdAt).toBe(first.createdAt);
    expect(library.listGlobal()).toHaveLength(countBefore);
    expect(readdirSync(path.join(dataDir, 'backups'))).toHaveLength(1);
    expect(readReferences(projectDir).find((item) => item.assetId === 'char-old-wang')?.instances).toContain('char-manual');
  });

  it('恢复备份会把项目数据还原，并保留现场目录不静默删除', () => {
    const { dataDir, stagePath } = makeFixture();
    const originalStage = readFileSync(stagePath, 'utf8');
    const library = new AssetLibraryService(dataDir);
    const migration = new AssetMigrationService(dataDir, library, LEGACY_ASSETS);
    const report = migration.migrate();

    writeFileSync(stagePath, '{"broken":true}', 'utf8');
    migration.restoreBackup(report.backupDir);

    expect(readFileSync(stagePath, 'utf8')).toBe(originalStage);
    expect(readdirSync(path.join(dataDir)).some((name) => name.startsWith('projects.before-restore-'))).toBe(true);
  });

  it('迁移失败时恢复备份并清理半成品标记', () => {
    const { dataDir, stagePath } = makeFixture();
    const originalStage = readFileSync(stagePath, 'utf8');
    const library = new AssetLibraryService(dataDir);
    vi.spyOn(library, 'addGlobalRecords').mockImplementation(() => {
      throw new Error('[migration] 模拟写入失败');
    });
    const migration = new AssetMigrationService(dataDir, library, LEGACY_ASSETS);

    expect(() => migration.migrate()).toThrow(/已恢复备份/);
    expect(existsSync(path.join(dataDir, 'global-assets', 'migration.json'))).toBe(false);
    expect(readFileSync(stagePath, 'utf8')).toBe(originalStage);
    expect(readdirSync(path.join(dataDir, 'backups'))).toHaveLength(1);
  });
});
