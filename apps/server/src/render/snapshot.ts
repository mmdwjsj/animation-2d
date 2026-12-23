import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  assetFileEntrySchema,
  assetKindSchema,
  audioAssetSchema,
  projectSchema,
  projectStageSchema,
  renderConfigSchema,
  stableIdSchema,
  type AssetFileEntry,
  type AssetKind,
  type AudioAsset,
  type Project,
  type ProjectStage,
  type RenderConfig,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteJson } from '../utils/atomicWrite';
import { nowIso } from '../utils/ids';
import type { ContentStore } from '../services/contentStore';
import type { LibraryService } from '../services/libraryService';
import type { MaterialService } from '../services/materialService';
import type { ProjectStore } from '../services/projectStore';
import { pickExportScenes } from './sceneSpans';

/**
 * 导出快照（PRD 9.4）：每次导出任务固定一个不可变快照，记录任务开始时的
 * 项目元数据、舞台、素材版本与音频文件；渲染只读快照内容，
 * 后续素材再发布或舞台再编辑都不会影响已开始的导出任务。
 */

export const SNAPSHOT_ID_PATTERN = /^snap-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const snapshotAssetSchema = z.object({
  assetId: stableIdSchema,
  kind: assetKindSchema,
  versionNumber: z.number().int().positive(),
  versionId: z.string().min(1).max(80),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  descriptor: z.record(z.unknown()),
  files: z.array(assetFileEntrySchema).min(1),
});
export type SnapshotAsset = z.infer<typeof snapshotAssetSchema>;

export const snapshotAudioEntrySchema = z.object({
  asset: audioAssetSchema,
  /** 相对快照目录的 wav 路径（快照创建时已复制，保证不可变）。 */
  file: z.string().regex(/^audio\/[a-zA-Z0-9_-]+\.wav$/),
});
export type SnapshotAudioEntry = z.infer<typeof snapshotAudioEntrySchema>;

export const exportSnapshotSchema = z.object({
  version: z.literal(1),
  snapshotId: z.string().regex(SNAPSHOT_ID_PATTERN),
  projectId: z.string().uuid(),
  createdAt: z.string().datetime(),
  project: projectSchema,
  stage: projectStageSchema,
  config: renderConfigSchema,
  assets: z.record(z.string(), snapshotAssetSchema),
  audio: z.array(snapshotAudioEntrySchema),
});
export type ExportSnapshot = z.infer<typeof exportSnapshotSchema>;

export interface CreateSnapshotInput {
  store: ProjectStore;
  material: MaterialService;
  library: LibraryService;
  contentStore: ContentStore;
  projectId: string;
  config: RenderConfig;
}

export interface CreatedSnapshot {
  snapshot: ExportSnapshot;
  snapshotDir: string;
}

export function newSnapshotId(): string {
  return `snap-${randomUUID()}`;
}

function snapshotDirOf(projectDir: string, snapshotId: string): string {
  if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) {
    throw errors.validation('快照 ID 不合法。');
  }
  const snapshotsDir = path.resolve(projectDir, 'snapshots');
  const dir = path.resolve(snapshotsDir, snapshotId);
  if (!dir.startsWith(snapshotsDir + path.sep)) {
    throw errors.validation('快照路径不合法。');
  }
  return dir;
}

/** 冻结此刻解析到的素材版本、舞台与音频文件，写入独立快照目录。 */
export function createExportSnapshot(input: CreateSnapshotInput): CreatedSnapshot {
  const { store, material, library, contentStore, projectId, config } = input;
  const projectDir = store.requireDir(projectId);
  const resolved = material.resolveProject(projectId);
  const project: Project = resolved.project;
  const stage: ProjectStage = resolved.stage;
  const scenes = pickExportScenes(stage, config.scope);
  if (scenes.length === 0) throw errors.render('没有可导出的场景，请先创建场景或应用剧本。');

  const assetIds = new Set<string>();
  for (const scene of scenes) {
    if (scene.backgroundAssetId) assetIds.add(scene.backgroundAssetId);
    for (const object of scene.objects) assetIds.add(object.assetId);
    for (const character of scene.characters) assetIds.add(character.characterId);
  }
  const kindOf = (assetId: string): AssetKind => {
    if (resolved.characters[assetId]) return 'character';
    if (resolved.scenes[assetId]) return 'scene';
    if (resolved.props[assetId]) return 'prop';
    throw errors.render(`导出场景引用的素材「${assetId}」未发布或版本无法解析，无法创建导出快照。`);
  };

  const assets: Record<string, SnapshotAsset> = {};
  for (const assetId of assetIds) {
    const kind = kindOf(assetId);
    const version = resolved.versions[assetId];
    if (!version) {
      throw errors.render(`素材「${assetId}」缺少已解析版本，无法创建导出快照。`);
    }
    const manifest = library.requireVersionManifest(assetId, version.versionNumber);
    for (const file of manifest.files) {
      if (!contentStore.has(file.hash)) {
        throw errors.render(`素材「${assetId}」的文件内容缺失，无法创建导出快照。`);
      }
    }
    assets[assetId] = snapshotAssetSchema.parse({
      assetId,
      kind,
      versionNumber: version.versionNumber,
      versionId: version.versionId,
      contentHash: version.contentHash,
      descriptor: manifest.descriptor as Record<string, unknown>,
      files: manifest.files as AssetFileEntry[],
    });
  }

  const referencedAudioIds = new Set<string>();
  for (const scene of scenes) {
    for (const clip of scene.clips) {
      if ((clip.type === 'dialogue' || clip.type === 'audio') && clip.audioAssetId) {
        referencedAudioIds.add(clip.audioAssetId);
      }
    }
  }
  const audioFile = store.readAudio(projectId);
  const audioDir = path.resolve(projectDir, 'audio');
  const audio: SnapshotAudioEntry[] = [];
  const pendingAudio: Array<{ source: string; relative: string }> = [];
  for (const asset of audioFile.assets) {
    if (asset.status !== 'ready' || !referencedAudioIds.has(asset.id)) continue;
    const source = path.resolve(projectDir, asset.filePath);
    if (!source.startsWith(audioDir + path.sep) || !existsSync(source)) continue;
    const relative = `audio/${asset.id}.wav`;
    audio.push(snapshotAudioEntrySchema.parse({ asset: asset as AudioAsset, file: relative }));
    pendingAudio.push({ source, relative });
  }

  const snapshotId = newSnapshotId();
  const snapshotDir = snapshotDirOf(projectDir, snapshotId);
  const snapshot = exportSnapshotSchema.parse({
    version: 1,
    snapshotId,
    projectId,
    createdAt: nowIso(),
    project,
    stage,
    config,
    assets,
    audio,
  });

  mkdirSync(snapshotDir, { recursive: true });
  try {
    for (const item of pendingAudio) {
      const destination = path.join(snapshotDir, item.relative);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(item.source, destination);
    }
    atomicWriteJson(path.join(snapshotDir, 'snapshot.json'), snapshot);
  } catch (cause) {
    rmSync(snapshotDir, { recursive: true, force: true });
    throw errors.io('写入导出快照失败，请检查磁盘空间后重试。', cause);
  }
  return { snapshot, snapshotDir };
}

export function loadSnapshot(store: ProjectStore, projectId: string, snapshotId: string): CreatedSnapshot {
  const projectDir = store.requireDir(projectId);
  const snapshotDir = snapshotDirOf(projectDir, snapshotId);
  const file = path.join(snapshotDir, 'snapshot.json');
  if (!existsSync(file)) throw errors.render('导出快照不存在或已被删除。');
  let parsed: ExportSnapshot;
  try {
    parsed = exportSnapshotSchema.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
  } catch (cause) {
    throw errors.io('导出快照无法读取，可能已损坏。', cause);
  }
  if (parsed.projectId !== projectId || parsed.snapshotId !== snapshotId) {
    throw errors.io('导出快照与任务不匹配。');
  }
  return { snapshot: parsed, snapshotDir };
}

/** 校验快照引用的素材内容与音频文件仍然完整，返回缺失项列表。 */
export function verifySnapshotFiles(
  snapshot: ExportSnapshot,
  snapshotDir: string,
  contentStore: ContentStore,
): string[] {
  const missing: string[] = [];
  for (const asset of Object.values(snapshot.assets)) {
    for (const file of asset.files) {
      if (!contentStore.has(file.hash)) missing.push(`${asset.assetId}/${file.path}`);
    }
  }
  for (const entry of snapshot.audio) {
    if (!existsSync(path.join(snapshotDir, entry.file))) missing.push(entry.file);
  }
  return missing;
}
