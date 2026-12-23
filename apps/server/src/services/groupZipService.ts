import {
  groupZipManifestSchema,
  groupZipTransferSchema,
  ZIP_ASSETS_DIR,
  ZIP_FORMAT_VERSION,
  ZIP_MANIFEST_FILE,
  assetGroupImportResultSchema,
  type AssetGroupImportRequest,
  type AssetGroupImportResult,
  type GroupZipTransfer,
  type ZipAssetEntry,
  type ZipFileEntry,
} from '@animation/shared';
import { appConfig } from '../config';
import { AppError, errors } from '../errors';
import { decodeBase64Strict } from '../utils/base64';
import { nowIso } from '../utils/ids';
import { readZipArchive, type ZipArchive } from '../utils/zipReader';
import { createZipArchive, type ZipWriteEntry } from '../utils/zipWriter';
import type { ContentStore } from './contentStore';
import { sha256Hex } from './contentStore';
import type { LibraryService } from './libraryService';
import { mimeFromPath } from './libraryService';
import { collectReferencedFiles } from './remap';

function safeZipFileName(groupName: string): string {
  const base = groupName.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'material-group';
  return `${base.slice(0, 100)}.animation-group.zip`;
}

/**
 * 素材组 ZIP 迁移（PRD 13）：
 * - 导出当前可用内容（已发布版本优先，未发布取工作副本当前引用文件），不包含项目 / 剧本 / 时间轴；
 * - 导入必须校验清单、文件哈希与大小，再以全新素材组导入并重建所有稳定 ID；
 * - 任何失败都回滚本次已创建的素材与素材组，不留下半成品。
 */
export class GroupZipService {
  constructor(
    private readonly library: LibraryService,
    private readonly contentStore: ContentStore,
  ) {}

  exportGroup(groupId: string): GroupZipTransfer {
    const group = this.library.requireGroup(groupId);
    const records = this.library
      .groupAssetRecords(groupId)
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const zipEntries: ZipWriteEntry[] = [];
    const assets: ZipAssetEntry[] = [];
    const kinds: Record<'character' | 'scene' | 'prop', number> = { character: 0, scene: 0, prop: 0 };
    let fileCount = 0;

    for (const record of records) {
      let descriptor: unknown;
      const files: ZipFileEntry[] = [];
      const buffers = new Map<string, Buffer>();
      if (record.currentVersion > 0) {
        const manifest = this.library.requireVersionManifest(record.assetId, record.currentVersion);
        descriptor = manifest.descriptor;
        for (const file of manifest.files) {
          files.push({
            path: file.path,
            sha256: file.hash,
            size: file.size,
            mime: file.mime,
            ...(file.width ? { width: file.width } : {}),
            ...(file.height ? { height: file.height } : {}),
          });
          buffers.set(file.path, this.contentStore.read(file.hash));
        }
      } else {
        descriptor = this.library.getDraftDescriptor(record.assetId);
        const refs = collectReferencedFiles(record.kind, descriptor).slice().sort();
        const index = this.library.listDraftFiles(record.assetId);
        for (const ref of refs) {
          const buffer = this.library.readDraftFileBuffer(record.assetId, ref);
          const meta = index.find((item) => item.path === ref);
          files.push({
            path: ref,
            sha256: sha256Hex(buffer),
            size: buffer.length,
            mime: meta?.mime ?? mimeFromPath(ref),
            ...(meta?.width ? { width: meta.width } : {}),
            ...(meta?.height ? { height: meta.height } : {}),
          });
          buffers.set(ref, buffer);
        }
      }
      assets.push({
        assetId: record.assetId,
        kind: record.kind,
        name: record.name,
        description: record.description,
        tags: [...record.tags],
        descriptor: descriptor as Record<string, unknown>,
        files,
      });
      kinds[record.kind] += 1;
      for (const file of files) {
        zipEntries.push({
          path: `${ZIP_ASSETS_DIR}/${record.assetId}/${file.path}`,
          buffer: buffers.get(file.path) as Buffer,
        });
        fileCount += 1;
      }
    }

    const manifest = groupZipManifestSchema.parse({
      formatVersion: ZIP_FORMAT_VERSION,
      exportedAt: nowIso(),
      app: 'animation-video',
      appVersion: appConfig.appVersion,
      group: { name: group.name, description: group.description, cover: group.cover },
      assets,
    });
    const zipEntriesWithManifest: ZipWriteEntry[] = [
      { path: ZIP_MANIFEST_FILE, buffer: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
      ...zipEntries,
    ];
    let zip: Buffer;
    try {
      zip = createZipArchive(zipEntriesWithManifest);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? `导出 ZIP 失败：${cause.message}` : '导出 ZIP 失败。');
    }
    return groupZipTransferSchema.parse({
      filename: safeZipFileName(group.name),
      base64: zip.toString('base64'),
      summary: {
        formatVersion: ZIP_FORMAT_VERSION,
        groupName: group.name,
        assetCount: records.length,
        fileCount,
        kinds,
      },
    });
  }

  importGroup(request: AssetGroupImportRequest): AssetGroupImportResult {
    let archive: ZipArchive;
    try {
      archive = readZipArchive(decodeBase64Strict(request.base64, 'ZIP 文件'));
    } catch (cause) {
      throw errors.importFailed(cause instanceof Error ? cause.message : 'ZIP 文件无法读取。');
    }
    const entries = new Map(archive.entries.map((entry) => [entry.path, entry.buffer]));
    const manifestBuffer = entries.get(ZIP_MANIFEST_FILE);
    if (!manifestBuffer) throw errors.importFailed('导入包缺少 manifest.json。');
    let manifestRaw: unknown;
    try {
      manifestRaw = JSON.parse(manifestBuffer.toString('utf8')) as unknown;
    } catch {
      throw errors.importFailed('导入包 manifest.json 不是合法的 JSON。');
    }
    const parsedManifest = groupZipManifestSchema.safeParse(manifestRaw);
    if (!parsedManifest.success) {
      const issue = parsedManifest.error.issues[0];
      throw errors.importFailed(`导入包格式不正确：${issue ? issue.message : '清单校验失败'}`);
    }
    const manifest = parsedManifest.data;
    if (manifest.assets.length === 0) throw errors.importFailed('导入包中没有任何素材。');

    const prepared: Array<{
      entry: ZipAssetEntry;
      files: Array<{ path: string; buffer: Buffer; mime: string; width?: number; height?: number }>;
    }> = [];
    for (const asset of manifest.assets) {
      const files: Array<{ path: string; buffer: Buffer; mime: string; width?: number; height?: number }> = [];
      for (const file of asset.files) {
        const zipPath = `${ZIP_ASSETS_DIR}/${asset.assetId}/${file.path}`;
        const buffer = entries.get(zipPath);
        if (!buffer) {
          throw errors.importFailed(`导入包缺少素材文件：${asset.name}（${file.path}）。`);
        }
        if (buffer.length !== file.size || sha256Hex(buffer) !== file.sha256) {
          throw errors.importFailed(`导入包文件校验失败：${asset.name}（${file.path}），文件可能已损坏或被篡改。`);
        }
        files.push({
          path: file.path,
          buffer,
          mime: file.mime,
          ...(file.width ? { width: file.width } : {}),
          ...(file.height ? { height: file.height } : {}),
        });
      }
      prepared.push({ entry: asset, files });
    }

    const groupName = manifest.group.name.trim().slice(0, 80) || '导入素材组';
    const group = this.library.createGroup({ name: groupName, description: manifest.group.description });
    const createdAssetIds: string[] = [];
    const resultAssets: AssetGroupImportResult['assets'] = [];
    try {
      for (const { entry, files } of prepared) {
        const detail = this.library.createAssetWithContent({
          kind: entry.kind,
          name: entry.name,
          description: entry.description,
          tags: entry.tags,
          groupId: group.groupId,
          descriptor: entry.descriptor,
          files,
          publishNote: '从素材组 ZIP 导入',
        });
        createdAssetIds.push(detail.record.assetId);
        resultAssets.push({ assetId: detail.record.assetId, kind: entry.kind, name: detail.record.name });
      }
    } catch (cause) {
      this.library.rollbackGroupImport(group.groupId, createdAssetIds);
      if (cause instanceof AppError) throw cause;
      throw errors.importFailed(
        `导入素材组失败：${cause instanceof Error ? cause.message : '未知错误'}`,
      );
    }
    this.library.notifyChange();
    return assetGroupImportResultSchema.parse({
      group: this.library.getGroupSummary(group.groupId),
      assets: resultAssets,
    });
  }
}
