import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  CHARACTER_LAYER_ROLE_LABELS,
  EYE_LABELS,
  MOUTH_LABELS,
  POSTURE_LABELS,
  POSTURE_VALUES,
  characterDescriptorSchema,
  characterEditorDescriptorSchema,
  characterEditorModeSchema,
  createEmptyLayeredPosture,
  type AssetRecord,
  type CharacterEditorDescriptor,
  type CharacterEditorLayer,
  type CharacterEditorMode,
  type CharacterEditorState,
  type CharacterEditorUploadRequest,
  type CharacterNode,
  type CharacterNodeStatus,
  type CharacterEditorPosture,
  type ImageExtension,
  type Posture,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import { validateImage } from '../utils/imageValidation';
import type { AssetLibraryService } from './assetLibraryService';

interface NodeTarget {
  posture: Posture;
  layer?: CharacterEditorLayer;
}

const MODE_BY_RECORD: Record<string, CharacterEditorMode> = {
  full_image: 'full_image',
  layered: 'layered',
};

/**
 * V1.2 阶段二：人物素材编辑服务（PRD 6.3 / 6.4 / 6.5 / 6.7）。
 * 所有素材文件与描述符都真实落盘在全局素材库人物目录下，刷新后仍然存在。
 */
export class CharacterEditorService {
  private readonly globalRoot: string;

  constructor(private readonly library: AssetLibraryService) {
    this.globalRoot = library.globalAssetsDir;
  }

  /** 新建人物：先建空白索引记录，再建描述符文件，不伪造任何图片。 */
  createCharacter(input: {
    name: string;
    description?: string;
    category?: string;
    mode?: CharacterEditorMode;
  }): CharacterEditorState {
    const mode = input.mode ?? 'full_image';
    const record = this.library.create(
      { sourceType: 'global' },
      { name: input.name, kind: 'character', mode, description: input.description, category: input.category },
    );
    const dir = this.dirFor(record.id);
    mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    const descriptor = characterEditorDescriptorSchema.parse({
      id: record.id,
      name: record.name,
      mode,
      version: 0,
      scale: 1,
      description: input.description ?? '',
      anchor: { x: 0.5, y: 1 },
      fullImage: { standing: null, sitting: null },
      layered: {
        standing: createEmptyLayeredPosture(),
        sitting: createEmptyLayeredPosture(),
      },
      createdAt: now,
      updatedAt: now,
    });
    atomicWriteJson(this.descriptorPath(record.id), descriptor);
    this.library.attachFile(
      { sourceType: 'global' },
      record.id,
      `character/${record.id}/character.json`,
    );
    return this.getState(record.id);
  }

  /**
   * 供素材库状态接口复用的节点级健康检查：与编辑器共用 computeNodes / healthFrom，
   * 避免列表显示「完整」而编辑器显示「部分缺失」两套结论。
   */
  healthFor(record: AssetRecord): { health: CharacterEditorState['health']; missingFiles: string[] } {
    const descriptor = this.readDescriptor(record);
    const nodes = this.computeNodes(descriptor);
    return {
      health: healthFrom(nodes),
      missingFiles: nodes
        .filter((node) => !node.configured || !node.exists)
        .map((node) => `${record.id}:${node.node}`),
    };
  }

  /** 编辑器状态：描述符 + 资产记录 + 节点级缺失状态 + 整体健康状态。 */
  getState(id: string): CharacterEditorState {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const nodes = this.computeNodes(descriptor);
    return {
      descriptor,
      asset: record,
      nodes,
      health: healthFrom(nodes),
    };
  }

  /** 保存整个描述符（名称、锚点、缩放、层位置尺寸图层显示状态）。 */
  saveDescriptor(id: string, input: unknown): CharacterEditorState {
    const record = this.getRecord(id);
    const descriptor = characterEditorDescriptorSchema.parse(input);
    if (descriptor.id !== id) throw errors.validation('人物 ID 与请求路径不一致，保存已取消。');
    for (const file of collectFiles(descriptor)) this.assertSafe(file);

    // 先升级版本并快照旧文件，再写新描述符：历史版本内容不会被覆盖。
    // 名称同时写回素材库索引，避免列表页与编辑器显示不一致。
    const updated = this.bump(record, '编辑人物素材', descriptor.name);
    const next = characterEditorDescriptorSchema.parse({
      ...descriptor,
      version: updated.version,
      updatedAt: new Date().toISOString(),
    });
    this.writeDescriptor(record.id, next);
    return this.getState(id);
  }

  /** 上传 / 替换某个节点的图片：真实校验格式、尺寸、大小与文件名。 */
  uploadNode(id: string, request: CharacterEditorUploadRequest): CharacterEditorState {
    const record = this.getRecord(id);
    const state = this.getState(id);
    const descriptor = state.descriptor;
    const target = this.findTarget(descriptor, request.node);
    if (!target) throw errors.validation(`节点「${request.node}」不属于当前素材模式。`);

    let buffer: Buffer;
    try {
      buffer = Buffer.from(request.base64, 'base64');
    } catch {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(request.base64) || buffer.length === 0) {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
    let image: ReturnType<typeof validateImage>;
    try {
      image = validateImage(buffer, request.filename);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : '图片校验失败。');
    }
    if (image.width <= 0 || image.height <= 0) {
      throw errors.validation('图片尺寸解析失败，无法使用。');
    }

    const relative = this.fileForNode(request.node, image.extension);
    this.assertSafe(relative);
    const absolute = path.join(this.dirFor(id), ...relative.split('/'));
    mkdirSync(path.dirname(absolute), { recursive: true });

    // 旧版本快照必须在写新文件之前。
    this.bump(record, `上传 ${request.node}`);
    atomicWriteBuffer(absolute, image.buffer);

    const next = structuredClone(descriptor);
    const nextTarget = this.findTarget(next, request.node);
    if (!nextTarget) throw errors.validation('节点状态已变化，请刷新后重试。');
    if (nextTarget.layer) {
      nextTarget.layer.file = relative;
    } else {
      next.fullImage[nextTarget.posture] = {
        file: relative,
        width: image.width,
        height: image.height,
      };
    }
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      characterEditorDescriptorSchema.parse({
        ...next,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  /** 删除节点图片：只清该节点的 file，不删除其他节点与模式数据。 */
  deleteNode(id: string, node: CharacterNode): CharacterEditorState {
    const record = this.getRecord(id);
    const state = this.getState(id);
    const descriptor = state.descriptor;
    const target = this.findTarget(descriptor, node);
    if (!target) throw errors.validation(`节点「${node}」不属于当前素材模式。`);
    const currentFile = target.layer?.file ?? descriptor.fullImage[target.posture]?.file ?? '';
    if (currentFile === '') throw errors.validation('该节点尚未配置素材。');

    this.bump(record, `删除 ${node}`);
    const absolute = path.join(this.dirFor(id), ...currentFile.split('/'));
    if (existsSync(absolute)) rmSync(absolute, { force: true });

    const next = structuredClone(descriptor);
    const nextTarget = this.findTarget(next, node);
    if (!nextTarget) throw errors.validation('节点状态已变化，请刷新后重试。');
    if (nextTarget.layer) nextTarget.layer.file = '';
    else next.fullImage[nextTarget.posture] = null;
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      characterEditorDescriptorSchema.parse({
        ...next,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  /** 模式切换：只改 mode，两份数据都保留（PRD 6.7）。 */
  setMode(id: string, mode: CharacterEditorMode): CharacterEditorState {
    const record = this.getRecord(id);
    const parsed = characterEditorModeSchema.parse(mode);
    const descriptor = this.readDescriptor(record);
    this.bump(record, `切换为${parsed}`);
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      characterEditorDescriptorSchema.parse({
        ...descriptor,
        mode: parsed,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return this.getState(id);
  }

  /** 图片访问白名单：只允许描述符已声明的节点文件，杜绝任意文件读取。 */
  resolveNodeFile(id: string, relative: string): string | null {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    if (!collectFiles(descriptor).includes(relative)) return null;
    this.assertSafe(relative);
    const absolute = path.join(this.dirFor(id), ...relative.split('/'));
    return existsSync(absolute) ? absolute : null;
  }

  // ---------------- 内部 ----------------

  private getRecord(id: string): AssetRecord {
    const record = this.library.get({ sourceType: 'global' }, id);
    if (record.kind !== 'character') throw errors.validation('该素材不是人物素材。');
    return record;
  }

  private dirFor(id: string): string {
    return path.join(this.globalRoot, 'character', id);
  }

  private descriptorPath(id: string): string {
    return path.join(this.dirFor(id), 'character.json');
  }

  private bump(record: AssetRecord, note: string, name: string = record.name): AssetRecord {
    return this.library.update({ sourceType: 'global' }, record.id, { name, note });
  }

  private writeDescriptor(id: string, descriptor: CharacterEditorDescriptor): void {
    mkdirSync(this.dirFor(id), { recursive: true });
    try {
      atomicWriteJson(this.descriptorPath(id), characterEditorDescriptorSchema.parse(descriptor));
    } catch (cause) {
      throw errors.io('保存人物素材描述失败，原有数据未被修改。', cause);
    }
  }

  /** 兼容 V1.0 迁移进来的分层描述符：归一化补齐 visible/scale/mode，不丢原有层数据。 */
  private readDescriptor(record: AssetRecord): CharacterEditorDescriptor {
    const filePath = this.descriptorPath(record.id);
    if (!existsSync(filePath)) {
      const now = new Date().toISOString();
      const fresh = characterEditorDescriptorSchema.parse({
        id: record.id,
        name: record.name,
        mode: MODE_BY_RECORD[record.mode] ?? 'full_image',
        version: record.version,
        scale: 1,
        description: record.description,
        anchor: { x: 0.5, y: 1 },
        fullImage: { standing: null, sitting: null },
        layered: { standing: createEmptyLayeredPosture(), sitting: createEmptyLayeredPosture() },
        createdAt: record.createdAt,
        updatedAt: now,
      });
      this.writeDescriptor(record.id, fresh);
      return fresh;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('人物素材描述文件损坏，无法读取。', cause);
    }
    const direct = characterEditorDescriptorSchema.safeParse(raw);
    if (direct.success) {
      if (direct.data.id === record.id) return direct.data;
      // 复制素材会生成新 assetId 与新名称，描述符内容需一并重新绑定。
      const rebound = characterEditorDescriptorSchema.parse({
        ...direct.data,
        id: record.id,
        name: record.name,
        updatedAt: new Date().toISOString(),
      });
      this.writeDescriptor(record.id, rebound);
      return rebound;
    }
    // V1.0 分层描述符 → V1.2 双模式描述符。
    const legacy = characterDescriptorSchema.safeParse(raw);
    if (!legacy.success) throw errors.io('人物素材描述文件校验失败，请检查 character.json。');
    const posture = (value: (typeof legacy.data.postures)[Posture]): CharacterEditorPosture => ({
      size: value.size,
      anchor: value.anchor,
      anchorLabel: value.anchorLabel,
      layers: value.layers.map((layer) => ({
        role: layer.role,
        ...(layer.variant ? { variant: layer.variant } : {}),
        file: layer.file,
        box: layer.box,
        zIndex: layer.zIndex,
        visible: true,
        scale: 1,
      })),
    });
    const migrated = characterEditorDescriptorSchema.parse({
      id: record.id,
      name: record.name,
      mode: 'layered',
      version: record.version,
      scale: 1,
      description: record.description,
      anchor: { x: 0.5, y: 1 },
      fullImage: { standing: null, sitting: null },
      layered: {
        standing: posture(legacy.data.postures.standing),
        sitting: posture(legacy.data.postures.sitting),
      },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    this.writeDescriptor(record.id, migrated);
    return migrated;
  }

  private findTarget(
    descriptor: CharacterEditorDescriptor,
    node: CharacterNode,
  ): NodeTarget | null {
    const [posture, rest] = node.split('/') as [Posture, string | undefined];
    if (!POSTURE_VALUES.includes(posture)) return null;
    if (descriptor.mode === 'full_image') {
      return rest ? null : { posture };
    }
    if (!rest) return null;
    const [role, variant] = rest.split(':');
    const layer = descriptor.layered[posture].layers.find(
      (item) => item.role === role && (item.variant ?? undefined) === variant,
    );
    return layer ? { posture, layer } : null;
  }

  private fileForNode(node: CharacterNode, extension: ImageExtension): string {
    const [posture, rest] = node.split('/') as [Posture, string | undefined];
    if (!rest) return `${posture}.${extension}`;
    const [role, variant] = rest.split(':');
    return `${posture}/${role}${variant ? `_${variant}` : ''}.${extension}`;
  }

  private computeNodes(descriptor: CharacterEditorDescriptor): CharacterNodeStatus[] {
    const dir = this.dirFor(descriptor.id);
    const nodes: CharacterNodeStatus[] = [];
    const push = (node: string, label: string, file: string): void => {
      this.assertSafe(file === '' ? 'placeholder.svg' : file);
      nodes.push({
        node,
        label,
        configured: file !== '',
        exists: file !== '' && existsSync(path.join(dir, ...file.split('/'))),
      });
    };
    if (descriptor.mode === 'full_image') {
      for (const posture of POSTURE_VALUES) {
        push(posture, `${POSTURE_LABELS[posture]}图片`, descriptor.fullImage[posture]?.file ?? '');
      }
      return nodes;
    }
    for (const posture of POSTURE_VALUES) {
      for (const layer of descriptor.layered[posture].layers) {
        const variantLabel = layer.variant
          ? (EYE_LABELS[layer.variant as keyof typeof EYE_LABELS] ??
            MOUTH_LABELS[layer.variant as keyof typeof MOUTH_LABELS] ??
            layer.variant)
          : '';
        const node = `${posture}/${layer.role}${layer.variant ? `:${layer.variant}` : ''}`;
        const label = `${POSTURE_LABELS[posture]} · ${CHARACTER_LAYER_ROLE_LABELS[layer.role]}${
          variantLabel ? ` · ${variantLabel}` : ''
        }`;
        push(node, label, layer.file);
      }
    }
    return nodes;
  }

  private assertSafe(relative: string): void {
    this.library.assertSafeRelativePath(relative);
  }
}

function collectFiles(descriptor: CharacterEditorDescriptor): string[] {
  const files: string[] = [];
  for (const posture of POSTURE_VALUES) {
    const full = descriptor.fullImage[posture];
    if (full?.file) files.push(full.file);
    for (const layer of descriptor.layered[posture].layers) {
      if (layer.file) files.push(layer.file);
    }
  }
  return files;
}

function healthFrom(nodes: CharacterNodeStatus[]): CharacterEditorState['health'] {
  const configured = nodes.filter((node) => node.configured);
  if (configured.length === 0) return 'unconfigured';
  if (configured.some((node) => !node.exists)) return 'file_error';
  if (configured.length < nodes.length) return 'partial';
  return 'complete';
}
