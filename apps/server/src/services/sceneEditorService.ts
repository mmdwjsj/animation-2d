import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createEmptySceneDescriptor,
  sceneEditorDescriptorSchema,
  sceneEditorUploadRequestSchema,
  type AssetHealth,
  type AssetRecord,
  type SceneEditorDescriptor,
  type SceneEditorState,
  type SceneProp,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import { validateImage } from '../utils/imageValidation';
import type { AssetLibraryService } from './assetLibraryService';

/**
 * V1.2 阶段三：场景素材编辑服务（PRD 7.1 - 7.4 / 15.2）。
 *
 * 真实持久化：scene.json + 背景图 + 道具图都落在 <global-assets>/scene/<assetId>/，
 * 每次保存 / 上传前由素材库生成真实旧版本快照（versions/<id>/vN/）。
 * 画布数据（坐标、尺寸、图层、适配）全部来自描述符，不存在浏览器临时状态冒充功能。
 */
export class SceneEditorService {
  private readonly globalRoot: string;
  private propImageResolver: ((assetId: string) => string | null) | null = null;

  constructor(private readonly library: AssetLibraryService) {
    this.globalRoot = library.globalAssetsDir;
  }

  /** 阶段四注入：道具素材的 file 是 prop.json，需解析出真实主图文件。 */
  setPropImageResolver(resolver: (assetId: string) => string | null): void {
    this.propImageResolver = resolver;
  }

  /** 新建场景：允许先创建空白草稿，不伪造背景或道具图片。 */
  createScene(input: {
    name: string;
    description?: string;
    category?: string;
    width?: number;
    height?: number;
    aspectRatio?: string;
    groupId?: string;
  }): SceneEditorState {
    const record = this.library.create(
      { sourceType: 'global' },
      {
        name: input.name,
        kind: 'scene',
        mode: 'full_image',
        description: input.description,
        category: input.category,
        width: input.width,
        height: input.height,
        ...(input.groupId ? { groupId: input.groupId } : {}),
      },
    );
    mkdirSync(this.dirFor(record.id), { recursive: true });
    const now = new Date().toISOString();
    const descriptor = createEmptySceneDescriptor({
      id: record.id,
      name: record.name,
      description: input.description,
      width: input.width,
      height: input.height,
      aspectRatio: input.aspectRatio,
      createdAt: now,
    });
    atomicWriteJson(this.descriptorPath(record.id), descriptor);
    this.library.attachFile(
      { sourceType: 'global' },
      record.id,
      `scene/${record.id}/scene.json`,
    );
    return this.getState(record.id);
  }

  /**
   * 供素材库状态接口复用的场景级健康检查：与编辑器共用同一套文件收集逻辑。
   * 返回 null 表示不是本服务管理的场景（V1.0 静态 svg 场景），交给默认检查。
   */
  healthFor(record: AssetRecord): { health: AssetHealth; missingFiles: string[] } | null {
    if (record.kind !== 'scene') return null;
    const filePath = this.descriptorPath(record.id);
    if (!existsSync(filePath)) return null;
    let descriptor: SceneEditorDescriptor;
    try {
      descriptor = sceneEditorDescriptorSchema.parse(
        JSON.parse(readFileSync(filePath, 'utf8')) as unknown,
      );
    } catch {
      return { health: 'file_error', missingFiles: [`${record.id}:scene.json`] };
    }
    const files = collectSceneFiles(descriptor);
    if (files.length === 0) {
      return { health: 'unconfigured', missingFiles: [`${record.id}:background`] };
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

  getState(id: string): SceneEditorState {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const checked = this.healthFor(record) ?? {
      health: 'unconfigured' as AssetHealth,
      missingFiles: [`${id}:scene.json`],
    };
    return {
      descriptor,
      asset: record,
      health: checked.health,
      missingFiles: checked.missingFiles,
    };
  }

  /** 保存整个描述符：名称、画布、背景属性、道具布局、锚点。 */
  saveDescriptor(id: string, input: unknown): SceneEditorState {
    const record = this.getRecord(id);
    const descriptor = sceneEditorDescriptorSchema.parse(input);
    if (descriptor.id !== id) throw errors.validation('场景 ID 与请求路径不一致，保存已取消。');
    for (const file of collectSceneFiles(descriptor)) this.assertSafe(file);
    if (descriptor.background.fit === 'stretch' && !descriptor.background.stretchConfirmed) {
      throw errors.validation('拉伸适配可能使背景明显变形，请先确认后再保存。');
    }

    const updated = this.bump(record, '编辑场景素材', descriptor.name, {
      width: descriptor.canvas.width,
      height: descriptor.canvas.height,
    });
    this.writeDescriptor(
      id,
      sceneEditorDescriptorSchema.parse({
        ...descriptor,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  /** 上传 / 替换背景或道具图片：真实校验格式、尺寸、大小与文件名。 */
  uploadFile(id: string, input: unknown): SceneEditorState {
    const request = sceneEditorUploadRequestSchema.parse(input);

    const record = this.getRecord(id);
    const state = this.getState(id);
    const descriptor = state.descriptor;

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

    let relative: string;
    if (request.target === 'background') {
      relative = `background.${image.extension}`;
    } else {
      const propId = request.propId ?? `prop-${randomUUID().slice(0, 8)}`;
      relative = `props/${propId}.${image.extension}`;
    }
    this.assertSafe(relative);
    const absolute = this.absoluteFor(id, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });

    // 旧版本快照必须在覆盖任何文件之前生成。
    this.bump(record, `上传${request.target === 'background' ? '背景' : '道具'}图片`);
    atomicWriteBuffer(absolute, image.buffer);

    const next = structuredClone(descriptor);
    if (request.target === 'background') {
      const fit = next.background.fit === 'stretch' && !next.background.stretchConfirmed
        ? 'cover'
        : next.background.fit;
      next.background = {
        file: relative,
        naturalWidth: image.width,
        naturalHeight: image.height,
        x: 0,
        y: 0,
        width: next.canvas.width,
        height: next.canvas.height,
        scale: 1,
        fit,
        stretchConfirmed: fit === 'stretch',
      };
    } else {
      const propId = path.basename(relative).split('.')[0];
      const existing = next.props.find((item) => item.id === propId);
      if (existing) {
        const oldAbsolute = this.absoluteFor(id, existing.file);
        if (existing.file !== relative && existsSync(oldAbsolute)) rmSync(oldAbsolute, { force: true });
        existing.file = relative;
      } else {
        const width = Math.min(image.width, next.canvas.width);
        const height = Math.min(image.height, next.canvas.height);
        const prop: SceneProp = {
          id: propId,
          name: request.filename.replace(/\.[^.]+$/, '').slice(0, 80) || '道具',
          assetId: '',
          assetVersion: 0,
          file: relative,
          x: Math.round((next.canvas.width - width) / 2),
          y: Math.round((next.canvas.height - height) / 2),
          width,
          height,
          rotation: 0,
          zIndex: next.props.reduce((max, item) => Math.max(max, item.zIndex), -1) + 1,
          visible: true,
        };
        next.props.push(prop);
      }
    }
    return this.persist(id, next);
  }

  /** 从全局素材库添加道具：复制真实文件到场景目录，实例独立（PRD 7.4 / 9.4）。 */
  addPropFromLibrary(id: string, assetId: string, name?: string): SceneEditorState {
    const record = this.getRecord(id);
    const source = this.library.get({ sourceType: 'global' }, assetId);
    if (source.kind !== 'prop') throw errors.validation('只能从素材库添加道具素材。');
    let sourceAbsolute = this.library.resolveFile({ sourceType: 'global' }, assetId);
    if (this.propImageResolver) {
      // 新道具的索引 file 是描述符 prop.json，必须改用描述符声明的真实主图。
      sourceAbsolute = this.propImageResolver(assetId);
    }
    if (!sourceAbsolute || !existsSync(sourceAbsolute)) {
      throw errors.validation('该道具尚未上传主图或文件不存在，无法添加到场景。');
    }
    const extension = path.extname(sourceAbsolute).toLowerCase();
    const propId = `prop-${randomUUID().slice(0, 8)}`;
    const relative = `props/${propId}${extension}`;
    this.assertSafe(relative);
    mkdirSync(path.dirname(this.absoluteFor(id, relative)), { recursive: true });

    this.bump(record, `添加道具 ${source.name}`);
    copyFileSync(sourceAbsolute, this.absoluteFor(id, relative));

    const descriptor = this.readDescriptor(record);
    const next = structuredClone(descriptor);
    const width = Math.min(source.width, next.canvas.width);
    const height = Math.min(source.height, next.canvas.height);
    next.props.push({
      id: propId,
      name: (name ?? source.name).slice(0, 80),
      assetId: source.id,
      assetVersion: source.version,
      file: relative,
      x: Math.round((next.canvas.width - width) / 2),
      y: Math.round((next.canvas.height - height) / 2),
      width,
      height,
      rotation: 0,
      zIndex: next.props.reduce((max, item) => Math.max(max, item.zIndex), -1) + 1,
      visible: true,
    });
    return this.persist(id, next);
  }

  /**
   * 阶段四：把全局道具的新版本主动应用到指定场景（PRD 9.5）。
   * 只更新该道具在场景内的图片副本与固定版本，保留场景自身布局、其他道具与背景；
   * 场景自己的版本快照由 bump 生成，不改动全局素材索引里的引用关系。
   */
  applyPropVersion(
    propId: string,
    version: number,
    imageAbsolute: string,
    sceneIds: Set<string>,
  ): string[] {
    if (!existsSync(imageAbsolute)) throw errors.validation('道具主图文件不存在，无法同步。');
    const extension = path.extname(imageAbsolute).toLowerCase();
    const synced: string[] = [];
    for (const scene of this.library.listGlobal('scene')) {
      if (!sceneIds.has(scene.id)) continue;
      const descriptorPath = this.descriptorPath(scene.id);
      if (!existsSync(descriptorPath)) continue;
      const descriptor = this.readDescriptor(scene);
      const matches = descriptor.props.filter(
        (prop) => prop.assetId === propId && prop.assetVersion < version,
      );
      if (matches.length === 0) continue;
      this.bump(scene, `同步道具 ${propId} 至 v${version}`);
      const next = structuredClone(descriptor);
      for (const prop of next.props) {
        if (prop.assetId !== propId || prop.assetVersion >= version) continue;
        const oldFile = prop.file;
        const relative = `props/${prop.id}${extension}`;
        this.assertSafe(relative);
        const target = this.absoluteFor(scene.id, relative);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(imageAbsolute, target);
        if (oldFile !== '' && oldFile !== relative) {
          const oldAbsolute = this.absoluteFor(scene.id, oldFile);
          if (existsSync(oldAbsolute)) rmSync(oldAbsolute, { force: true });
        }
        prop.file = relative;
        prop.assetVersion = version;
      }
      this.persist(scene.id, next);
      synced.push(scene.id);
    }
    return synced;
  }

  /** 删除背景或某个道具：只清对应文件与数据，不影响其他布局。 */
  deleteFile(id: string, input: { target: 'background' | 'prop'; propId?: string }): SceneEditorState {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const next = structuredClone(descriptor);
    let removed = '';
    if (input.target === 'background') {
      removed = next.background.file;
      if (removed === '') throw errors.validation('该场景尚未配置背景。');
      next.background = {
        ...next.background,
        file: '',
        naturalWidth: 0,
        naturalHeight: 0,
      };
    } else {
      if (!input.propId) throw errors.validation('删除道具时必须指定道具 ID。');
      const index = next.props.findIndex((item) => item.id === input.propId);
      if (index < 0) throw errors.validation('道具不存在或已被删除。');
      removed = next.props[index].file;
      next.props.splice(index, 1);
    }
    this.assertSafe(removed === '' ? 'placeholder.svg' : removed);
    this.bump(record, `删除${input.target === 'background' ? '背景' : '道具'}`);
    const absolute = this.absoluteFor(id, removed);
    if (removed !== '' && existsSync(absolute)) rmSync(absolute, { force: true });
    return this.persist(id, next);
  }

  /** 图片访问白名单：只允许描述符已声明的文件，杜绝任意文件读取。 */
  resolveSceneFile(id: string, relative: string): string | null {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    if (!collectSceneFiles(descriptor).includes(relative)) return null;
    this.assertSafe(relative);
    const absolute = this.absoluteFor(id, relative);
    return existsSync(absolute) ? absolute : null;
  }

  // ---------------- 内部 ----------------

  private getRecord(id: string): AssetRecord {
    const record = this.library.get({ sourceType: 'global' }, id);
    if (record.kind !== 'scene') throw errors.validation('该素材不是场景素材。');
    return record;
  }

  private dirFor(id: string): string {
    return path.join(this.globalRoot, 'scene', id);
  }

  private descriptorPath(id: string): string {
    return path.join(this.dirFor(id), 'scene.json');
  }

  private absoluteFor(id: string, relative: string): string {
    this.assertSafe(relative);
    return path.join(this.dirFor(id), ...relative.split('/'));
  }

  private bump(
    record: AssetRecord,
    note: string,
    name: string = record.name,
    size?: { width: number; height: number },
  ): AssetRecord {
    return this.library.update(
      { sourceType: 'global' },
      record.id,
      { name, note, ...(size ?? {}) },
    );
  }

  private persist(id: string, descriptor: SceneEditorDescriptor): SceneEditorState {
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      sceneEditorDescriptorSchema.parse({
        ...descriptor,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  private writeDescriptor(id: string, descriptor: SceneEditorDescriptor): void {
    mkdirSync(this.dirFor(id), { recursive: true });
    try {
      atomicWriteJson(this.descriptorPath(id), sceneEditorDescriptorSchema.parse(descriptor));
    } catch (cause) {
      throw errors.io('保存场景描述失败，原有数据未被修改。', cause);
    }
  }

  /**
   * 兼容两种情况：
   * 1) 复制场景生成了新的 assetId 与名称，描述符内容需重新绑定；
   * 2) V1.0 迁移进来的 svg 场景被打开时，提升为可编辑描述符，原 svg 文件保留为背景。
   */
  private readDescriptor(record: AssetRecord): SceneEditorDescriptor {
    const filePath = this.descriptorPath(record.id);
    if (!existsSync(filePath)) {
      const legacyFile = record.file !== '' ? path.basename(record.file) : '';
      const legacyAbsolute = legacyFile === '' ? '' : this.absoluteFor(record.id, legacyFile);
      const now = new Date().toISOString();
      const fresh = createEmptySceneDescriptor({
        id: record.id,
        name: record.name,
        description: record.description,
        width: record.width,
        height: record.height,
        createdAt: record.createdAt,
      });
      if (legacyFile !== '' && existsSync(legacyAbsolute)) {
        fresh.background = {
          ...fresh.background,
          file: legacyFile,
          naturalWidth: record.width,
          naturalHeight: record.height,
          width: record.width,
          height: record.height,
        };
        fresh.updatedAt = now;
      }
      this.writeDescriptor(record.id, fresh);
      this.library.attachFile(
        { sourceType: 'global' },
        record.id,
        `scene/${record.id}/scene.json`,
      );
      return fresh;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('场景描述文件损坏，无法读取。', cause);
    }
    const parsed = sceneEditorDescriptorSchema.parse(raw);
    if (parsed.id === record.id) return parsed;
    const rebound = sceneEditorDescriptorSchema.parse({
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

function collectSceneFiles(descriptor: SceneEditorDescriptor): string[] {
  const files: string[] = [];
  if (descriptor.background.file) files.push(descriptor.background.file);
  if (descriptor.cover) files.push(descriptor.cover);
  for (const prop of descriptor.props) {
    if (prop.file) files.push(prop.file);
  }
  return files;
}
