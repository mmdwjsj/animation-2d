import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  createEmptyPropDescriptor,
  propEditorDescriptorSchema,
  propEditorUploadRequestSchema,
  sceneEditorDescriptorSchema,
  type AssetHealth,
  type AssetRecord,
  type PropEditorDescriptor,
  type PropEditorState,
  type PropEditorUploadRequest,
  type PropFileTarget,
  type PropSceneUsage,
  type PropSyncRequest,
  type PropSyncResult,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import { validateImage } from '../utils/imageValidation';
import type { AssetLibraryService } from './assetLibraryService';
import type { SceneEditorService } from './sceneEditorService';

/**
 * V1.2 阶段四：道具素材编辑服务（PRD 8 / 9 / 10.1 / 15.2）。
 *
 * 真实持久化：prop.json + 主图 + 封面图落在 <global-assets>/prop/<assetId>/，
 * 每次保存 / 上传前由素材库生成真实旧版本快照（versions/<id>/vN/）。
 * 同一全局道具可加入任意多个场景，场景实例固定版本；编辑全局道具不自动改变场景，
 * 由用户主动执行 syncToScenes 才更新场景内图片副本（PRD 9.3 / 9.4 / 9.5）。
 */
export class PropEditorService {
  private readonly globalRoot: string;
  private sceneEditor: SceneEditorService | null = null;

  constructor(private readonly library: AssetLibraryService) {
    this.globalRoot = library.globalAssetsDir;
  }

  /** 由 app.ts 注入场景服务，主动同步时复用场景自己的版本快照与写入逻辑。 */
  setSceneEditor(editor: SceneEditorService): void {
    this.sceneEditor = editor;
  }

  /** 新建道具：允许先创建空白草稿，不伪造图片（PRD 8 / 10.1）。 */
  createProp(input: {
    name: string;
    description?: string;
    category?: string;
    width?: number;
    height?: number;
    anchorX?: number;
    anchorY?: number;
    defaultZIndex?: number;
    groupId?: string;
  }): PropEditorState {
    const record = this.library.create(
      { sourceType: 'global' },
      {
        name: input.name,
        kind: 'prop',
        mode: 'full_image',
        description: input.description,
        category: input.category,
        width: input.width,
        height: input.height,
        anchorX: input.anchorX,
        anchorY: input.anchorY,
        ...(input.groupId ? { groupId: input.groupId } : {}),
      },
    );
    mkdirSync(this.dirFor(record.id), { recursive: true });
    const descriptor = createEmptyPropDescriptor({
      id: record.id,
      name: record.name,
      description: input.description,
      category: input.category,
      width: input.width,
      height: input.height,
      anchorX: input.anchorX,
      anchorY: input.anchorY,
      defaultZIndex: input.defaultZIndex,
      createdAt: record.createdAt,
    });
    atomicWriteJson(this.descriptorPath(record.id), descriptor);
    this.library.attachFile(
      { sourceType: 'global' },
      record.id,
      `prop/${record.id}/prop.json`,
    );
    return this.getState(record.id);
  }

  /**
   * 供素材库状态接口复用的道具级健康检查：与编辑器共用同一套文件收集逻辑。
   * 返回 null 表示不是本服务管理的道具（V1.0 静态 svg 道具），交给默认检查。
   */
  healthFor(record: AssetRecord): { health: AssetHealth; missingFiles: string[] } | null {
    if (record.kind !== 'prop') return null;
    const filePath = this.descriptorPath(record.id);
    if (!existsSync(filePath)) return null;
    let descriptor: PropEditorDescriptor;
    try {
      descriptor = propEditorDescriptorSchema.parse(
        JSON.parse(readFileSync(filePath, 'utf8')) as unknown,
      );
    } catch {
      return { health: 'file_error', missingFiles: [`${record.id}:prop.json`] };
    }
    const files = collectPropFiles(descriptor);
    if (descriptor.image.file === '') {
      return {
        health: files.length > 0 ? 'partial' : 'unconfigured',
        missingFiles: [`${record.id}:image`],
      };
    }
    const missing = files.filter((file) => !existsSync(this.absoluteFor(record.id, file)));
    if (missing.length > 0) {
      return {
        health: 'file_error',
        missingFiles: missing.map((file) => `${record.id}:${file}`),
      };
    }
    return { health: 'complete', missingFiles: [] };
  }

  /** 删除守卫：被场景复用的全局道具禁止直接永久删除并列出场景（PRD 9.5）。 */
  deletionGuard(record: AssetRecord): string | null {
    if (record.kind !== 'prop') return null;
    const usages = this.listUsages(record.id);
    if (usages.length === 0) return null;
    const names = usages.map((usage) => usage.sceneName).join('、');
    return `该道具已被 ${usages.length} 个场景复用（${names}），已阻止删除。请先在场景中移除对应道具。`;
  }

  getState(id: string): PropEditorState {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const checked = this.healthFor(record) ?? {
      health: 'unconfigured' as AssetHealth,
      missingFiles: [`${id}:prop.json`],
    };
    return {
      descriptor,
      asset: record,
      health: checked.health,
      missingFiles: checked.missingFiles,
      usages: this.listUsages(id),
    };
  }

  /** 保存描述符：名称、分类、描述、默认宽高、锚点、默认图层，同步素材库索引。 */
  saveDescriptor(id: string, input: unknown): PropEditorState {
    const record = this.getRecord(id);
    const descriptor = propEditorDescriptorSchema.parse(input);
    if (descriptor.id !== id) throw errors.validation('道具 ID 与请求路径不一致，保存已取消。');
    for (const file of collectPropFiles(descriptor)) this.assertSafe(file);

    const updated = this.bump(record, '编辑道具素材', {
      name: descriptor.name,
      category: descriptor.category,
      description: descriptor.description,
      width: descriptor.defaultWidth,
      height: descriptor.defaultHeight,
      anchorX: descriptor.anchorX,
      anchorY: descriptor.anchorY,
    });
    this.writeDescriptor(
      id,
      propEditorDescriptorSchema.parse({
        ...descriptor,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  /** 上传 / 替换主图或封面：真实校验格式、尺寸、大小、文件名与 base64。 */
  uploadFile(id: string, input: unknown): PropEditorState {
    const request = propEditorUploadRequestSchema.parse(input) as PropEditorUploadRequest;
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);

    const buffer = this.decodeBase64(request.base64);
    let image: ReturnType<typeof validateImage>;
    try {
      image = validateImage(buffer, request.filename);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : '图片校验失败。');
    }
    if (image.width <= 0 || image.height <= 0) {
      throw errors.validation('图片尺寸解析失败，无法使用。');
    }

    const relative = `${request.target}.${image.extension}`;
    this.assertSafe(relative);
    const absolute = this.absoluteFor(id, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });

    // 旧版本快照必须在覆盖任何文件之前生成。
    this.bump(record, `上传${request.target === 'image' ? '道具图片' : '道具封面'}`);
    const previous = descriptor[request.target].file;
    atomicWriteBuffer(absolute, image.buffer);

    const next = structuredClone(descriptor);
    next[request.target] = {
      file: relative,
      naturalWidth: image.width,
      naturalHeight: image.height,
    };
    // 首次上传主图时，默认宽高跟随真实图片尺寸；后续替换不覆盖用户设定。
    if (request.target === 'image' && previous === '') {
      next.defaultWidth = Math.min(image.width, 10000);
      next.defaultHeight = Math.min(image.height, 10000);
    }
    if (previous !== '' && previous !== relative) {
      const oldAbsolute = this.absoluteFor(id, previous);
      if (existsSync(oldAbsolute)) rmSync(oldAbsolute, { force: true });
    }
    return this.persist(id, next);
  }

  /** 删除主图或封面：只清对应文件与描述符字段，不破坏其他数据。 */
  deleteFile(id: string, target: PropFileTarget): PropEditorState {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const removed = descriptor[target].file;
    if (removed === '') {
      throw errors.validation(`该道具尚未配置${target === 'image' ? '主图' : '封面'}。`);
    }
    this.assertSafe(removed);
    this.bump(record, `删除${target === 'image' ? '道具图片' : '道具封面'}`);
    const absolute = this.absoluteFor(id, removed);
    if (existsSync(absolute)) rmSync(absolute, { force: true });
    const next = structuredClone(descriptor);
    next[target] = { file: '', naturalWidth: 0, naturalHeight: 0 };
    return this.persist(id, next);
  }

  /**
   * 供场景编辑器复用：道具索引的 file 指向 prop.json 描述符，
   * 添加到场景时必须解析出真实主图文件，不能把 prop.json 当图片复制。
   */
  resolveImageFile(id: string): string | null {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    if (descriptor.image.file === '') return null;
    const absolute = this.absoluteFor(id, descriptor.image.file);
    return existsSync(absolute) ? absolute : null;
  }

  /** 图片访问白名单：只允许描述符已声明的主图 / 封面，杜绝任意文件读取。 */
  resolvePropFile(id: string, relative: string): string | null {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    if (!collectPropFiles(descriptor).includes(relative)) return null;
    this.assertSafe(relative);
    const absolute = this.absoluteFor(id, relative);
    return existsSync(absolute) ? absolute : null;
  }

  /** 跨场景复用的真实引用关系：遍历场景描述符，不落盘为静态假状态。 */
  listUsages(id: string): PropSceneUsage[] {
    const record = this.library.get({ sourceType: 'global' }, id);
    if (record.kind !== 'prop') return [];
    const currentVersion = record.version;
    const result: PropSceneUsage[] = [];
    for (const scene of this.library.listGlobal('scene')) {
      const descriptorPath = path.join(this.globalRoot, 'scene', scene.id, 'scene.json');
      if (!existsSync(descriptorPath)) continue;
      let descriptor: ReturnType<typeof sceneEditorDescriptorSchema.parse>;
      try {
        descriptor = sceneEditorDescriptorSchema.parse(
          JSON.parse(readFileSync(descriptorPath, 'utf8')) as unknown,
        );
      } catch {
        continue;
      }
      const matches = descriptor.props.filter((prop) => prop.assetId === id);
      if (matches.length === 0) continue;
      const version = Math.min(...matches.map((prop) => prop.assetVersion));
      result.push({
        sceneId: scene.id,
        sceneName: descriptor.name || scene.name,
        instances: matches.map((prop) => prop.id),
        version,
        outdated: version < currentVersion,
      });
    }
    return result;
  }

  /** 主动把当前版本应用到已引用场景（PRD 9.5：用户主动更新，不自动覆盖）。 */
  syncToScenes(id: string, input: PropSyncRequest = {}): PropSyncResult {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    if (descriptor.image.file === '') {
      throw errors.validation('该道具尚未上传主图，无法同步到场景。');
    }
    const imageAbsolute = this.absoluteFor(id, descriptor.image.file);
    if (!existsSync(imageAbsolute)) {
      throw errors.validation('该道具的主图文件不存在，无法同步到场景。');
    }
    if (!this.sceneEditor) throw errors.io('场景编辑服务未初始化，无法同步道具版本。');
    const usages = this.listUsages(id);
    const allowed = input.sceneIds ? new Set(input.sceneIds) : null;
    const targets = usages.filter((usage) => usage.outdated && (!allowed || allowed.has(usage.sceneId)));
    if (targets.length === 0) {
      return { syncedScenes: [], skippedScenes: usages.map((usage) => usage.sceneId), version: record.version };
    }
    const synced = this.sceneEditor.applyPropVersion(
      id,
      record.version,
      imageAbsolute,
      new Set(targets.map((usage) => usage.sceneId)),
    );
    return {
      syncedScenes: synced,
      skippedScenes: usages.map((usage) => usage.sceneId).filter((sceneId) => !synced.includes(sceneId)),
      version: record.version,
    };
  }

  // ---------------- 内部 ----------------

  private getRecord(id: string): AssetRecord {
    const record = this.library.get({ sourceType: 'global' }, id);
    if (record.kind !== 'prop') throw errors.validation('该素材不是道具素材。');
    return record;
  }

  private dirFor(id: string): string {
    return path.join(this.globalRoot, 'prop', id);
  }

  private descriptorPath(id: string): string {
    return path.join(this.dirFor(id), 'prop.json');
  }

  private absoluteFor(id: string, relative: string): string {
    this.assertSafe(relative);
    return path.join(this.dirFor(id), ...relative.split('/'));
  }

  private bump(
    record: AssetRecord,
    note: string,
    fields: Record<string, unknown> = {},
  ): AssetRecord {
    return this.library.update({ sourceType: 'global' }, record.id, { ...fields, note });
  }

  private persist(id: string, descriptor: PropEditorDescriptor): PropEditorState {
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      propEditorDescriptorSchema.parse({
        ...descriptor,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  private writeDescriptor(id: string, descriptor: PropEditorDescriptor): void {
    mkdirSync(this.dirFor(id), { recursive: true });
    try {
      atomicWriteJson(this.descriptorPath(id), propEditorDescriptorSchema.parse(descriptor));
    } catch (cause) {
      throw errors.io('保存道具描述失败，原有数据未被修改。', cause);
    }
  }

  /**
   * 兼容两种情况：
   * 1) 复制道具生成了新的 assetId 与名称，描述符内容需重新绑定；
   * 2) V1.0 迁移进来的 svg 道具被打开时，提升为可编辑描述符，原 svg 保留为主图且不丢失。
   */
  private readDescriptor(record: AssetRecord): PropEditorDescriptor {
    const filePath = this.descriptorPath(record.id);
    if (!existsSync(filePath)) {
      const legacyFile = record.file !== '' ? path.basename(record.file) : '';
      const legacyAbsolute = legacyFile === '' ? '' : this.absoluteFor(record.id, legacyFile);
      const fresh = createEmptyPropDescriptor({
        id: record.id,
        name: record.name,
        description: record.description,
        category: record.category,
        width: record.width,
        height: record.height,
        anchorX: record.anchorX,
        anchorY: record.anchorY,
        createdAt: record.createdAt,
      });
      if (legacyFile !== '' && existsSync(legacyAbsolute)) {
        fresh.image = {
          file: legacyFile,
          naturalWidth: record.width,
          naturalHeight: record.height,
        };
        fresh.updatedAt = new Date().toISOString();
      }
      this.writeDescriptor(record.id, fresh);
      this.library.attachFile(
        { sourceType: 'global' },
        record.id,
        `prop/${record.id}/prop.json`,
      );
      return fresh;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('道具描述文件损坏，无法读取。', cause);
    }
    const parsed = propEditorDescriptorSchema.parse(raw);
    if (parsed.id === record.id) return parsed;
    const rebound = propEditorDescriptorSchema.parse({
      ...parsed,
      id: record.id,
      name: record.name,
      updatedAt: new Date().toISOString(),
    });
    this.writeDescriptor(record.id, rebound);
    return rebound;
  }

  private decodeBase64(value: string): Buffer {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(value)) {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
    try {
      const buffer = Buffer.from(value, 'base64');
      if (buffer.length === 0) throw new Error('empty');
      return buffer;
    } catch {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
  }

  private assertSafe(relative: string): void {
    this.library.assertSafeRelativePath(relative);
  }
}

function collectPropFiles(descriptor: PropEditorDescriptor): string[] {
  return [descriptor.image.file, descriptor.cover.file].filter((file) => file !== '');
}

/** 供场景编辑器复用：把当前道具图片同步到场景目录时复制真实文件。 */
export function copyPropImage(source: string, target: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
}
