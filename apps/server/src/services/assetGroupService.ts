import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  assetGroupCreateRequestSchema,
  assetGroupIndexSchema,
  assetGroupMigrationReportSchema,
  assetGroupSchema,
  assetGroupImpactSchema,
  projectGroupReferencesSchema,
  type AssetGroup,
  type AssetGroupCreateRequest,
  type AssetGroupImpact,
  type AssetGroupIndex,
  type AssetGroupMigrationReport,
  type AssetGroupMutationResult,
  type AssetGroupSummary,
  type AssetGroupUpdateRequest,
  type AssetKind,
  type AssetRecord,
  type AssetSourceType,
  type ProjectAssetGroupsResponse,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteJson } from '../utils/atomicWrite';
import { resolveProjectDir } from '../utils/projectPaths';
import { collectStageReferences, type AssetLibraryService } from './assetLibraryService';

interface Scope {
  sourceType: AssetSourceType;
  projectId?: string;
}

interface GroupUsages {
  projectIds: string[];
  projectNames: string[];
}

/**
 * V1.2.2 素材组服务（PRD 9 / 13.1 / 24）。
 *
 * 设计要点：所有可复用素材统一以 groupId 归属某个素材组，组与项目都通过
 * groupId 建立引用；物理素材文件、版本快照、姿态描述符完全沿用 V1.2 实现，
 * 因此迁移只追加索引字段和关联文件，不搬动/覆盖任何用户素材。
 */
export class AssetGroupService {
  private readonly dataDir: string;
  private readonly indexPath: string;
  private readonly reportPath: string;
  private readonly projectsDir: string;

  constructor(
    dataDir: string,
    private readonly library: AssetLibraryService,
  ) {
    this.dataDir = path.resolve(dataDir);
    this.indexPath = path.join(this.dataDir, 'asset-groups.json');
    this.reportPath = path.join(this.dataDir, 'asset-group-migration.json');
    this.projectsDir = path.join(this.dataDir, 'projects');
  }

  // ---------------- 组索引 ----------------

  private readIndex(): AssetGroupIndex {
    if (!existsSync(this.indexPath)) {
      return assetGroupIndexSchema.parse({ version: 1, updatedAt: new Date().toISOString(), groups: [] });
    }
    try {
      return assetGroupIndexSchema.parse(JSON.parse(readFileSync(this.indexPath, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io('素材组索引校验失败，请检查 asset-groups.json。', cause);
    }
  }

  private writeIndex(index: AssetGroupIndex): void {
    mkdirSync(path.dirname(this.indexPath), { recursive: true });
    atomicWriteJson(this.indexPath, assetGroupIndexSchema.parse(index));
  }

  list(): AssetGroup[] {
    return [...this.readIndex().groups].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN'),
    );
  }

  get(groupId: string): AssetGroup {
    const group = this.readIndex().groups.find((item) => item.groupId === groupId);
    if (!group) throw errors.assetNotFound('素材组不存在或已被删除。');
    return group;
  }

  /** 组内素材按真实索引统计；引用项目由各项目 group-references.json 反查。 */
  summaries(): AssetGroupSummary[] {
    const groups = this.list();
    const assets = this.library.listAll();
    const projectIds = this.library.listProjectIds();
    const links = new Map<string, string[]>();
    for (const projectId of projectIds) links.set(projectId, this.readProjectGroups(projectId));
    return groups.map((group) => {
      const own = assets.filter((item) => (item.asset.groupId ?? this.defaultGroupIdIfExists()) === group.groupId);
      const linked = projectIds.filter((id) => (links.get(id) ?? []).includes(group.groupId));
      return {
        ...group,
        assetCount: own.length,
        characterCount: own.filter((item) => item.asset.kind === 'character').length,
        sceneCount: own.filter((item) => item.asset.kind === 'scene').length,
        propCount: own.filter((item) => item.asset.kind === 'prop').length,
        projectIds: linked,
        projectNames: linked.map((id) => this.projectName(id)),
      };
    });
  }

  private summaryOf(group: AssetGroup): AssetGroupSummary {
    const found = this.summaries().find((item) => item.groupId === group.groupId);
    if (!found) throw errors.assetNotFound('素材组不存在或已被删除。');
    return found;
  }

  create(input: AssetGroupCreateRequest): AssetGroup {
    const parsed = assetGroupCreateRequestSchema.parse(input);
    const index = this.readIndex();
    const now = new Date().toISOString();
    const group = assetGroupSchema.parse({
      groupId: `group-${randomUUID().slice(0, 8)}`,
      name: parsed.name,
      description: parsed.description,
      cover: parsed.cover,
      sortOrder: parsed.sortOrder ?? index.groups.length,
      createdAt: now,
      updatedAt: now,
      isDefault: false,
    });
    this.writeIndex({ ...index, groups: [...index.groups, group], updatedAt: now });
    return group;
  }

  update(groupId: string, patch: AssetGroupUpdateRequest): AssetGroup {
    const index = this.readIndex();
    const current = index.groups.find((item) => item.groupId === groupId);
    if (!current) throw errors.assetNotFound('素材组不存在或已被删除。');
    const now = new Date().toISOString();
    const next = assetGroupSchema.parse({ ...current, ...patch, groupId, updatedAt: now });
    this.writeIndex({
      ...index,
      groups: index.groups.map((item) => (item.groupId === groupId ? next : item)),
      updatedAt: now,
    });
    return next;
  }

  /** 复制素材组：新 groupId + 组内素材副本（独立 assetId 与独立文件目录）。 */
  copyGroup(groupId: string, name?: string): AssetGroupMutationResult {
    const source = this.get(groupId);
    const created = this.create({
      name: name ?? `${source.name} 副本`,
      description: source.description,
      cover: source.cover,
    });
    let copiedAssets = 0;
    for (const { asset } of this.library.listByGroup(groupId)) {
      this.library.copy(this.scopeOf(asset), asset.id, {
        sourceType: 'global',
        groupId: created.groupId,
        name: asset.name,
      });
      copiedAssets += 1;
    }
    return { group: this.summaryOf(created), copiedAssets, movedAssets: 0 };
  }

  /**
   * 删除组：先检查项目关联与组内素材引用（PRD 9.7），
   * 通过后组内素材转回默认组而非删除文件，绝不误删独立素材。
   */
  deleteGroup(groupId: string): AssetGroupMutationResult {
    const group = this.get(groupId);
    if (group.isDefault) throw errors.validation('默认素材组承载原有素材，不能删除。');
    const summary = this.summaryOf(group);
    const usages = this.groupUsages(groupId);
    if (usages.projectIds.length > 0) {
      throw errors.validation(
        `素材组仍被 ${usages.projectIds.length} 个项目关联（${usages.projectNames.join('、')}），请先解除关联。`,
      );
    }
    const own = this.library.listByGroup(groupId);
    const stageRefs = this.stageReferencedAssetIds();
    for (const { asset } of own) {
      const refs = this.library.findUsages(asset.id);
      if (refs.length > 0) {
        throw errors.validation(
          `组内素材「${asset.name}」仍被 ${refs.length} 个项目引用（${refs.map((r) => r.projectName).join('、')}），已阻止删除。`,
        );
      }
      if (stageRefs.has(asset.id)) {
        throw errors.validation(`组内素材「${asset.name}」仍被项目时间轴引用，已阻止删除。`);
      }
    }
    const targetId = this.defaultGroupId();
    let movedAssets = 0;
    for (const { asset } of own) {
      this.library.setGroup(this.scopeOf(asset), asset.id, targetId);
      movedAssets += 1;
    }
    const index = this.readIndex();
    this.writeIndex({
      ...index,
      groups: index.groups.filter((item) => item.groupId !== groupId),
      updatedAt: new Date().toISOString(),
    });
    return { group: summary, copiedAssets: 0, movedAssets };
  }

  groupAssets(groupId: string, kind?: AssetKind): { asset: AssetRecord; projectId?: string }[] {
    this.get(groupId);
    return this.library.listByGroup(groupId, kind);
  }

  /** 默认组：承载旧全局素材；未注入解析器的新建全局素材也归入它。 */
  defaultGroupId(): string {
    const index = this.readIndex();
    const existing = index.groups.find((item) => item.isDefault);
    if (existing) return existing.groupId;
    const now = new Date().toISOString();
    const group = assetGroupSchema.parse({
      groupId: `group-${randomUUID().slice(0, 8)}`,
      name: '默认素材组',
      description: '升级时自动建立，承载原有全局素材。',
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
      isDefault: true,
    });
    this.writeIndex({ ...index, groups: [...index.groups, group], updatedAt: now });
    return group.groupId;
  }

  private defaultGroupIdIfExists(): string {
    return this.readIndex().groups.find((item) => item.isDefault)?.groupId ?? '';
  }

  /** 素材新建时按 scope 定位素材组；项目素材使用其专属组并自动关联。 */
  groupIdForScope(scope: Scope): string {
    if (scope.sourceType === 'global' || !scope.projectId) return this.defaultGroupId();
    return this.ensureProjectGroup(scope.projectId).groupId;
  }

  private ensureProjectGroup(projectId: string): AssetGroup {
    const index = this.readIndex();
    const existing = index.groups.find((item) => item.originProjectId === projectId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const group = assetGroupSchema.parse({
      groupId: `group-${randomUUID().slice(0, 8)}`,
      name: `${this.projectName(projectId)} 的素材组`,
      description: '由旧项目独立素材迁移建立的专属素材组。',
      sortOrder: index.groups.length,
      createdAt: now,
      updatedAt: now,
      isDefault: false,
      originProjectId: projectId,
    });
    this.writeIndex({ ...index, groups: [...index.groups, group], updatedAt: now });
    // 先补默认组关联，再追加专属组，避免项目迁移后看不到原有全局素材。
    this.ensureProjectLinks(projectId);
    this.addProjectGroup(projectId, group.groupId);
    return group;
  }

  /** 共享素材编辑前的影响范围：所属组 + 引用项目（PRD 9.5）。 */
  assetImpact(assetId: string): AssetGroupImpact {
    const found = this.library.listAll().find((item) => item.asset.id === assetId);
    const groupId = found?.asset.groupId ?? null;
    const group = groupId ? this.readIndex().groups.find((item) => item.groupId === groupId) : undefined;
    const usages = this.library.findUsages(assetId);
    return assetGroupImpactSchema.parse({
      assetId,
      groupId: group?.groupId ?? null,
      groupName: group?.name ?? '未分组',
      projectCount: usages.length,
      usages,
    });
  }

  // ---------------- 项目关联 ----------------

  private projectGroupsPath(projectId: string): string {
    return path.join(resolveProjectDir(this.projectsDir, projectId), 'group-references.json');
  }

  private readProjectGroups(projectId: string): string[] {
    const filePath = this.projectGroupsPath(projectId);
    if (!existsSync(filePath)) return [];
    try {
      return projectGroupReferencesSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')) as unknown).groupIds;
    } catch (cause) {
      throw errors.io('项目素材组关联文件校验失败，请检查 group-references.json。', cause);
    }
  }

  private writeProjectGroups(projectId: string, groupIds: string[]): void {
    const filePath = this.projectGroupsPath(projectId);
    mkdirSync(path.dirname(filePath), { recursive: true });
    atomicWriteJson(filePath, projectGroupReferencesSchema.parse({ version: 1, groupIds: [...new Set(groupIds)] }));
  }

  /** 首次访问时自动关联默认组与项目专属组，保证旧项目迁移后仍可用原有素材。 */
  private ensureProjectLinks(projectId: string): string[] {
    const filePath = this.projectGroupsPath(projectId);
    if (existsSync(filePath)) return this.readProjectGroups(projectId);
    const ids = [this.defaultGroupId()];
    const own = this.readIndex().groups.find((item) => item.originProjectId === projectId);
    if (own) ids.push(own.groupId);
    this.writeProjectGroups(projectId, ids);
    return ids;
  }

  projectGroups(projectId: string): string[] {
    return this.ensureProjectLinks(projectId);
  }

  private addProjectGroup(projectId: string, groupId: string): void {
    const ids = this.readProjectGroups(projectId);
    if (!ids.includes(groupId)) this.writeProjectGroups(projectId, [...ids, groupId]);
  }

  linkProject(projectId: string, groupId: string): void {
    this.get(groupId);
    this.ensureProjectLinks(projectId);
    this.addProjectGroup(projectId, groupId);
  }

  unlinkProject(projectId: string, groupId: string): void {
    const ids = this.ensureProjectLinks(projectId);
    this.writeProjectGroups(projectId, ids.filter((id) => id !== groupId));
  }

  projectGroupResponse(projectId: string): ProjectAssetGroupsResponse {
    const linked = new Set(this.projectGroups(projectId));
    const summaries = this.summaries();
    return {
      groups: summaries.filter((item) => linked.has(item.groupId)),
      available: summaries.filter((item) => !linked.has(item.groupId)),
    };
  }

  /** 工作台资源可见集合：只包含当前项目已关联组内的素材。 */
  visibleAssetIds(projectId: string): Set<string> {
    const linked = new Set(this.projectGroups(projectId));
    const fallback = this.defaultGroupIdIfExists();
    const result = new Set<string>();
    for (const { asset } of this.library.listAll()) {
      const groupId = asset.groupId ?? fallback;
      if (groupId && linked.has(groupId)) result.add(asset.id);
    }
    return result;
  }

  groupUsages(groupId: string): GroupUsages {
    const projectIds = this.library
      .listProjectIds()
      .filter((id) => this.readProjectGroups(id).includes(groupId));
    return { projectIds, projectNames: projectIds.map((id) => this.projectName(id)) };
  }

  /** animation.json 中的素材引用（背景 / 道具 / 人物），用于删除前的时间轴引用检查。 */
  private stageReferencedAssetIds(): Set<string> {
    const result = new Set<string>();
    for (const projectId of this.library.listProjectIds()) {
      const stagePath = path.join(resolveProjectDir(this.projectsDir, projectId), 'animation', 'animation.json');
      for (const assetId of collectStageReferences(stagePath).keys()) result.add(assetId);
    }
    return result;
  }

  /**
   * 删除项目前调用：项目专属组的素材文件位于项目目录内，
   * 先把它们复制为组内的全局独立素材，并把其它项目的引用/实例改指副本，
   * 这样删除项目不会连带删除素材组和素材（PRD 9.7 / 23.9）。
   */
  onProjectDeleted(projectId: string): void {
    const group = this.readIndex().groups.find((item) => item.originProjectId === projectId);
    if (!group) return;
    const replacements = new Map<string, string>();
    for (const { asset } of this.library.listByGroup(group.groupId)) {
      if (asset.sourceType !== 'project' || asset.projectId !== projectId) continue;
      const copy = this.library.copy(this.scopeOf(asset), asset.id, {
        sourceType: 'global',
        groupId: group.groupId,
        name: asset.name,
      });
      replacements.set(asset.id, copy.id);
    }
    if (replacements.size === 0) return;
    for (const otherId of this.library.listProjectIds()) {
      if (otherId === projectId) continue;
      const refs = this.library.readReferences(otherId).references;
      let refChanged = false;
      const nextRefs = refs.map((ref) => {
        const replacement = replacements.get(ref.assetId);
        if (!replacement) return ref;
        refChanged = true;
        return { ...ref, assetId: replacement };
      });
      if (refChanged) this.library.writeReferences(otherId, nextRefs);
      const instancesPath = path.join(resolveProjectDir(this.projectsDir, otherId), 'instances.json');
      if (!existsSync(instancesPath)) continue;
      try {
        const raw = JSON.parse(readFileSync(instancesPath, 'utf8')) as { instances?: { assetId: string }[] };
        let changed = false;
        for (const instance of raw.instances ?? []) {
          const replacement = replacements.get(instance.assetId);
          if (replacement) {
            instance.assetId = replacement;
            changed = true;
          }
        }
        if (changed) atomicWriteJson(instancesPath, raw);
      } catch (cause) {
        throw errors.io('更新其它项目的实例引用失败，项目未被删除。', cause);
      }
    }
  }

  // ---------------- 迁移 ----------------

  /** 幂等：已完成返回既有报告，不重复备份、不覆盖任何已有组或关联。 */
  ensureMigration(): AssetGroupMigrationReport {
    if (existsSync(this.reportPath)) {
      return assetGroupMigrationReportSchema.parse(
        JSON.parse(readFileSync(this.reportPath, 'utf8')) as unknown,
      );
    }
    const now = new Date().toISOString();
    const groupsBefore = this.readIndex().groups.length;
    // 独立于 V1.2 备份恢复清单，避免被误当作可恢复升级备份显示给用户。
    const backupDir = path.join(this.dataDir, 'asset-group-backups', `migration-${Date.now()}`);
    mkdirSync(backupDir, { recursive: true });
    const warnings: string[] = [];

    // 迁移会为索引追加 groupId，先原样备份全部可能改动的索引文件。
    const files = [this.library.globalIndexPath()];
    for (const projectId of this.library.listProjectIds()) {
      files.push(this.library.projectIndexPath(projectId));
      files.push(path.join(resolveProjectDir(this.projectsDir, projectId), 'references.json'));
    }
    for (const file of files) {
      if (!existsSync(file)) continue;
      const target = path.join(backupDir, path.relative(this.dataDir, file));
      mkdirSync(path.dirname(target), { recursive: true });
      cpSync(file, target);
    }

    const defaultGroup = this.defaultGroupId();
    let assetsTagged = 0;
    for (const { asset } of this.library.listAll()) {
      const scope = this.scopeOf(asset);
      const known = this.readIndex().groups.some((item) => item.groupId === asset.groupId);
      if (asset.groupId && known) continue;
      try {
        const groupId =
          asset.sourceType === 'project' && asset.projectId
            ? this.ensureProjectGroup(asset.projectId).groupId
            : defaultGroup;
        this.library.setGroup(scope, asset.id, groupId);
        assetsTagged += 1;
      } catch (cause) {
        warnings.push(`素材 ${asset.id} 归属失败：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    let projectsLinked = 0;
    for (const projectId of this.library.listProjectIds()) {
      if (!existsSync(this.projectGroupsPath(projectId))) {
        this.ensureProjectLinks(projectId);
        projectsLinked += 1;
      }
    }
    const report = assetGroupMigrationReportSchema.parse({
      version: 1,
      createdAt: now,
      backupDir: path.relative(this.dataDir, backupDir),
      groupsCreated: this.readIndex().groups.length - groupsBefore,
      assetsTagged,
      projectsLinked,
      warnings,
    });
    atomicWriteJson(this.reportPath, report);
    return report;
  }

  // ---------------- 内部 ----------------

  private scopeOf(asset: AssetRecord): Scope {
    return asset.sourceType === 'project' && asset.projectId
      ? { sourceType: 'project', projectId: asset.projectId }
      : { sourceType: 'global' };
  }

  private projectName(projectId: string): string {
    try {
      const raw = readFileSync(path.join(resolveProjectDir(this.projectsDir, projectId), 'project.json'), 'utf8');
      const parsed = JSON.parse(raw) as { name?: unknown };
      return typeof parsed.name === 'string' ? parsed.name : projectId;
    } catch {
      return projectId;
    }
  }
}
