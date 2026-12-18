import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import {
  assetLibraryIndexSchema,
  assetRecordSchema,
  characterDescriptorSchema,
  characterEditorDescriptorSchema,
  propEditorDescriptorSchema,
  sceneEditorDescriptorSchema,
  assetReferenceSchema,
  assetReferencesFileSchema,
  createEmptyLibraryIndex,
  stageDataSchema,
  type AssetCreateRequest,
  type AssetHealth,
  type AssetHealthResult,
  type AssetKind,
  type AssetLibraryIndex,
  type AssetLibraryStatus,
  type AssetRecord,
  type AssetReference,
  type AssetSourceType,
  type AssetUpdateRequest,
  type AssetUsage,
} from '@animation/shared';
import { resolveProjectDir } from '../utils/projectPaths';
import { atomicWriteJson } from '../utils/atomicWrite';
import { errors } from '../errors';

interface Scope {
  sourceType: AssetSourceType;
  projectId?: string;
}

interface ReferencesSnapshot {
  references: AssetReference[];
  unknownCount: number;
}

/** 按素材类型注入节点级健康检查（人物 / 场景），避免列表与编辑器出现两套结论。 */
export type AssetHealthChecker = (
  record: AssetRecord,
) => { health: AssetHealth; missingFiles: string[] } | null;
export type CharacterHealthChecker = AssetHealthChecker;

/**
 * 按素材类型注入删除守卫：返回阻止原因则禁止删除。
 * 阶段四用于「全局道具被场景复用时禁止直接删除并列出场景」（PRD 9.5 / 15.2）。
 */
export type AssetDeletionGuard = (record: AssetRecord) => string | null;

const DEFAULT_SIZE: Record<AssetKind, { width: number; height: number }> = {
  character: { width: 360, height: 600 },
  scene: { width: 1080, height: 1920 },
  prop: { width: 200, height: 200 },
};

const ID_PREFIX: Record<AssetKind, string> = {
  character: 'char',
  scene: 'scene',
  prop: 'prop',
};

/**
 * V1.2 阶段一：全局素材库与项目独立素材库（PRD 9 / 12 / 13 节）。
 *
 * 真实持久化：索引为 JSON 文件，图片等大文件落文件系统，全部走 atomicWriteJson。
 * V1.0 的 AssetService / /api/assets 完全不受影响，二者并存。
 */
export class AssetLibraryService {
  private readonly globalRoot: string;
  private readonly projectsDir: string;
  private readonly healthCheckers = new Map<AssetKind, AssetHealthChecker>();
  private readonly deletionGuards = new Map<AssetKind, AssetDeletionGuard>();
  /** V1.2.2：新建素材时确定其逻辑素材组；未注入时保持 V1.2 行为。 */
  private groupResolver?: (scope: Scope) => string | undefined;
  /** ZIP 导入 confirm 是一次同步事务，显式目标组在此作用域内生效。 */
  private explicitGroupId?: string;

  constructor(dataDir: string) {
    this.globalRoot = path.join(path.resolve(dataDir), 'global-assets');
    this.projectsDir = path.join(path.resolve(dataDir), 'projects');
  }

  setGroupResolver(resolver: (scope: Scope) => string | undefined): void {
    this.groupResolver = resolver;
  }

  setExplicitGroupId(groupId?: string): void {
    this.explicitGroupId = groupId;
  }

  private groupFor(scope: Scope, explicit?: string): string | undefined {
    return explicit ?? this.explicitGroupId ?? this.groupResolver?.(scope);
  }

  setHealthChecker(kind: AssetKind, checker: AssetHealthChecker): void {
    this.healthCheckers.set(kind, checker);
  }

  setCharacterHealthChecker(checker: CharacterHealthChecker): void {
    this.setHealthChecker('character', checker);
  }

  setDeletionGuard(kind: AssetKind, guard: AssetDeletionGuard): void {
    this.deletionGuards.set(kind, guard);
  }

  get globalAssetsDir(): string {
    return this.globalRoot;
  }

  get projectsDirectory(): string {
    return this.projectsDir;
  }

  globalIndexPath(): string {
    return path.join(this.globalRoot, 'library.json');
  }

  projectAssetsDir(projectId: string): string {
    return path.join(this.projectDir(projectId), 'assets');
  }

  projectIndexPath(projectId: string): string {
    return path.join(this.projectAssetsDir(projectId), 'library.json');
  }

  /** 不存在才创建空索引；已存在绝不覆盖，供迁移与启动流程复用。 */
  ensureGlobalLibrary(): AssetLibraryIndex {
    const indexPath = this.globalIndexPath();
    if (existsSync(indexPath)) return this.readIndex(indexPath);
    const empty = createEmptyLibraryIndex();
    this.writeIndex(indexPath, empty);
    return empty;
  }

  ensureProjectLibrary(projectId: string): AssetLibraryIndex {
    const indexPath = this.projectIndexPath(projectId);
    if (existsSync(indexPath)) return this.readIndex(indexPath);
    const empty = createEmptyLibraryIndex();
    this.writeIndex(indexPath, empty);
    return empty;
  }

  listGlobal(kind?: AssetKind): AssetRecord[] {
    return this.list({ sourceType: 'global' }, kind);
  }

  listProject(projectId: string, kind?: AssetKind): AssetRecord[] {
    return this.list({ sourceType: 'project', projectId }, kind);
  }

  /** 同时返回全局与项目素材（项目素材带 projectId）。 */
  listAll(): { asset: AssetRecord; projectId?: string }[] {
    const result: { asset: AssetRecord; projectId?: string }[] = this.listGlobal().map((asset) => ({
      asset,
    }));
    for (const projectId of this.listProjectIds()) {
      for (const asset of this.listProject(projectId)) result.push({ asset, projectId });
    }
    return result;
  }

  get(scope: Scope, id: string): AssetRecord {
    const record = this.readIndex(this.indexFor(scope)).assets.find((item) => item.id === id);
    if (!record) throw errors.assetNotFound('素材不存在或已被删除。');
    return record;
  }

  /** 创建空白素材草稿：只写索引记录，不伪造图片文件（PRD 6.2 / 7.1）。 */
  create(scope: Scope, input: AssetCreateRequest): AssetRecord {
    const indexPath = this.indexFor(scope);
    const index = this.readIndex(indexPath);
    const now = new Date().toISOString();
    const kind = input.kind;
    const groupId = this.groupFor(scope, input.groupId);
    const record = assetRecordSchema.parse({
      id: `${ID_PREFIX[kind]}-${randomUUID().slice(0, 8)}`,
      name: input.name,
      kind,
      sourceType: scope.sourceType,
      ...(scope.sourceType === 'project' ? { projectId: scope.projectId } : {}),
      version: 0,
      file: '',
      width: input.width ?? DEFAULT_SIZE[kind].width,
      height: input.height ?? DEFAULT_SIZE[kind].height,
      category: input.category ?? '未分类',
      anchorX: input.anchorX ?? 0.5,
      anchorY: input.anchorY ?? 1,
      mode: input.mode ?? 'svg',
      description: input.description ?? '',
      ...(groupId ? { groupId } : {}),
      createdAt: now,
      updatedAt: now,
      versions: [],
    });
    if (index.assets.some((item) => item.id === record.id)) {
      throw errors.io('素材 ID 冲突，请重试。');
    }
    this.writeIndex(indexPath, this.withAsset(index, [...index.assets, record], now));
    return record;
  }

  /**
   * 编辑素材：全局素材更新创建新版本并保留旧版本文件快照，
   * 已固定旧版本的项目不会被自动改变（PRD 9.3 / 9.5 / 12）。
   */
  update(scope: Scope, id: string, patch: AssetUpdateRequest): AssetRecord {
    const indexPath = this.indexFor(scope);
    const index = this.readIndex(indexPath);
    const current = index.assets.find((item) => item.id === id);
    if (!current) throw errors.assetNotFound('素材不存在或已被删除。');
    if (patch.file !== undefined && patch.file !== '') this.assertSafeRelativePath(patch.file);

    const now = new Date().toISOString();
    const { note, ...fields } = patch;
    // 旧版本文件快照：换文件时必做；人物 / 场景 / 道具素材每次保存都做（PRD 9.5 版本固定），
    // 避免只改名称 / 只改布局属性时历史版本指向被覆盖后的文件。
    let historyFile = current.file;
    const fileChanged = patch.file !== undefined && patch.file !== current.file;
    if (
      current.file !== '' &&
      (fileChanged ||
        current.kind === 'character' ||
        current.kind === 'scene' ||
        current.kind === 'prop')
    ) {
      historyFile = this.snapshotFile(scope, current);
    }
    const next = assetRecordSchema.parse({
      ...current,
      ...fields,
      version: current.version + 1,
      updatedAt: now,
      versions: [
        ...current.versions,
        {
          version: current.version,
          file: historyFile,
          updatedAt: current.updatedAt,
          ...(note ? { note } : {}),
        },
      ],
    });
    this.writeIndex(
      indexPath,
      this.withAsset(index, index.assets.map((item) => (item.id === id ? next : item)), now),
    );
    return next;
  }

  /** 复制素材：生成新的 assetId，复制底层文件目录，修改副本不影响原素材（PRD 9.5）。 */
  copy(
    from: Scope,
    id: string,
    target: { sourceType: AssetSourceType; projectId?: string; name?: string; groupId?: string },
  ): AssetRecord {
    if (target.sourceType === 'project' && !target.projectId) {
      throw errors.validation('复制到项目素材库时必须指定项目 ID。');
    }
    const source = this.get(from, id);
    const to: Scope = {
      sourceType: target.sourceType,
      ...(target.sourceType === 'project' ? { projectId: target.projectId } : {}),
    };
    const indexPath = this.indexFor(to);
    const index = this.readIndex(indexPath);
    const now = new Date().toISOString();
    const newId = `${ID_PREFIX[source.kind]}-${randomUUID().slice(0, 8)}`;
    if (index.assets.some((item) => item.id === newId)) {
      throw errors.io('素材 ID 冲突，请重试。');
    }

    let file = '';
    if (source.file !== '') {
      const sourceAbsolute = this.resolveAbsolute(this.rootFor(from), source.file);
      if (existsSync(sourceAbsolute)) {
        const targetDir = path.join(this.rootFor(to), source.kind, newId);
        mkdirSync(targetDir, { recursive: true });
        cpSync(path.dirname(sourceAbsolute), targetDir, { recursive: true });
        file = `${source.kind}/${newId}/${path.basename(source.file)}`;
      }
    }

    const record = assetRecordSchema.parse({
      id: newId,
      name: target.name ?? `${source.name} 副本`,
      kind: source.kind,
      sourceType: to.sourceType,
      ...(to.sourceType === 'project' ? { projectId: to.projectId } : {}),
      version: 0,
      file,
      width: source.width,
      height: source.height,
      category: source.category,
      anchorX: source.anchorX,
      anchorY: source.anchorY,
      mode: source.mode,
      description: source.description,
      ...(target.groupId ? { groupId: target.groupId } : source.groupId ? { groupId: source.groupId } : {}),
      createdAt: now,
      updatedAt: now,
      versions: [],
    });
    this.writeIndex(indexPath, this.withAsset(index, [...index.assets, record], now));
    return record;
  }

  /** 删除保护：有项目引用时禁止直接永久删除并列出引用项目（PRD 9.5 / 12）。 */
  delete(scope: Scope, id: string): void {
    const indexPath = this.indexFor(scope);
    const index = this.readIndex(indexPath);
    const record = index.assets.find((item) => item.id === id);
    if (!record) throw errors.assetNotFound('素材不存在或已被删除。');

    // V1.2.2：组内素材属于共享资源，跨项目引用一律检查，不只是全局素材。
    const usages = this.findUsages(id);
    if (usages.length > 0) {
      const names = usages.map((usage) => usage.projectName).join('、');
      throw errors.validation(`该素材已被 ${usages.length} 个项目引用（${names}），已阻止删除。请先在项目中移除实例。`);
    }
    if (scope.sourceType === 'global') {
      const guard = this.deletionGuards.get(record.kind);
      if (guard) {
        const blocked = guard(record);
        if (blocked) throw errors.validation(blocked);
      }
    }

    const now = new Date().toISOString();
    this.writeIndex(
      indexPath,
      this.withAsset(index, index.assets.filter((item) => item.id !== id), now),
    );
    if (record.file !== '') {
      const root = this.rootFor(scope);
      const dir = path.dirname(this.resolveAbsolute(root, record.file));
      // 只删该素材自己的目录与它的版本快照，且必须仍在库根内。
      const targets = [dir, path.join(root, 'versions', record.id)];
      for (const target of targets) {
        if (target.startsWith(root + path.sep) && existsSync(target)) {
          try {
            rmSync(target, { recursive: true, force: true });
          } catch (cause) {
            throw errors.io('索引已更新，但素材文件目录删除失败，请手动检查。', cause);
          }
        }
      }
    }
  }

  /** 真实健康检查：状态来自文件系统，不落盘为假状态（PRD 6.5）。 */
  status(): AssetLibraryStatus {
    const byKind: Record<string, number> = { character: 0, scene: 0, prop: 0 };
    const health: AssetHealthResult[] = [];
    let global = 0;
    let project = 0;
    for (const { asset } of this.listAll()) {
      if (asset.sourceType === 'global') global += 1;
      else project += 1;
      byKind[asset.kind] = (byKind[asset.kind] ?? 0) + 1;
      health.push(this.checkRecord(asset));
    }
    return {
      total: global + project,
      global,
      project,
      byKind,
      health,
    };
  }

  /** 解析素材文件绝对路径；version 指定时返回被项目固定的历史版本快照。 */
  resolveFile(scope: Scope, id: string, version?: number): string | null {
    const record = this.get(scope, id);
    let relative = record.file;
    if (version !== undefined && version !== record.version) {
      const entry = record.versions.find((item) => item.version === version);
      if (!entry) return null;
      relative = entry.file;
    }
    if (relative === '') return null;
    return this.resolveAbsolute(this.rootFor(scope), relative);
  }

  /**
   * 阶段六：素材在指定版本下的真实预览图（版本快照目录内）。
   * 素材库索引的 file 指向描述符 JSON，图片相对路径写在描述符里；
   * 因此必须先定位版本对应的描述符，再由描述符白名单解析图片，
   * 这样「项目固定 v0、全局更新到 v3」时读到的仍是 v0 快照的图片。
   */
  resolvePreviewFile(scope: Scope, id: string, version?: number): string | null {
    const descriptorPath = this.resolveFile(scope, id, version);
    if (!descriptorPath || !existsSync(descriptorPath)) return null;
    // V1.0 迁移进来的场景 / 道具本身就是 svg 图片，没有 V1.2 描述符。
    if (descriptorPath.toLowerCase().endsWith('.svg')) return descriptorPath;
    const record = this.get(scope, id);
    let relative = '';
    try {
      const raw = JSON.parse(readFileSync(descriptorPath, 'utf8')) as unknown;
      if (record.kind === 'prop') {
        const descriptor = propEditorDescriptorSchema.parse(raw);
        relative = descriptor.cover.file || descriptor.image.file;
      } else if (record.kind === 'scene') {
        const descriptor = sceneEditorDescriptorSchema.parse(raw);
        relative = descriptor.cover || descriptor.background.file;
      } else {
        // V1.2 人物编辑器描述符优先；V1.0 迁移进来的人物是旧 character.json 结构，
        // 取第一个分层文件作为预览，保证旧素材在工作台选择器里也能显示真实缩略图。
        const modern = characterEditorDescriptorSchema.safeParse(raw);
        if (modern.success) {
          const descriptor = modern.data;
          relative =
            descriptor.mode === 'full_image'
              ? (descriptor.fullImage.standing?.file ??
                descriptor.fullImage.sitting?.file ??
                '')
              : (descriptor.layered.standing.layers.find((layer) => layer.file !== '')?.file ??
                descriptor.layered.sitting.layers.find((layer) => layer.file !== '')?.file ??
                '');
        } else {
          const legacy = characterDescriptorSchema.parse(raw);
          relative =
            legacy.postures.standing.layers.find((layer) => layer.file !== '')?.file ??
            legacy.postures.sitting.layers.find((layer) => layer.file !== '')?.file ??
            '';
        }
      }
    } catch {
      return null;
    }
    if (relative === '') return null;
    this.assertSafeRelativePath(relative);
    const absolute = path.resolve(
      path.dirname(descriptorPath),
      ...relative.replace(/\\/g, '/').split('/'),
    );
    const root = this.rootFor(scope);
    if (!absolute.startsWith(root + path.sep) || !existsSync(absolute)) return null;
    return absolute;
  }

  // ---------------- 引用关系 ----------------

  readReferences(projectId: string): ReferencesSnapshot {
    const filePath = path.join(this.projectDir(projectId), 'references.json');
    if (!existsSync(filePath)) return { references: [], unknownCount: 0 };
    let parsed: ReturnType<typeof assetReferencesFileSchema.parse>;
    try {
      parsed = assetReferencesFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io('项目引用关系文件校验失败，请检查 references.json。', cause);
    }
    const references: AssetReference[] = [];
    let unknownCount = 0;
    for (const item of parsed.assets) {
      const result = assetReferenceSchema.safeParse(item);
      if (result.success) references.push(result.data);
      else unknownCount += 1;
    }
    return { references, unknownCount };
  }

  writeReferences(projectId: string, references: AssetReference[]): void {
    const filePath = path.join(this.projectDir(projectId), 'references.json');
    atomicWriteJson(
      filePath,
      assetReferencesFileSchema.parse({ version: 1, assets: references }),
    );
  }

  /** V1.2.2：只迁移/改归属素材组，不计为新版本、不改动任何文件与姿态数据。 */
  setGroup(scope: Scope, id: string, groupId: string): AssetRecord {
    const indexPath = this.indexFor(scope);
    const index = this.readIndex(indexPath);
    const current = index.assets.find((item) => item.id === id);
    if (!current) throw errors.assetNotFound('素材不存在或已被删除。');
    const now = new Date().toISOString();
    const next = assetRecordSchema.parse({ ...current, groupId, updatedAt: now });
    this.writeIndex(indexPath, this.withAsset(index, index.assets.map((item) => (item.id === id ? next : item)), now));
    return next;
  }

  /** 组内素材按真实索引投影，供组详情、项目资源过滤和复制组使用。 */
  listByGroup(groupId: string, kind?: AssetKind): { asset: AssetRecord; projectId?: string }[] {
    return this.listAll().filter(
      (item) => item.asset.groupId === groupId && (kind === undefined || item.asset.kind === kind),
    );
  }

  /** 初始绑定素材主文件（新建人物草稿时由编辑服务调用），不计为新版本。 */
  attachFile(scope: Scope, id: string, file: string): AssetRecord {
    const indexPath = this.indexFor(scope);
    const index = this.readIndex(indexPath);
    const current = index.assets.find((item) => item.id === id);
    if (!current) throw errors.assetNotFound('素材不存在或已被删除。');
    this.assertSafeRelativePath(file);
    const now = new Date().toISOString();
    const next = assetRecordSchema.parse({ ...current, file, updatedAt: now });
    this.writeIndex(indexPath, this.withAsset(index, index.assets.map((item) => (item.id === id ? next : item)), now));
    return next;
  }

  /**
   * 批量导入全局素材记录（V1.0 迁移用）：只追加索引里尚不存在的 ID，
   * 已存在的记录一律跳过，绝不覆盖用户或后续阶段创建的素材。
   */
  addGlobalRecords(records: AssetRecord[]): number {
    const indexPath = this.globalIndexPath();
    const index = this.readIndex(indexPath);
    const known = new Set(index.assets.map((item) => item.id));
    const added = records.filter((record) => !known.has(record.id));
    if (added.length === 0) return 0;
    for (const record of added) this.assertSafeRelativePath(record.file);
    this.writeIndex(indexPath, this.withAsset(index, [...index.assets, ...added], new Date().toISOString()));
    return added.length;
  }

  /**
   * 合并引用（迁移 / 阶段六用）：按 assetId 合并实例列表，保留无法识别的旧条目，
   * 不覆盖已有引用版本，符合「无法识别的素材标记待检查」而非丢弃（PRD 13.3）。
   */
  mergeReferences(projectId: string, incoming: AssetReference[]): number {
    const filePath = path.join(this.projectDir(projectId), 'references.json');
    let raw: unknown[] = [];
    if (existsSync(filePath)) {
      const parsed = assetReferencesFileSchema.parse(
        JSON.parse(readFileSync(filePath, 'utf8')) as unknown,
      );
      raw = parsed.assets;
    }
    const known = new Map<string, AssetReference>();
    const unknownItems: unknown[] = [];
    for (const item of raw) {
      const result = assetReferenceSchema.safeParse(item);
      if (result.success) known.set(result.data.assetId, result.data);
      else unknownItems.push(item);
    }
    for (const item of incoming) {
      const existing = known.get(item.assetId);
      if (!existing) {
        known.set(item.assetId, item);
        continue;
      }
      existing.instances = [...new Set([...existing.instances, ...item.instances])];
    }
    atomicWriteJson(
      filePath,
      assetReferencesFileSchema.parse({ version: 1, assets: [...unknownItems, ...known.values()] }),
    );
    return known.size;
  }

  /** 追加引用（不覆盖已有实例），供阶段六工作台添加资源使用。 */
  addReference(
    projectId: string,
    assetId: string,
    version: number,
    sourceType: AssetSourceType,
    instanceId: string,
  ): void {
    const snapshot = this.readReferences(projectId);
    const existing = snapshot.references.find((item) => item.assetId === assetId);
    if (existing) {
      if (!existing.instances.includes(instanceId)) existing.instances.push(instanceId);
    } else {
      snapshot.references.push({ assetId, version, sourceType, instances: [instanceId] });
    }
    this.writeReferences(projectId, snapshot.references);
  }

  removeInstance(projectId: string, assetId: string, instanceId: string): void {
    const snapshot = this.readReferences(projectId);
    const next: AssetReference[] = [];
    for (const item of snapshot.references) {
      if (item.assetId !== assetId) {
        next.push(item);
        continue;
      }
      const instances = item.instances.filter((id) => id !== instanceId);
      if (instances.length > 0) next.push({ ...item, instances });
    }
    this.writeReferences(projectId, next);
  }

  /** 阶段六：用户主动把项目引用推进到指定版本，绝不自动调用。 */
  setReferenceVersion(projectId: string, assetId: string, version: number): void {
    const snapshot = this.readReferences(projectId);
    const next = snapshot.references.map((item) =>
      item.assetId === assetId ? { ...item, version } : item,
    );
    this.writeReferences(projectId, next);
  }

  /** 跨项目引用查询，删除保护与「主动更新版本」都依赖它。 */
  findUsages(assetId: string): AssetUsage[] {
    const usages: AssetUsage[] = [];
    for (const projectId of this.listProjectIds()) {
      const reference = this.readReferences(projectId).references.find(
        (item) => item.assetId === assetId,
      );
      if (!reference) continue;
      usages.push({
        projectId,
        projectName: this.readProjectName(projectId),
        version: reference.version,
        instances: reference.instances,
      });
    }
    return usages;
  }

  listProjectIds(): string[] {
    if (!existsSync(this.projectsDir)) return [];
    return readdirSync(this.projectsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[0-9a-f-]{36}$/i.test(entry.name))
      .map((entry) => entry.name);
  }

  // ---------------- 内部工具 ----------------

  private list(scope: Scope, kind?: AssetKind): AssetRecord[] {
    const assets = this.readIndex(this.indexFor(scope)).assets;
    return (kind ? assets.filter((asset) => asset.kind === kind) : assets).slice();
  }

  private indexFor(scope: Scope): string {
    return scope.sourceType === 'global'
      ? this.globalIndexPath()
      : this.projectIndexPath(scope.projectId ?? '');
  }

  private rootFor(scope: Scope): string {
    return scope.sourceType === 'global'
      ? this.globalRoot
      : this.projectAssetsDir(scope.projectId ?? '');
  }

  private projectDir(projectId: string): string {
    return resolveProjectDir(this.projectsDir, projectId);
  }

  private withAsset(index: AssetLibraryIndex, assets: AssetRecord[], now: string): AssetLibraryIndex {
    return assetLibraryIndexSchema.parse({ ...index, assets, updatedAt: now });
  }

  private readIndex(indexPath: string): AssetLibraryIndex {
    if (!existsSync(indexPath)) return createEmptyLibraryIndex();
    try {
      return assetLibraryIndexSchema.parse(JSON.parse(readFileSync(indexPath, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io(`素材库索引校验失败，请检查 ${path.basename(indexPath)}。`, cause);
    }
  }

  private writeIndex(indexPath: string, index: AssetLibraryIndex): void {
    mkdirSync(path.dirname(indexPath), { recursive: true });
    try {
      atomicWriteJson(indexPath, assetLibraryIndexSchema.parse(index));
    } catch (cause) {
      throw errors.io('写入素材库索引失败，原有数据未被修改。', cause);
    }
  }

  /** 路径白名单：只允许库根内的相对 POSIX 路径，杜绝 .. 穿越与绝对路径。 */
  assertSafeRelativePath(relative: string): void {
    const segments = relative.replace(/\\/g, '/').split('/');
    if (
      relative.startsWith('/') ||
      segments.some(
        (segment) =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          !/^[\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)*$/u.test(segment),
      )
    ) {
      throw errors.validation('非法素材路径，已拒绝访问。');
    }
  }

  private resolveAbsolute(root: string, relative: string): string {
    this.assertSafeRelativePath(relative);
    const absolute = path.resolve(root, ...relative.replace(/\\/g, '/').split('/'));
    if (!absolute.startsWith(root + path.sep)) {
      throw errors.validation('非法素材路径，已拒绝访问。');
    }
    return absolute;
  }

  /** 旧版本文件快照目录：versions/<id>/v<N>/（在素材目录之外，避免递归自复制）。 */
  private snapshotFile(scope: Scope, record: AssetRecord): string {
    const root = this.rootFor(scope);
    const source = this.resolveAbsolute(root, record.file);
    if (!existsSync(source)) return record.file;
    const dir = path.join(root, 'versions', record.id, `v${record.version}`);
    mkdirSync(dir, { recursive: true });
    cpSync(path.dirname(source), dir, { recursive: true });
    return `versions/${record.id}/v${record.version}/${path.basename(record.file)}`;
  }

  private checkRecord(record: AssetRecord): AssetHealthResult {
    const scope: Scope = {
      sourceType: record.sourceType,
      ...(record.sourceType === 'project' ? { projectId: record.projectId } : {}),
    };
    const base = { assetId: record.id, sourceType: record.sourceType };
    // 注入式节点级检查器只认识全局素材库的描述符目录；项目素材走默认文件检查，
    // 避免把项目记录的 ID 误当成全局记录去读 / 写 character.json。
    const checker = record.sourceType === 'global' ? this.healthCheckers.get(record.kind) : undefined;
    if (checker) {
      const checked = checker(record);
      if (checked) return { ...base, health: checked.health, missingFiles: checked.missingFiles };
    }
    if (record.file === '') {
      return { ...base, health: 'unconfigured' satisfies AssetHealth, missingFiles: [`${record.id}:file`] };
    }
    const absolute = this.resolveAbsolute(this.rootFor(scope), record.file);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      return { ...base, health: 'file_error' satisfies AssetHealth, missingFiles: [record.file] };
    }
    // 分层人物：进一步核对 character.json 声明的分层文件，缺层如实标记为部分缺失。
    if (record.mode === 'layered' && record.file.endsWith('.json')) {
      const missing = this.checkLayeredFiles(record.file, absolute, this.rootFor(scope));
      if (missing === null) {
        return { ...base, health: 'file_error' satisfies AssetHealth, missingFiles: [record.file] };
      }
      if (missing.length > 0) {
        return { ...base, health: 'partial' satisfies AssetHealth, missingFiles: missing };
      }
    }
    return { ...base, health: 'complete' satisfies AssetHealth, missingFiles: [] };
  }

  private checkLayeredFiles(relative: string, absolute: string, root: string): string[] | null {
    try {
      const descriptor = characterDescriptorSchema.parse(
        JSON.parse(readFileSync(absolute, 'utf8')) as unknown,
      );
      const baseDir = path.posix.dirname(relative);
      const missing: string[] = [];
      for (const posture of Object.values(descriptor.postures)) {
        for (const layer of posture.layers) {
          const layerRelative = `${baseDir}/${layer.file}`;
          let layerAbsolute: string;
          try {
            layerAbsolute = this.resolveAbsolute(root, layerRelative);
          } catch {
            layerAbsolute = '';
          }
          if (layerAbsolute === '' || !existsSync(layerAbsolute)) missing.push(layerRelative);
        }
      }
      return missing;
    } catch {
      return null;
    }
  }

  private readProjectName(projectId: string): string {
    try {
      const raw = readFileSync(path.join(this.projectDir(projectId), 'project.json'), 'utf8');
      const parsed = JSON.parse(raw) as { name?: unknown };
      return typeof parsed.name === 'string' ? parsed.name : projectId;
    } catch {
      return projectId;
    }
  }
}

/** 供迁移服务复用：从 animation.json 收集真实素材引用（不改原文件）。 */
export function collectStageReferences(stagePath: string): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  if (!existsSync(stagePath)) return result;
  let stage: ReturnType<typeof stageDataSchema.parse>;
  try {
    stage = stageDataSchema.parse(JSON.parse(readFileSync(stagePath, 'utf8')) as unknown);
  } catch {
    return result;
  }
  const add = (assetId: string | null | undefined, instanceId: string): void => {
    if (!assetId) return;
    const set = result.get(assetId) ?? new Set<string>();
    set.add(instanceId);
    result.set(assetId, set);
  };
  for (const scene of stage.scenes) {
    add(scene.backgroundAssetId, `${scene.id}:background`);
    for (const object of scene.objects) add(object.assetId, object.id);
    for (const character of scene.characters) add(character.assetId, character.id);
  }
  return result;
}
