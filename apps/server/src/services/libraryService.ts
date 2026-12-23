import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  assetDetailSchema,
  assetFileEntrySchema,
  assetFileRefPathSchema,
  assetGroupIndexSchema,
  assetGroupSchema,
  assetGroupSummarySchema,
  assetLibraryIndexSchema,
  assetRecordSchema,
  assetVersionManifestSchema,
  assetVersionRefSchema,
  characterAssetSchema,
  createDefaultImageProfile,
  propAssetSchema,
  sceneAssetSchema,
  type AssetDetail,
  type AssetFileEntry,
  type AssetGroup,
  type AssetGroupSummary,
  type AssetKind,
  type AssetRecord,
  type AssetVersionManifestBase,
  type CharacterAsset,
  type CopyAssetGroupRequest,
  type CreateAssetGroupRequest,
  type CreateAssetRequest,
  type Project,
  type ProjectStage,
  type PropAsset,
  type SceneAsset,
  type UpdateAssetGroupRequest,
  type UploadAssetFileRequest,
  type UploadedAssetFile,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import { decodeBase64Strict } from '../utils/base64';
import { canonicalJson } from '../utils/canonicalJson';
import { newId, nowIso } from '../utils/ids';
import { validateImage } from '../utils/imageValidation';
import { parseOrThrow } from '../utils/parse';
import { sha256Hex, type ContentStore } from './contentStore';
import { collectReferencedFiles, remapAssetIds } from './remap';
import type { ProjectStore } from './projectStore';

/** 工作副本文件索引条目（library/<assetId>/files-index.json）。 */
const draftFileSchema = z.object({
  path: assetFileRefPathSchema,
  size: z.number().int().nonnegative(),
  mime: z.string().min(1).max(80),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type DraftFile = z.infer<typeof draftFileSchema>;
const draftFileIndexSchema = z.array(draftFileSchema);

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

export function mimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

function schemaForKind(kind: AssetKind): z.ZodTypeAny {
  if (kind === 'character') return characterAssetSchema;
  if (kind === 'prop') return propAssetSchema;
  return sceneAssetSchema;
}

function loadIndex<S extends z.ZodTypeAny>(file: string, schema: S, fallback: () => z.output<S>): z.output<S> {
  if (!existsSync(file)) return fallback();
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  return parseOrThrow(schema, raw, '素材库索引校验失败');
}

/** 去掉描述符中的时间戳，用于计算与保存时间无关的内容哈希。 */
function descriptorWithoutTimestamps(descriptor: unknown): unknown {
  const copy = structuredClone(descriptor) as Record<string, unknown>;
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

export interface CreateAssetWithContentInput {
  kind: AssetKind;
  name: string;
  description?: string;
  tags?: string[];
  groupId: string;
  descriptor: unknown;
  files: Array<{
    path: string;
    buffer: Buffer;
    mime: string;
    width?: number;
    height?: number;
  }>;
  /** 传入说明则尝试发布 v1；null/undefined 表示仅保存为工作副本。 */
  publishNote?: string | null;
}

export interface ProjectAssetReference {
  projectId: string;
  projectName: string;
}

/**
 * 素材库（PRD 9.1 / 9.2 / 10 / 13）：
 * - 素材组（groups.json）与素材（library/library.json）索引；
 * - 工作副本：library/<assetId>/descriptor.json + files/<hash>.<ext>；
 * - 已发布版本：不可变清单 versions/<assetId>/v<N>.json，文件内容进 ContentStore；
 * - 素材文件是统一文件系统的事实来源；复制素材组 / ZIP 导入必须重建全部稳定 ID。
 */
export class LibraryService {
  readonly dataDir: string;
  private readonly groupsFile: string;
  private readonly libraryIndexFile: string;
  private readonly libraryRoot: string;
  private readonly versionsRoot: string;
  private readonly trashRoot: string;
  private groupIndex: { version: 1; updatedAt: string; groups: AssetGroup[] };
  private libraryIndex: { version: 1; updatedAt: string; assets: AssetRecord[] };
  private changeHook: (() => void) | null = null;

  constructor(
    dataDir: string,
    private readonly contentStore: ContentStore,
    private readonly store?: ProjectStore,
  ) {
    this.dataDir = path.resolve(dataDir);
    this.groupsFile = path.join(this.dataDir, 'groups.json');
    this.libraryIndexFile = path.join(this.dataDir, 'library', 'library.json');
    this.libraryRoot = path.join(this.dataDir, 'library');
    this.versionsRoot = path.join(this.dataDir, 'versions');
    this.trashRoot = path.join(this.dataDir, '.trash');
    mkdirSync(this.libraryRoot, { recursive: true });
    mkdirSync(this.versionsRoot, { recursive: true });
    this.groupIndex = loadIndex(this.groupsFile, assetGroupIndexSchema, () => ({
      version: 1 as const,
      updatedAt: nowIso(),
      groups: [],
    }));
    this.libraryIndex = loadIndex(this.libraryIndexFile, assetLibraryIndexSchema, () => ({
      version: 1 as const,
      updatedAt: nowIso(),
      assets: [],
    }));
  }

  /** 素材新增 / 保存 / 发布 / 删除后通知上层（项目素材清单同步）。 */
  setChangeHook(hook: (() => void) | null): void {
    this.changeHook = hook;
  }

  notifyChange(): void {
    if (this.changeHook) this.changeHook();
  }

  // ───────────────────────────── 素材组 ─────────────────────────────

  listGroups(): AssetGroupSummary[] {
    return this.groupIndex.groups
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
      .map((group) => this.summarize(group));
  }

  getGroup(groupId: string): AssetGroup {
    return this.requireGroup(groupId);
  }

  requireGroup(groupId: string): AssetGroup {
    const group = this.groupIndex.groups.find((item) => item.groupId === groupId);
    if (!group) throw errors.notFound('素材组不存在或已被删除。');
    return group;
  }

  createGroup(request: CreateAssetGroupRequest): AssetGroupSummary {
    const now = nowIso();
    const group = assetGroupSchema.parse({
      groupId: newId('group'),
      name: request.name,
      description: request.description ?? '',
      cover: '',
      sortOrder: this.nextGroupSortOrder(),
      createdAt: now,
      updatedAt: now,
    });
    this.groupIndex = { version: 1, updatedAt: now, groups: [...this.groupIndex.groups, group] };
    this.saveGroups();
    return this.summarize(group);
  }

  updateGroup(groupId: string, request: UpdateAssetGroupRequest): AssetGroupSummary {
    const group = this.requireGroup(groupId);
    const now = nowIso();
    const updated = assetGroupSchema.parse({
      ...group,
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.description !== undefined ? { description: request.description } : {}),
      ...(request.cover !== undefined ? { cover: request.cover } : {}),
      updatedAt: now,
    });
    this.groupIndex = {
      version: 1,
      updatedAt: now,
      groups: this.groupIndex.groups.map((item) => (item.groupId === groupId ? updated : item)),
    };
    this.saveGroups();
    return this.summarize(updated);
  }

  deleteGroup(groupId: string): void {
    this.requireGroup(groupId);
    const assetCount = this.libraryIndex.assets.filter((asset) => asset.groupId === groupId).length;
    if (assetCount > 0) {
      throw errors.conflict(`素材组内仍有 ${assetCount} 个素材，请先移除或删除后再删除素材组。`);
    }
    const linked = this.linkedProjects(groupId);
    if (linked.length > 0) {
      throw errors.conflict(`素材组已被项目「${linked[0].name}」关联，请先解除项目关联后再删除。`);
    }
    const now = nowIso();
    this.groupIndex = {
      version: 1,
      updatedAt: now,
      groups: this.groupIndex.groups.filter((item) => item.groupId !== groupId),
    };
    this.saveGroups();
  }

  /** 复制素材组：重建组内所有稳定 ID，绝不与源素材共用；已发布素材复制为 v1。 */
  copyGroup(groupId: string, request: CopyAssetGroupRequest): AssetGroupSummary {
    const source = this.requireGroup(groupId);
    const now = nowIso();
    const newGroup = assetGroupSchema.parse({
      groupId: newId('group'),
      name: request.name ?? `${source.name} 副本`,
      description: source.description,
      cover: source.cover,
      sortOrder: this.nextGroupSortOrder(),
      createdAt: now,
      updatedAt: now,
    });
    this.groupIndex = { version: 1, updatedAt: now, groups: [...this.groupIndex.groups, newGroup] };
    this.saveGroups();
    const createdAssetIds: string[] = [];
    try {
      const records = this.groupAssetRecords(groupId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const sourceRecord of records) {
        const descriptor = this.getDraftDescriptor(sourceRecord.assetId);
        const refs = collectReferencedFiles(sourceRecord.kind, descriptor);
        const index = this.listDraftFiles(sourceRecord.assetId);
        const files = refs.map((ref) => {
          const buffer = this.readAssetRelative(sourceRecord.assetId, ref);
          const meta = index.find((item) => item.path === ref);
          return {
            path: ref,
            buffer,
            mime: meta?.mime ?? mimeFromPath(ref),
            ...(meta?.width ? { width: meta.width } : {}),
            ...(meta?.height ? { height: meta.height } : {}),
          };
        });
        const detail = this.createAssetWithContent({
          kind: sourceRecord.kind,
          name: sourceRecord.name,
          description: sourceRecord.description,
          tags: [...sourceRecord.tags],
          groupId: newGroup.groupId,
          descriptor,
          files,
          publishNote: sourceRecord.currentVersion > 0 ? `复制自素材组「${source.name}」` : null,
        });
        createdAssetIds.push(detail.record.assetId);
      }
    } catch (cause) {
      for (const assetId of createdAssetIds) this.dropAsset(assetId, 'purge');
      this.groupIndex = {
        version: 1,
        updatedAt: nowIso(),
        groups: this.groupIndex.groups.filter((item) => item.groupId !== newGroup.groupId),
      };
      this.saveGroups();
      throw cause;
    }
    this.notifyChange();
    return this.summarize(this.requireGroup(newGroup.groupId));
  }

  groupAssetRecords(groupId: string): AssetRecord[] {
    return this.libraryIndex.assets.filter((asset) => asset.groupId === groupId);
  }

  getGroupSummary(groupId: string): AssetGroupSummary {
    return this.summarize(this.requireGroup(groupId));
  }

  /** ZIP 导入失败时回滚已创建的素材与素材组（仅用于本次导入创建的内容）。 */
  rollbackGroupImport(groupId: string, assetIds: readonly string[]): void {
    for (const assetId of assetIds) {
      try {
        this.dropAsset(assetId, 'purge');
      } catch {
        // 回滚尽力清理，不覆盖主错误
      }
    }
    this.groupIndex = {
      version: 1,
      updatedAt: nowIso(),
      groups: this.groupIndex.groups.filter((group) => group.groupId !== groupId),
    };
    this.saveGroups();
  }

  // ───────────────────────────── 素材 ─────────────────────────────

  listAssets(filter?: { kind?: AssetKind; groupId?: string }): AssetRecord[] {
    return this.libraryIndex.assets
      .filter((asset) => (filter?.kind ? asset.kind === filter.kind : true))
      .filter((asset) => (filter?.groupId ? asset.groupId === filter.groupId : true))
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
  }

  getRecord(assetId: string): AssetRecord {
    const record = this.libraryIndex.assets.find((item) => item.assetId === assetId);
    if (!record) throw errors.assetNotFound('素材不存在或已被删除。');
    return record;
  }

  getDetail(assetId: string): AssetDetail {
    const record = this.getRecord(assetId);
    const descriptor = this.getDraftDescriptor(assetId);
    const draftFiles = this.listDraftFiles(assetId);
    let published = false;
    try {
      const entries = this.referencedEntries(record.kind, descriptor, assetId);
      published =
        record.currentVersion > 0 &&
        entries.length > 0 &&
        this.contentHashOf(record.kind, descriptor, entries) === record.publishedHash;
    } catch {
      published = false;
    }
    const group = this.groupIndex.groups.find((item) => item.groupId === record.groupId);
    return assetDetailSchema.parse({
      record,
      descriptor,
      draftFiles,
      published,
      groupName: group?.name ?? '',
    });
  }

  createAsset(request: CreateAssetRequest): AssetDetail {
    const group = this.requireGroup(request.groupId);
    const now = nowIso();
    const assetId = newId('asset');
    const description = request.description ?? '';
    let descriptor: CharacterAsset | PropAsset | SceneAsset;
    if (request.kind === 'character') {
      descriptor = parseOrThrow(
        characterAssetSchema,
        {
          assetId,
          kind: 'character',
          groupId: group.groupId,
          name: request.name,
          description,
          tags: [],
          defaultAnimationMode: 'image',
          cover: '',
          image: createDefaultImageProfile(),
          createdAt: now,
          updatedAt: now,
        },
        '人物素材描述符不合法',
      );
    } else if (request.kind === 'prop') {
      descriptor = parseOrThrow(
        propAssetSchema,
        {
          assetId,
          kind: 'prop',
          groupId: group.groupId,
          name: request.name,
          description,
          tags: [],
          category: '',
          image: null,
          cover: '',
          anchorX: 0.5,
          anchorY: 1,
          defaultWidth: 320,
          defaultHeight: 180,
          anchors: [],
          occlusion: { back: null, front: null },
          createdAt: now,
          updatedAt: now,
        },
        '道具素材描述符不合法',
      );
    } else {
      descriptor = parseOrThrow(
        sceneAssetSchema,
        {
          assetId,
          kind: 'scene',
          groupId: group.groupId,
          name: request.name,
          description,
          tags: [],
          background: null,
          cover: '',
          createdAt: now,
          updatedAt: now,
        },
        '场景素材描述符不合法',
      );
    }
    const dir = this.assetDir(assetId);
    mkdirSync(path.join(dir, 'files'), { recursive: true });
    atomicWriteJson(path.join(dir, 'descriptor.json'), descriptor);
    atomicWriteJson(path.join(dir, 'files-index.json'), []);
    const record = assetRecordSchema.parse({
      assetId,
      kind: request.kind,
      groupId: group.groupId,
      name: request.name,
      description,
      tags: [],
      currentVersion: 0,
      publishedHash: null,
      draftUpdatedAt: now,
      versions: [],
      createdAt: now,
      updatedAt: now,
    });
    this.libraryIndex = { version: 1, updatedAt: now, assets: [...this.libraryIndex.assets, record] };
    this.saveLibrary();
    this.notifyChange();
    return this.getDetail(assetId);
  }

  saveDescriptor(assetId: string, rawDescriptor: unknown): AssetDetail {
    const record = this.getRecord(assetId);
    const descriptor = parseOrThrow(schemaForKind(record.kind), rawDescriptor, '素材描述符不合法');
    if (descriptor.assetId !== assetId) throw errors.validation('描述符中的 assetId 与素材不一致。');
    if (descriptor.groupId !== record.groupId) throw errors.validation('不能通过描述符修改素材所属的素材组。');
    const known = new Set(this.listDraftFiles(assetId).map((item) => item.path));
    for (const ref of collectReferencedFiles(record.kind, descriptor)) {
      if (!known.has(ref)) throw errors.validation(`描述符引用了尚未上传的文件：${ref}`);
    }
    const now = nowIso();
    const normalized = { ...descriptor, createdAt: record.createdAt, updatedAt: now };
    atomicWriteJson(path.join(this.assetDir(assetId), 'descriptor.json'), normalized);
    const updated = assetRecordSchema.parse({
      ...record,
      name: descriptor.name,
      description: descriptor.description,
      tags: descriptor.tags,
      draftUpdatedAt: now,
      updatedAt: now,
    });
    this.replaceRecord(updated);
    this.saveLibrary();
    this.notifyChange();
    return this.getDetail(assetId);
  }

  uploadFile(assetId: string, request: UploadAssetFileRequest): UploadedAssetFile {
    this.getRecord(assetId);
    let buffer: Buffer;
    try {
      buffer = decodeBase64Strict(request.base64, '图片');
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : '图片内容不是合法的 Base64 编码。');
    }
    let validated;
    try {
      validated = validateImage(buffer, request.filename);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : '图片校验失败。');
    }
    const hash = sha256Hex(buffer);
    const relPath = `files/${hash.slice(0, 16)}.${validated.extension}`;
    const dir = this.assetDir(assetId);
    const absolute = this.resolveInside(dir, relPath);
    mkdirSync(path.dirname(absolute), { recursive: true });
    if (!existsSync(absolute)) atomicWriteBuffer(absolute, buffer);
    const width = validated.width > 0 ? validated.width : undefined;
    const height = validated.height > 0 ? validated.height : undefined;
    const entry: DraftFile = draftFileSchema.parse({
      path: relPath,
      size: buffer.length,
      mime: validated.mime,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    });
    const index = this.listDraftFiles(assetId).filter((item) => item.path !== relPath);
    atomicWriteJson(path.join(dir, 'files-index.json'), draftFileIndexSchema.parse([...index, entry]));
    return {
      path: entry.path,
      size: entry.size,
      mime: entry.mime,
      ...(entry.width ? { width: entry.width } : {}),
      ...(entry.height ? { height: entry.height } : {}),
    };
  }

  publishAsset(assetId: string, note = ''): { record: AssetRecord; unchanged: boolean } {
    const result = this.publishAssetInternal(assetId, note);
    this.notifyChange();
    return result;
  }

  private publishAssetInternal(assetId: string, note: string): { record: AssetRecord; unchanged: boolean } {
    const record = this.getRecord(assetId);
    const descriptor = this.getDraftDescriptor(assetId);
    const entries = this.referencedEntries(record.kind, descriptor, assetId);
    if (entries.length === 0) {
      throw errors.validation('素材尚未引用任何图片文件，无法发布。');
    }
    const contentHash = this.contentHashOf(record.kind, descriptor, entries);
    if (record.currentVersion > 0 && record.publishedHash === contentHash) {
      return { record, unchanged: true };
    }
    for (const entry of entries) {
      const buffer = this.readAssetRelative(assetId, entry.path);
      const stored = this.contentStore.put(buffer);
      if (stored.hash !== entry.hash) {
        throw errors.io(`素材文件内容在发布期间发生变化：${entry.path}`);
      }
    }
    const versionNumber = record.currentVersion + 1;
    const createdAt = nowIso();
    const versionId = `v${versionNumber}-${contentHash.slice(0, 8)}`;
    const manifest = parseOrThrow(
      assetVersionManifestSchema,
      {
        assetId,
        kind: record.kind,
        groupId: record.groupId,
        versionNumber,
        versionId,
        contentHash,
        createdAt,
        note: note.trim().slice(0, 300),
        descriptor,
        files: entries,
      },
      '素材版本清单不合法',
    );
    const manifestFile = path.join(this.versionsRoot, assetId, `v${versionNumber}.json`);
    if (existsSync(manifestFile)) {
      throw errors.io(`已发布版本文件已存在，拒绝覆盖：${assetId} v${versionNumber}`);
    }
    mkdirSync(path.dirname(manifestFile), { recursive: true });
    atomicWriteJson(manifestFile, manifest);
    const ref = assetVersionRefSchema.parse({
      versionNumber,
      versionId,
      contentHash,
      createdAt,
      note: manifest.note,
    });
    const updated = assetRecordSchema.parse({
      ...record,
      currentVersion: versionNumber,
      publishedHash: contentHash,
      versions: [...record.versions, ref],
      updatedAt: createdAt,
    });
    this.replaceRecord(updated);
    this.saveLibrary();
    return { record: updated, unchanged: false };
  }

  findVersionManifest(assetId: string, versionNumber: number): AssetVersionManifestBase | null {
    if (!Number.isInteger(versionNumber) || versionNumber <= 0) return null;
    const file = path.join(this.versionsRoot, assetId, `v${versionNumber}.json`);
    if (!existsSync(file)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io(`素材版本清单无法读取：${assetId} v${versionNumber}`, cause);
    }
    const parsed = assetVersionManifestSchema.safeParse(raw);
    if (!parsed.success) return null;
    const manifest = parsed.data;
    if (manifest.assetId !== assetId || manifest.versionNumber !== versionNumber) return null;
    return manifest as AssetVersionManifestBase;
  }

  requireVersionManifest(assetId: string, versionNumber: number): AssetVersionManifestBase {
    const manifest = this.findVersionManifest(assetId, versionNumber);
    if (!manifest) throw errors.versionUnresolved(`素材版本不存在：${assetId} v${versionNumber}`);
    return manifest;
  }

  readVersionFileBuffer(assetId: string, versionNumber: number, filePath: string): Buffer {
    const manifest = this.requireVersionManifest(assetId, versionNumber);
    const entry = manifest.files.find((item) => item.path === filePath);
    if (!entry) throw errors.notFound('已发布版本中不存在该文件。');
    return this.contentStore.read(entry.hash);
  }

  listDraftFiles(assetId: string): DraftFile[] {
    const file = path.join(this.assetDir(assetId), 'files-index.json');
    if (!existsSync(file)) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('素材工作副本文件索引无法读取。', cause);
    }
    const parsed = draftFileIndexSchema.safeParse(raw);
    return parsed.success ? parsed.data : [];
  }

  getDraftDescriptor(assetId: string): CharacterAsset | PropAsset | SceneAsset {
    const record = this.getRecord(assetId);
    const file = path.join(this.assetDir(assetId), 'descriptor.json');
    if (!existsSync(file)) throw errors.io(`素材描述符文件缺失：${assetId}`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('素材描述符无法读取，文件可能已损坏。', cause);
    }
    const descriptor = parseOrThrow(schemaForKind(record.kind), raw, '素材描述符校验失败');
    if (descriptor.kind !== record.kind) throw errors.io('素材描述符类型与索引不一致。');
    return descriptor;
  }

  readDraftFileBuffer(assetId: string, filePath: string): Buffer {
    this.getRecord(assetId);
    const parsed = parseOrThrow(assetFileRefPathSchema, filePath, '素材文件路径不合法');
    return this.readAssetRelative(assetId, parsed);
  }

  deleteAsset(assetId: string): void {
    this.getRecord(assetId);
    const refs = this.projectReferencesOf(assetId);
    if (refs.length > 0) {
      throw errors.assetReferenced(
        `素材正被项目「${refs[0].projectName}」引用，无法删除。请先在项目中移除引用或解除素材组关联。`,
      );
    }
    this.dropAsset(assetId, 'trash');
    this.notifyChange();
  }

  /** 供 ZIP 导入 / 复制素材组使用：以给定内容创建素材并重建全部稳定 ID。 */
  createAssetWithContent(input: CreateAssetWithContentInput): AssetDetail {
    const group = this.requireGroup(input.groupId);
    const assetId = newId('asset');
    const now = nowIso();
    const remapped = remapAssetIds(input.kind, input.descriptor, assetId, group.groupId);
    const named = parseOrThrow(
      schemaForKind(input.kind),
      {
        ...remapped,
        name: input.name,
        description: input.description ?? '',
        tags: input.tags ?? [],
        createdAt: now,
        updatedAt: now,
      },
      '素材描述符不合法',
    );
    const provided = new Map<string, CreateAssetWithContentInput['files'][number]>();
    for (const file of input.files) {
      const parsedPath = parseOrThrow(assetFileRefPathSchema, file.path, '素材文件路径不合法');
      provided.set(parsedPath, { ...file, path: parsedPath });
    }
    for (const ref of collectReferencedFiles(input.kind, named)) {
      if (!provided.has(ref)) throw errors.validation(`素材引用的文件缺失：${ref}`);
    }
    const dir = this.assetDir(assetId);
    mkdirSync(path.join(dir, 'files'), { recursive: true });
    const draftFiles: DraftFile[] = [];
    for (const file of provided.values()) {
      const absolute = this.resolveInside(dir, file.path);
      mkdirSync(path.dirname(absolute), { recursive: true });
      atomicWriteBuffer(absolute, file.buffer);
      draftFiles.push(
        draftFileSchema.parse({
          path: file.path,
          size: file.buffer.length,
          mime: file.mime,
          ...(file.width ? { width: file.width } : {}),
          ...(file.height ? { height: file.height } : {}),
        }),
      );
    }
    atomicWriteJson(path.join(dir, 'descriptor.json'), named);
    atomicWriteJson(path.join(dir, 'files-index.json'), draftFileIndexSchema.parse(draftFiles));
    const record = assetRecordSchema.parse({
      assetId,
      kind: input.kind,
      groupId: group.groupId,
      name: named.name,
      description: named.description,
      tags: named.tags,
      currentVersion: 0,
      publishedHash: null,
      draftUpdatedAt: now,
      versions: [],
      createdAt: now,
      updatedAt: now,
    });
    this.libraryIndex = {
      version: 1,
      updatedAt: now,
      assets: [...this.libraryIndex.assets, record],
    };
    this.saveLibrary();
    try {
      if (input.publishNote !== undefined && input.publishNote !== null) {
        if (collectReferencedFiles(input.kind, named).length > 0) {
          this.publishAssetInternal(assetId, input.publishNote);
        }
      }
    } catch (cause) {
      this.dropAsset(assetId, 'purge');
      throw cause;
    }
    return this.getDetail(assetId);
  }

  projectReferencesOf(assetId: string): ProjectAssetReference[] {
    if (!this.store) return [];
    const refs: ProjectAssetReference[] = [];
    for (const project of this.store.listProjects()) {
      let stage: ProjectStage;
      try {
        stage = this.store.readStage(project.id);
      } catch {
        continue;
      }
      const referenced = stage.scenes.some(
        (scene) =>
          scene.backgroundAssetId === assetId ||
          scene.objects.some((object) => object.assetId === assetId) ||
          scene.characters.some((character) => character.characterId === assetId),
      );
      if (referenced) refs.push({ projectId: project.id, projectName: project.name });
    }
    return refs;
  }

  // ───────────────────────────── 内部工具 ─────────────────────────────

  private linkedProjects(groupId: string): Project[] {
    if (!this.store) return [];
    return this.store.listProjects().filter((project) => project.linkedGroupIds.includes(groupId));
  }

  private summarize(group: AssetGroup): AssetGroupSummary {
    const assets = this.libraryIndex.assets.filter((asset) => asset.groupId === group.groupId);
    const projects = this.linkedProjects(group.groupId);
    return assetGroupSummarySchema.parse({
      ...group,
      assetCount: assets.length,
      characterCount: assets.filter((asset) => asset.kind === 'character').length,
      sceneCount: assets.filter((asset) => asset.kind === 'scene').length,
      propCount: assets.filter((asset) => asset.kind === 'prop').length,
      projectIds: projects.map((project) => project.id),
      projectNames: projects.map((project) => project.name),
    });
  }

  private nextGroupSortOrder(): number {
    return this.groupIndex.groups.reduce((max, group) => Math.max(max, group.sortOrder), 0) + 1;
  }

  private saveGroups(): void {
    atomicWriteJson(this.groupsFile, assetGroupIndexSchema.parse(this.groupIndex));
  }

  private saveLibrary(): void {
    atomicWriteJson(this.libraryIndexFile, assetLibraryIndexSchema.parse(this.libraryIndex));
  }

  private replaceRecord(record: AssetRecord): void {
    this.libraryIndex = {
      version: 1,
      updatedAt: nowIso(),
      assets: this.libraryIndex.assets.map((item) => (item.assetId === record.assetId ? record : item)),
    };
  }

  private assetDir(assetId: string): string {
    return path.join(this.libraryRoot, assetId);
  }

  private resolveInside(root: string, relative: string): string {
    const resolvedRoot = path.resolve(root);
    const resolved = path.resolve(resolvedRoot, relative);
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
      throw errors.validation('素材文件路径越界。');
    }
    return resolved;
  }

  private readAssetRelative(assetId: string, relative: string): Buffer {
    const absolute = this.resolveInside(this.assetDir(assetId), relative);
    if (!existsSync(absolute)) {
      throw errors.validation(`素材引用的文件不存在：${relative}`);
    }
    return readFileSync(absolute);
  }

  private referencedEntries(
    kind: AssetKind,
    descriptor: unknown,
    assetId: string,
  ): AssetFileEntry[] {
    const refs = collectReferencedFiles(kind, descriptor).slice().sort();
    const index = this.listDraftFiles(assetId);
    return refs.map((ref) => {
      const buffer = this.readAssetRelative(assetId, ref);
      const meta = index.find((item) => item.path === ref);
      return assetFileEntrySchema.parse({
        path: ref,
        hash: sha256Hex(buffer),
        size: buffer.length,
        mime: meta?.mime ?? mimeFromPath(ref),
        ...(meta?.width ? { width: meta.width } : {}),
        ...(meta?.height ? { height: meta.height } : {}),
      });
    });
  }

  private contentHashOf(
    kind: AssetKind,
    descriptor: unknown,
    entries: readonly AssetFileEntry[],
  ): string {
    return sha256Hex(
      canonicalJson({
        kind,
        descriptor: descriptorWithoutTimestamps(descriptor),
        files: entries,
      }),
    );
  }

  private dropAsset(assetId: string, mode: 'trash' | 'purge'): void {
    const now = nowIso();
    const dirs = [this.assetDir(assetId), path.join(this.versionsRoot, assetId)];
    if (mode === 'trash') {
      mkdirSync(this.trashRoot, { recursive: true });
      const stamp = `${Date.now()}-${newId('del')}`;
      for (const dir of dirs) {
        if (existsSync(dir)) {
          const label = path.basename(path.dirname(dir));
          renameSync(dir, path.join(this.trashRoot, `${label}-${path.basename(dir)}-${stamp}`));
        }
      }
    } else {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
    this.libraryIndex = {
      version: 1,
      updatedAt: now,
      assets: this.libraryIndex.assets.filter((item) => item.assetId !== assetId),
    };
    this.saveLibrary();
  }
}
