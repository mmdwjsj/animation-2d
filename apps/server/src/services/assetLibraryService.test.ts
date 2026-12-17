import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AssetLibraryService } from './assetLibraryService';

const roots: string[] = [];
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

function makeDataDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'animation-library-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  return dataDir;
}

function makeProject(dataDir: string, name = '旧项目'): string {
  const dir = path.join(dataDir, 'projects', PROJECT_ID);
  mkdirSync(path.join(dir, 'animation'), { recursive: true });
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ id: PROJECT_ID, name }), 'utf8');
  writeFileSync(path.join(dir, 'references.json'), JSON.stringify({ version: 1, assets: [] }), 'utf8');
  return dir;
}

/** 模拟上传：在全局库根写一个真实文件并返回相对路径。 */
function putFile(dataDir: string, relative: string, content = '<svg/>'): void {
  const full = path.join(dataDir, 'global-assets', relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('AssetLibraryService — 真实持久化', () => {
  it('创建空白草稿只写索引，不伪造素材文件，刷新后仍可读', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create(
      { sourceType: 'global' },
      { name: '新人物', kind: 'character', mode: 'full_image' },
    );

    expect(record.version).toBe(0);
    expect(record.file).toBe('');
    expect(record.sourceType).toBe('global');
    expect(existsSync(path.join(dataDir, 'global-assets', 'library.json'))).toBe(true);

    // 新实例 = 浏览器刷新 / 服务重启后重新读盘
    const reopened = new AssetLibraryService(dataDir);
    expect(reopened.listGlobal('character').map((item) => item.id)).toContain(record.id);
    const health = reopened.status().health.find((item) => item.assetId === record.id);
    expect(health?.health).toBe('unconfigured');
    expect(reopened.listGlobal()).toHaveLength(1);
  });

  it('更新产生新版本，历史版本文件快照真实存在且可按版本解析', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '背景', kind: 'scene' });
    const first = `scene/${record.id}/bg.svg`;
    putFile(dataDir, first);

    const renamed = service.update({ sourceType: 'global' }, record.id, { name: '客厅背景', file: first });
    expect(renamed.version).toBe(1);
    expect(renamed.name).toBe('客厅背景');
    expect(renamed.versions).toHaveLength(1);
    expect(renamed.versions[0]?.file).toBe('');
    expect(service.status().health.find((h) => h.assetId === record.id)?.health).toBe('complete');

    const second = `scene/${record.id}/bg2.svg`;
    putFile(dataDir, second, '<svg>new</svg>');
    const replaced = service.update({ sourceType: 'global' }, record.id, { file: second, note: '替换背景' });
    expect(replaced.version).toBe(2);
    expect(replaced.versions).toHaveLength(2);
    expect(replaced.versions[1]?.note).toBe('替换背景');
    const snapshot = service.resolveFile({ sourceType: 'global' }, record.id, 1);
    expect(snapshot).not.toBeNull();
    expect(existsSync(snapshot ?? '')).toBe(true);
    expect(readFileSync(snapshot ?? '', 'utf8')).toBe('<svg/>');
    // 项目固定旧版本时读到的是旧文件，不会被新版本覆盖
    expect(readFileSync(service.resolveFile({ sourceType: 'global' }, record.id, 2) ?? '', 'utf8')).toBe(
      '<svg>new</svg>',
    );
    expect(service.resolveFile({ sourceType: 'global' }, record.id, 99)).toBeNull();
  });

  it('复制素材生成新 assetId 并复制底层文件，修改副本不影响原素材', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '沙发', kind: 'prop' });
    const relative = `prop/${record.id}/sofa.svg`;
    putFile(dataDir, relative);
    service.update({ sourceType: 'global' }, record.id, { file: relative });

    const copy = service.copy({ sourceType: 'global' }, record.id, {
      sourceType: 'project',
      projectId: PROJECT_ID,
      name: '沙发副本',
    });
    makeProject(dataDir);
    expect(copy.id).not.toBe(record.id);
    expect(copy.projectId).toBe(PROJECT_ID);
    expect(copy.sourceType).toBe('project');
    expect(copy.version).toBe(0);
    const copyFile = service.resolveFile({ sourceType: 'project', projectId: PROJECT_ID }, copy.id);
    expect(existsSync(copyFile ?? '')).toBe(true);

    service.update({ sourceType: 'project', projectId: PROJECT_ID }, copy.id, {
      name: '副本改名',
    });
    expect(service.get({ sourceType: 'global' }, record.id).name).toBe('沙发');
    expect(service.listProject(PROJECT_ID)).toHaveLength(1);
  });

  it('有项目引用时禁止删除全局素材并列出项目名，移除实例后可删', () => {
    const dataDir = makeDataDir();
    makeProject(dataDir, '办公室假努力');
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '老王', kind: 'character' });
    service.addReference(PROJECT_ID, record.id, 0, 'global', 'char-1');

    expect(() => service.delete({ sourceType: 'global' }, record.id)).toThrow(
      /办公室假努力.*阻止删除|阻止删除.*办公室假努力/,
    );
    expect(service.findUsages(record.id)).toEqual([
      {
        projectId: PROJECT_ID,
        projectName: '办公室假努力',
        version: 0,
        instances: ['char-1'],
      },
    ]);

    service.removeInstance(PROJECT_ID, record.id, 'char-1');
    expect(service.readReferences(PROJECT_ID).references).toHaveLength(0);
    service.delete({ sourceType: 'global' }, record.id);
    expect(service.listGlobal()).toHaveLength(0);
  });

  it('合并引用保留无法识别的旧条目且不覆盖已固定版本', () => {
    const dataDir = makeDataDir();
    const projectDir = makeProject(dataDir);
    writeFileSync(
      path.join(projectDir, 'references.json'),
      JSON.stringify({ version: 1, assets: [{ legacy: 'unknown-shape' }] }),
      'utf8',
    );
    const service = new AssetLibraryService(dataDir);
    service.mergeReferences(PROJECT_ID, [
      { assetId: 'char-old-wang', version: 3, sourceType: 'global', instances: ['char-1'] },
    ]);
    service.mergeReferences(PROJECT_ID, [
      { assetId: 'char-old-wang', version: 0, sourceType: 'global', instances: ['char-2'] },
    ]);

    const snapshot = service.readReferences(PROJECT_ID);
    expect(snapshot.unknownCount).toBe(1);
    const reference = snapshot.references.find((item) => item.assetId === 'char-old-wang');
    expect(reference?.version).toBe(3);
    expect(reference?.instances).toEqual(['char-1', 'char-2']);
    const raw = JSON.parse(readFileSync(path.join(projectDir, 'references.json'), 'utf8')) as {
      assets: unknown[];
    };
    expect(raw.assets).toHaveLength(2);
  });

  it('拒绝路径穿越与非法素材路径', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '背景', kind: 'scene' });
    expect(() => service.assertSafeRelativePath('../evil.svg')).toThrow(/非法素材路径/);
    expect(() => service.assertSafeRelativePath('/absolute.svg')).toThrow(/非法素材路径/);
    expect(() =>
      service.update({ sourceType: 'global' }, record.id, { file: '../../evil.svg' }),
    ).toThrow(/非法素材路径/);
  });

  it('addGlobalRecords 幂等，不覆盖已有素材', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '客厅', kind: 'scene' });
    expect(service.addGlobalRecords([record])).toBe(0);
    expect(service.listGlobal()).toHaveLength(1);
  });

  it('素材状态来自真实文件系统：文件缺失即 file_error', () => {
    const dataDir = makeDataDir();
    const service = new AssetLibraryService(dataDir);
    const record = service.create({ sourceType: 'global' }, { name: '蛋糕', kind: 'prop' });
    service.update({ sourceType: 'global' }, record.id, { file: `prop/${record.id}/cake.svg` });
    expect(service.status().health.find((h) => h.assetId === record.id)?.health).toBe('file_error');
    putFile(dataDir, `prop/${record.id}/cake.svg`);
    expect(service.status().health.find((h) => h.assetId === record.id)?.health).toBe('complete');
  });
});
