import {
  characterAssetSchema,
  materialsManifestSchema,
  propAssetSchema,
  sceneAssetSchema,
  type AvailabilityIssue,
  type CharacterAsset,
  type MaterialItem,
  type MaterialsManifest,
  type Project,
  type ProjectStage,
  type PropAsset,
  type SceneAsset,
} from '@animation/shared';
import { errors } from '../errors';
import { canonicalJson } from '../utils/canonicalJson';
import { nowIso } from '../utils/ids';
import type { LibraryService } from './libraryService';
import type { ProjectStore } from './projectStore';

export interface ResolvedAssetVersion {
  versionNumber: number;
  versionId: string;
  contentHash: string;
}

/** 项目按版本策略解析后的完整素材视图，供求值 / 校验 / 剧本 / 快照共享。 */
export interface ResolvedProject {
  project: Project;
  stage: ProjectStage;
  materials: MaterialsManifest;
  characters: Record<string, CharacterAsset>;
  scenes: Record<string, SceneAsset>;
  props: Record<string, PropAsset>;
  versions: Record<string, ResolvedAssetVersion>;
  /** 每个已解析素材在对应版本清单中的实际文件路径。 */
  files: Record<string, string[]>;
  issues: AvailabilityIssue[];
}

export function collectStageAssetIds(stage: ProjectStage): Set<string> {
  const ids = new Set<string>();
  for (const scene of stage.scenes) {
    if (scene.backgroundAssetId) ids.add(scene.backgroundAssetId);
    for (const object of scene.objects) ids.add(object.assetId);
    for (const character of scene.characters) ids.add(character.characterId);
  }
  return ids;
}

/**
 * 项目素材清单（PRD 10.1）与版本解析（PRD 9.3）：
 * - 同步是幂等的，只产出索引，不复制素材；
 * - disabledByUser 的手动停用在自动同步中永远不会被重新启用；
 * - 已不在关联素材组但项目仍在引用（或固定了版本）的素材保留为 missing；
 * - fixed 策略下，新进入且已发布的可用素材自动固定到当前已发布版本。
 */
export class MaterialService {
  constructor(
    private readonly store: ProjectStore,
    private readonly library: LibraryService,
  ) {}

  syncAllProjects(): void {
    for (const projectId of this.store.listProjectIds()) {
      try {
        this.syncProject(projectId);
      } catch (cause) {
        console.error(`[animation-video] 同步项目素材清单失败：${projectId}`, cause);
      }
    }
  }

  syncProject(projectId: string): MaterialsManifest {
    let project = this.store.readProject(projectId);
    const stage = this.store.readStage(projectId);
    const existing = this.store.readMaterials(projectId);
    const now = nowIso();
    const existingById = new Map((existing?.items ?? []).map((item) => [item.assetId, item]));
    const linked = new Set(project.linkedGroupIds);
    const records = this.library.listAssets().filter((record) => linked.has(record.groupId));
    const desiredIds = new Set(records.map((record) => record.assetId));
    const referenced = collectStageAssetIds(stage);
    const pinnedIds = new Set(Object.keys(project.fixedVersions));
    const nextItems: MaterialItem[] = [];

    for (const record of records) {
      const prev = existingById.get(record.assetId);
      const published = record.currentVersion > 0;
      const status: MaterialItem['status'] = published ? 'ok' : 'needs_review';
      const note = published ? '' : '素材尚未发布，发布后自动可用。';
      const disabledByUser = prev?.disabledByUser ?? false;
      const changed =
        !prev ||
        prev.kind !== record.kind ||
        prev.name !== record.name ||
        prev.groupId !== record.groupId ||
        prev.enabled !== !disabledByUser ||
        prev.status !== status ||
        prev.note !== note;
      nextItems.push({
        assetId: record.assetId,
        kind: record.kind,
        name: record.name,
        groupId: record.groupId,
        enabled: !disabledByUser,
        disabledByUser,
        status,
        note,
        addedAt: prev?.addedAt ?? now,
        updatedAt: changed ? now : prev.updatedAt,
      });
    }

    for (const prev of existing?.items ?? []) {
      if (desiredIds.has(prev.assetId)) continue;
      const inUse = referenced.has(prev.assetId);
      const isPinned = pinnedIds.has(prev.assetId);
      if (!inUse && !isPinned) continue;
      const status: MaterialItem['status'] = 'missing';
      const note = inUse
        ? '素材已不在关联素材组中，但项目仍在使用，请重新关联素材组或替换素材。'
        : '素材已不在关联素材组中，仅保留固定版本记录。';
      const changed = prev.status !== status || prev.note !== note;
      nextItems.push({
        ...prev,
        status,
        note,
        updatedAt: changed ? now : prev.updatedAt,
      });
    }

    if (project.assetVersionPolicy === 'fixed') {
      const extraPins: Record<string, number> = {};
      for (const item of nextItems) {
        if (!item.enabled || item.status !== 'ok') continue;
        if (project.fixedVersions[item.assetId] !== undefined) continue;
        const record = records.find((entry) => entry.assetId === item.assetId);
        if (record && record.currentVersion > 0) extraPins[item.assetId] = record.currentVersion;
      }
      if (Object.keys(extraPins).length > 0) {
        project = {
          ...project,
          fixedVersions: { ...project.fixedVersions, ...extraPins },
          updatedAt: now,
        };
        this.store.writeProject(project);
      }
    }

    const candidate = materialsManifestSchema.parse({
      version: 1,
      projectId,
      syncedAt: existing?.syncedAt ?? now,
      items: nextItems,
    });
    if (existing && canonicalJson(existing.items) === canonicalJson(candidate.items)) {
      return existing;
    }
    const saved = { ...candidate, syncedAt: now };
    this.store.writeMaterials(saved);
    return saved;
  }

  setMaterialEnabled(projectId: string, assetId: string, enabled: boolean): MaterialsManifest {
    let project = this.store.readProject(projectId);
    const manifest = this.syncProject(projectId);
    project = this.store.readProject(projectId);
    const item = manifest.items.find((entry) => entry.assetId === assetId);
    if (!item) throw errors.notFound('项目素材清单中不存在该素材。');
    const now = nowIso();
    const nextItem: MaterialItem = {
      ...item,
      enabled,
      disabledByUser: !enabled,
      updatedAt: now,
    };
    const nextFixed = { ...project.fixedVersions };
    let projectChanged = false;
    if (enabled) {
      if (project.assetVersionPolicy === 'fixed' && nextItem.status === 'ok' && nextFixed[assetId] === undefined) {
        const record = this.library.listAssets().find((entry) => entry.assetId === assetId);
        if (record && record.currentVersion > 0) {
          nextFixed[assetId] = record.currentVersion;
          projectChanged = true;
        }
      }
    } else if (nextFixed[assetId] !== undefined) {
      delete nextFixed[assetId];
      projectChanged = true;
    }
    if (projectChanged) {
      this.store.writeProject({ ...project, fixedVersions: nextFixed, updatedAt: now });
    }
    const saved = materialsManifestSchema.parse({
      ...manifest,
      syncedAt: now,
      items: manifest.items.map((entry) => (entry.assetId === assetId ? nextItem : entry)),
    });
    this.store.writeMaterials(saved);
    return saved;
  }

  /**
   * 解析项目实际可用的素材版本。未发布 / 版本缺失的启用素材会产出阻断问题，
   * 但不会中断解析，其余可用素材照常返回（供工作区展示与定位问题）。
   */
  resolveProject(projectId: string): ResolvedProject {
    let project = this.store.readProject(projectId);
    const manifest = this.syncProject(projectId);
    project = this.store.readProject(projectId);
    const stage = this.store.readStage(projectId);
    const issues: AvailabilityIssue[] = [];
    const characters: Record<string, CharacterAsset> = {};
    const scenes: Record<string, SceneAsset> = {};
    const props: Record<string, PropAsset> = {};
    const versions: Record<string, ResolvedAssetVersion> = {};
    const files: Record<string, string[]> = {};
    const libraryRecords = new Map(this.library.listAssets().map((record) => [record.assetId, record]));

    for (const item of manifest.items) {
      if (!item.enabled) continue;
      const record = libraryRecords.get(item.assetId);
      if (!record) {
        issues.push({
          code: 'material_missing',
          severity: 'error',
          message: `素材「${item.name}」已不存在，请重新关联素材组或替换该素材。`,
          assetId: item.assetId,
        });
        continue;
      }
      if (record.currentVersion === 0) {
        issues.push({
          code: 'material_unpublished',
          severity: 'error',
          message: `素材「${record.name}」尚未发布，发布后才能在项目中使用。`,
          assetId: record.assetId,
        });
        continue;
      }
      const versionNumber =
        project.assetVersionPolicy === 'fixed'
          ? project.fixedVersions[record.assetId] ?? record.currentVersion
          : record.currentVersion;
      const versionManifest = this.library.findVersionManifest(record.assetId, versionNumber);
      if (!versionManifest) {
        issues.push({
          code: 'version_missing',
          severity: 'error',
          message: `素材「${record.name}」缺少已发布版本 v${versionNumber}。`,
          assetId: record.assetId,
        });
        continue;
      }
      if (record.kind === 'character') {
        const parsed = characterAssetSchema.safeParse(versionManifest.descriptor);
        if (!parsed.success) {
          issues.push({
            code: 'material_missing',
            severity: 'error',
            message: `素材「${record.name}」v${versionNumber} 的人物描述符不合法。`,
            assetId: record.assetId,
          });
          continue;
        }
        characters[record.assetId] = parsed.data;
      } else if (record.kind === 'prop') {
        const parsed = propAssetSchema.safeParse(versionManifest.descriptor);
        if (!parsed.success) {
          issues.push({
            code: 'material_missing',
            severity: 'error',
            message: `素材「${record.name}」v${versionNumber} 的道具描述符不合法。`,
            assetId: record.assetId,
          });
          continue;
        }
        props[record.assetId] = parsed.data;
      } else {
        const parsed = sceneAssetSchema.safeParse(versionManifest.descriptor);
        if (!parsed.success) {
          issues.push({
            code: 'material_missing',
            severity: 'error',
            message: `素材「${record.name}」v${versionNumber} 的场景描述符不合法。`,
            assetId: record.assetId,
          });
          continue;
        }
        scenes[record.assetId] = parsed.data;
      }
      versions[record.assetId] = {
        versionNumber: versionManifest.versionNumber,
        versionId: versionManifest.versionId,
        contentHash: versionManifest.contentHash,
      };
      files[record.assetId] = versionManifest.files.map((file) => file.path);
    }

    return { project, stage, materials: manifest, characters, scenes, props, versions, files, issues };
  }

  /** 查找项目内某素材启用的素材记录（剧本匹配等只使用已启用素材）。 */
  enabledCharacterRecords(projectId: string): string[] {
    const manifest = this.syncProject(projectId);
    return manifest.items
      .filter((item) => item.enabled && item.kind === 'character')
      .map((item) => item.assetId);
  }

  /** 供策略切换使用：当前已启用但未发布的素材列表。 */
  unresolvedForFixed(projectId: string): string[] {
    const resolved = this.resolveProject(projectId);
    const missingVersion = new Set(
      resolved.issues.filter((issue) => issue.assetId).map((issue) => issue.assetId as string),
    );
    return resolved.materials.items
      .filter((item) => item.enabled && (missingVersion.has(item.assetId) || !resolved.versions[item.assetId]))
      .map((item) => item.name);
  }
}
