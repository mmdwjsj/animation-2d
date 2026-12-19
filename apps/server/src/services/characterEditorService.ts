import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_POSE_CATEGORY_IDS,
  DEFAULT_LOGICAL_ANCHOR,
  DEFAULT_POSE_SIZE,
  IMAGE_EXTENSIONS,
  POSE_ANCHOR_AWAITING_CALIBRATION,
  POSE_CATEGORY_TECHNICAL_LIMIT,
  POSE_LAYER_SCOPE_LABELS,
  POSE_TECHNICAL_LIMIT,
  POSE_USAGE_SOURCE_LABELS,
  POSTURE_LABELS,
  POSTURE_VALUES,
  SHARED_CAPABLE_SLOTS,
  characterDescriptorSchema,
  characterEditorDescriptorSchema,
  characterEditorModeSchema,
  characterPoseConfigSchema,
  createEmptyLayeredPosture,
  defaultPoseLayerGeometry,
  layerSlotFileName,
  layerSlotLabel,
  missingPoseAssets,
  poseAnchorState,
  poseConfigOf,
  poseNaturalSize,
  posePlacementOf,
  poseSelectorStateOf,
  poseSwitchPlacement,
  resolvePoseLayers,
  syncLegacyLayerGeometry,
  withSyncedPoses,
  type AssetRecord,
  type CharacterEditorDescriptor,
  type CharacterEditorLayer,
  type CharacterEditorMode,
  type CharacterEditorState,
  type CharacterEditorUploadRequest,
  type CharacterNode,
  type CharacterNodeStatus,
  type CharacterEditorPosture,
  type CharacterPose,
  type ImageExtension,
  type PoseAnchorUpdateRequest,
  type PoseCategory,
  type PoseCategoryCreateRequest,
  type PoseCopyRequest,
  type PosePlacement,
  type PosePoint,
  type PoseSize,
  type PoseSwitchPlacement,
  type PoseCreateRequest,
  type PoseDefaultRequest,
  type PoseFullImageCopyRequest,
  type PoseFullImageUploadRequest,
  type PoseLayerCopyRequest,
  type PoseLayerGeometryUpdateRequest,
  type PoseLayerScope,
  type PoseLayerUploadRequest,
  sortedPoses,
  type PoseManagerState,
  type PoseMouthVariant,
  type PoseMutationResponse,
  type PoseRemoveResult,
  type PoseReorderRequest,
  type PoseSelectorState,
  type PoseUpdateRequest,
  type PoseUsage,
  type PoseUsagesResponse,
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
  /** 阶段二：姿态引用检查与实例引用替换由外部注入，保持人物编辑器服务无项目遍历职责。 */
  private poseUsageChecker: (assetId: string, poseId: string) => PoseUsage[] = () => [];
  private poseUsageReplacer: (assetId: string, from: string, to: string) => PoseUsage[] = () => [];

  constructor(private readonly library: AssetLibraryService) {
    this.globalRoot = library.globalAssetsDir;
  }

  setPoseUsageService(service: {
    usages: (assetId: string, poseId: string) => PoseUsage[];
    replaceInstanceReferences: (assetId: string, from: string, to: string) => PoseUsage[];
  }): void {
    this.poseUsageChecker = (assetId, poseId) => service.usages(assetId, poseId);
    this.poseUsageReplacer = (assetId, from, to) =>
      service.replaceInstanceReferences(assetId, from, to);
  }

  /** 新建人物：先建空白索引记录，再建描述符文件，不伪造任何图片。 */
  createCharacter(input: {
    name: string;
    description?: string;
    category?: string;
    mode?: CharacterEditorMode;
    /** V1.2.2：新建人物归属指定素材组。 */
    groupId?: string;
  }): CharacterEditorState {
    const mode = input.mode ?? 'full_image';
    const record = this.library.create(
      { sourceType: 'global' },
      {
        name: input.name,
        kind: 'character',
        mode,
        description: input.description,
        category: input.category,
        ...(input.groupId ? { groupId: input.groupId } : {}),
      },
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
    // 阶段二：姿态删除必须走姿态管理接口做引用检查，整包保存不能绕过。
    const current = this.readDescriptor(record);
    for (const pose of current.poses) {
      if (descriptor.poses.some((item) => item.id === pose.id)) continue;
      const usages = this.poseUsageChecker(id, pose.id);
      if (usages.length > 0) {
        throw errors.validation(
          `姿态「${pose.name}」仍有 ${usages.length} 处引用，请通过姿态管理的删除操作处理引用关系。`,
        );
      }
    }

    // 阶段四：兼容 V1.2 整包保存的 layered 几何编辑，再交给 withSyncedPoses 反投影。
    const syncedInput = syncLegacyLayerGeometry(current, descriptor);
    // 先升级版本并快照旧文件，再写新描述符：历史版本内容不会被覆盖。
    // 名称同时写回素材库索引，避免列表页与编辑器显示不一致。
    const updated = this.bump(record, '编辑人物素材', descriptor.name);
    const next = characterEditorDescriptorSchema.parse({
      ...syncedInput,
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

    const image = this.parseUploadedImage(request);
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
      // 阶段四：旧分层节点通道同步到 poses 主数据源与真实尺寸，
      // 否则 writeDescriptor 的兼容视图反投影会把刚上传的引用覆盖掉。
      const pose = next.poses.find((item) => item.id === nextTarget.posture);
      if (pose) pose.assets.layers[slotOfLayer(nextTarget.layer)] = relative;
      next.imageSizes[relative] = { width: image.width, height: image.height };
    } else {
      next.fullImage[nextTarget.posture] = {
        file: relative,
        width: image.width,
        height: image.height,
      };
      // 阶段二/三：上传完整图片是显式动作，姿态素材主数据源与默认尺寸同步为真实图片。
      const pose = next.poses.find((item) => item.id === nextTarget.posture);
      if (pose) {
        pose.assets.fullImage = relative;
        pose.assets.fullImageSize = { width: image.width, height: image.height };
        pose.defaultSize = { width: image.width, height: image.height };
      }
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

    const next = structuredClone(descriptor);
    const nextTarget = this.findTarget(next, node);
    if (!nextTarget) throw errors.validation('节点状态已变化，请刷新后重试。');
    if (nextTarget.layer) {
      nextTarget.layer.file = '';
      // 阶段四：兼容通道删除同样要清掉 poses 主数据源，否则反投影会恢复引用。
      const pose = next.poses.find((item) => item.id === nextTarget.posture);
      if (pose) pose.assets.layers[slotOfLayer(nextTarget.layer)] = '';
    } else {
      next.fullImage[nextTarget.posture] = null;
      // 阶段三：兼容通道删除同样要清掉 poses 主数据源，否则反向投影会把图片恢复回来。
      const pose = next.poses.find((item) => item.id === nextTarget.posture);
      if (pose) {
        pose.assets.fullImage = '';
        delete pose.assets.fullImageSize;
      }
    }
    // 阶段四：共享素材可能被其他姿态引用，只有再无节点引用时才删除物理文件。
    if (!collectFiles(next).includes(currentFile)) {
      const absolute = path.join(this.dirFor(id), ...currentFile.split('/'));
      if (existsSync(absolute)) rmSync(absolute, { force: true });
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

  // ---------------- V1.2.1 阶段二：姿态管理器 ----------------

  /** 姿态管理器状态：真实 poses 配置 + 逐项缺失检查 + 技术上限。 */
  poseManagerState(id: string): PoseManagerState {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const config = poseConfigOf(descriptor);
    return {
      config,
      mode: descriptor.mode,
      missing: missingPoseAssets(config, descriptor.mode, descriptor.sharedLayers),
      poseLimit: POSE_TECHNICAL_LIMIT,
      categoryLimit: POSE_CATEGORY_TECHNICAL_LIMIT,
      protectedPoseIds: [...POSTURE_VALUES],
    };
  }

  // ---------------- V1.2.1 阶段五：姿态锚点与运行时切换 ----------------

  /**
   * 某姿态的运行时换算结果：真实素材尺寸、生效锚点、逻辑位置与显示矩形。
   * 默认值与工作台人物实例初始逻辑位置 / 尺寸一致，调用方可覆盖。
   */
  posePlacement(
    id: string,
    poseId: string,
    logical: PosePoint = { ...DEFAULT_LOGICAL_ANCHOR },
    displaySize: PoseSize = { ...DEFAULT_POSE_SIZE },
  ): PosePlacement {
    const descriptor = this.readDescriptor(this.getRecord(id));
    return posePlacementOf(
      this.mustPose(descriptor.poses, poseId),
      descriptor.mode,
      logical,
      displaySize,
    );
  }

  /**
   * 切换姿态时的换算对比：逻辑锚点位置保持不变，只有显示偏移按新姿态锚点重算。
   * 供前端预览画布与工作台核对「人物逻辑位置保持稳定」，不落盘、不改实例。
   */
  poseSwitch(
    id: string,
    fromPoseId: string,
    toPoseId: string,
    logical: PosePoint = { ...DEFAULT_LOGICAL_ANCHOR },
    displaySize: PoseSize = { ...DEFAULT_POSE_SIZE },
  ): PoseSwitchPlacement {
    const descriptor = this.readDescriptor(this.getRecord(id));
    return poseSwitchPlacement(
      this.mustPose(descriptor.poses, fromPoseId),
      this.mustPose(descriptor.poses, toPoseId),
      descriptor.mode,
      logical,
      displaySize,
    );
  }

  /**
   * 可视化校准 / 恢复待校准：写入姿态定义并创建版本快照。
   * 待校准状态不删除锚点数据，运行时使用按该姿态真实尺寸计算的明确默认锚点。
   */
  setPoseAnchor(id: string, poseId: string, input: PoseAnchorUpdateRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const pose = this.mustPose(descriptor.poses, poseId);
    const resetting = 'reset' in input;
    const anchor = resetting ? null : input.anchor;
    const label = resetting
      ? POSE_ANCHOR_AWAITING_CALIBRATION
      : (input.anchorLabel?.trim() || '自定义锚点');
    if (anchor) {
      // 校准坐标必须落在该姿态素材局部坐标系的合理范围内，防止画布误点产生异常数据。
      const size = poseNaturalSize(pose, descriptor.mode);
      if (
        Math.abs(anchor.x) > size.width * 2 ||
        Math.abs(anchor.y) > size.height * 2
      ) {
        throw errors.validation(
          `锚点坐标超出素材尺寸范围（${size.width}×${size.height}），请在预览画布内点击。`,
        );
      }
    }
    return this.mutatePoseConfig(
      id,
      resetting ? `重置姿态 ${pose.name} 锚点` : `校准姿态 ${pose.name} 锚点`,
      (draft) => {
        const target = this.mustPose(draft.poses, poseId);
        if (anchor) target.anchor = { x: anchor.x, y: anchor.y };
        target.anchorLabel = label;
      },
    );
  }

  /** 某姿态当前生效的锚点状态（已校准 / 待校准），供状态面板显示。 */
  poseAnchorStatus(id: string, poseId: string): ReturnType<typeof poseAnchorState> {
    const descriptor = this.readDescriptor(this.getRecord(id));
    return poseAnchorState(this.mustPose(descriptor.poses, poseId), descriptor.mode);
  }

  /**
   * 阶段六：工作台姿态选择器状态。可指定固定版本，读取版本快照目录里的真实描述符，
   * 保证「项目固定 v0、全局更新到 v3」时工作台看到的仍是 v0 的姿态集合。
   */
  poseSelector(id: string, version?: number): PoseSelectorState {
    const record = this.getRecord(id);
    const targetVersion = version ?? record.version;
    let descriptor: CharacterEditorDescriptor;
    if (targetVersion === record.version) {
      descriptor = this.readDescriptor(record);
    } else {
      const file = this.library.resolveFile({ sourceType: 'global' }, id, targetVersion);
      if (!file || !existsSync(file)) {
        throw errors.validation(`素材 v${targetVersion} 的描述符不存在，无法读取姿态选择器。`);
      }
      try {
        descriptor = withSyncedPoses(
          characterEditorDescriptorSchema.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown),
        );
      } catch {
        throw errors.validation(`素材 v${targetVersion} 的人物描述符不兼容，无法读取姿态选择器。`);
      }
    }
    return poseSelectorStateOf(descriptor, targetVersion);
  }

  /** 删除前引用检查：剧本/时间轴引用必须先由用户处理，不能强制删除。 */
  poseUsages(id: string, poseId: string): PoseUsagesResponse {
    this.assertPoseExists(id, poseId);
    const usages = this.poseUsageChecker(id, poseId);
    return {
      usages,
      blocking: usages.some((usage) => usage.source !== 'instance'),
    };
  }

  /** 新增姿态：类别 + 名称 + 唯一 ID；可显式复制某个姿态的素材引用作为起点。 */
  addPose(id: string, input: PoseCreateRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const poseId = input.id ?? this.newPoseId(descriptor.poses);
    if (descriptor.poses.some((pose) => pose.id === poseId)) {
      throw errors.validation(`姿态 ID「${poseId}」已存在。`);
    }
    if (!descriptor.poseCategories.some((category) => category.id === input.categoryId)) {
      throw errors.validation(`姿态类别「${input.categoryId}」不存在。`);
    }
    if (descriptor.poses.length + 1 > POSE_TECHNICAL_LIMIT) {
      throw errors.validation(`姿态数量达到技术安全上限 ${POSE_TECHNICAL_LIMIT}，无法继续新增。`);
    }
    this.assertUniquePoseName(descriptor.poses, input.name, null);
    const source = input.copyFrom
      ? descriptor.poses.find((pose) => pose.id === input.copyFrom)
      : undefined;
    if (input.copyFrom && !source) {
      throw errors.validation(`复制来源姿态「${input.copyFrom}」不存在。`);
    }
    const pose: CharacterPose = {
      id: poseId,
      name: input.name,
      categoryId: input.categoryId,
      description: input.description ?? '',
      enabled: true,
      sortOrder: descriptor.poses.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1,
      anchor: input.anchor ?? { x: 180, y: 600 },
      anchorLabel: input.anchorLabel ?? (input.anchor ? '自定义锚点' : '待校准'),
      ...(input.defaultSize ? { defaultSize: input.defaultSize } : {}),
      assets: source ? structuredClone(source.assets) : { fullImage: '', layers: {}, layerGeometry: {} },
    };
    return this.mutatePoseConfig(id, `新增姿态 ${pose.name}`, (draft) => {
      draft.poses.push(pose);
    });
  }

  /** 编辑姿态定义：名称、类别、描述、启用、锚点、默认尺寸、排序。 */
  updatePose(id: string, poseId: string, patch: PoseUpdateRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const pose = this.mustPose(descriptor.poses, poseId);
    if (patch.categoryId && !descriptor.poseCategories.some((item) => item.id === patch.categoryId)) {
      throw errors.validation(`姿态类别「${patch.categoryId}」不存在。`);
    }
    if (patch.name) this.assertUniquePoseName(descriptor.poses, patch.name, poseId);
    return this.mutatePoseConfig(id, `编辑姿态 ${pose.name}`, (draft) => {
      const target = this.mustPose(draft.poses, poseId);
      if (patch.name !== undefined) target.name = patch.name;
      if (patch.categoryId !== undefined) target.categoryId = patch.categoryId;
      if (patch.description !== undefined) target.description = patch.description;
      if (patch.enabled !== undefined) target.enabled = patch.enabled;
      if (patch.anchor !== undefined) target.anchor = patch.anchor;
      if (patch.anchorLabel !== undefined) target.anchorLabel = patch.anchorLabel;
      if (patch.defaultSize !== undefined) target.defaultSize = patch.defaultSize;
      if (patch.sortOrder !== undefined) target.sortOrder = patch.sortOrder;
    });
  }

  /** 复制姿态：默认复制素材引用，复制后两者独立编辑，源姿态不受影响。 */
  copyPose(id: string, poseId: string, input: PoseCopyRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const source = this.mustPose(descriptor.poses, poseId);
    if (descriptor.poses.length + 1 > POSE_TECHNICAL_LIMIT) {
      throw errors.validation(`姿态数量达到技术安全上限 ${POSE_TECHNICAL_LIMIT}，无法复制。`);
    }
    const newId = input.id ?? this.newPoseId(descriptor.poses);
    if (descriptor.poses.some((pose) => pose.id === newId)) {
      throw errors.validation(`姿态 ID「${newId}」已存在。`);
    }
    const name = input.name ?? this.copyName(descriptor.poses, source.name);
    this.assertUniquePoseName(descriptor.poses, name, null);
    return this.mutatePoseConfig(id, `复制姿态 ${source.name}`, (draft) => {
      draft.poses.push({
        ...structuredClone(source),
        id: newId,
        name,
        enabled: true,
        sortOrder: draft.poses.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1,
        anchorLabel: source.anchorLabel,
        assets: input.copyAssets
          ? structuredClone(source.assets)
          : { fullImage: '', layers: {}, layerGeometry: {} },
      });
    });
  }

  /** 全量排序：orderedIds 必须与当前姿态集合完全一致，避免静默丢姿态。 */
  reorderPoses(id: string, input: PoseReorderRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const currentIds = descriptor.poses.map((pose) => pose.id);
    const ordered = input.orderedIds;
    if (
      ordered.length !== currentIds.length ||
      new Set(ordered).size !== ordered.length ||
      currentIds.some((poseId) => !ordered.includes(poseId))
    ) {
      throw errors.validation('排序列表必须与当前姿态一一对应，且不能重复。');
    }
    return this.mutatePoseConfig(id, '调整姿态顺序', (draft) => {
      for (const [index, poseId] of ordered.entries()) {
        this.mustPose(draft.poses, poseId).sortOrder = index;
      }
    });
  }

  /**
   * 删除姿态：先检查项目实例 / 时间轴 / 剧本引用。
   * - 剧本或时间轴引用 → 拒绝并要求先替换引用。
   * - 仅实例引用 → 首次给出引用清单；confirmed 后替换到默认（或第一个可用）姿态再删除。
   */
  removePose(id: string, poseId: string, confirmed: boolean): PoseRemoveResult {
    if (POSTURE_VALUES.includes(poseId as Posture)) {
      throw errors.validation(
        `${POSTURE_LABELS[poseId as Posture]}（${poseId}）是兼容旧项目的保留姿态，可停用但不可删除。`,
      );
    }
    const descriptor = this.readDescriptor(this.getRecord(id));
    const pose = this.mustPose(descriptor.poses, poseId);
    const usages = this.poseUsageChecker(id, poseId);
    const blocking = usages.filter((usage) => usage.source !== 'instance');
    if (blocking.length > 0) {
      throw errors.validation(
        `姿态「${pose.name}」仍被 ${blocking.length} 处${POSE_USAGE_SOURCE_LABELS.script}/时间轴引用，`
        + `请先替换引用：${blocking.map((item) => `${item.projectName} ${item.detail}`).join('；')}`,
      );
    }
    const instanceUsages = usages.filter((usage) => usage.source === 'instance');
    const replacement =
      descriptor.defaultPoseId && descriptor.defaultPoseId !== poseId
        ? descriptor.defaultPoseId
        : (descriptor.poses.find((item) => item.id !== poseId && item.enabled)?.id ?? null);
    if (instanceUsages.length > 0) {
      const list = instanceUsages
        .map((item) => `${item.projectName} ${item.detail}`)
        .join('；');
      if (!confirmed) {
        throw errors.validation(
          `姿态「${pose.name}」被 ${instanceUsages.length} 个项目实例引用（${list}）。`
          + `确认删除需再次确认，引用将替换为${replacement ? `「${replacement}」` : '默认姿态'}。`,
        );
      }
      if (!replacement) {
        throw errors.validation('没有其他可用姿态可替换引用，请先新增或启用一个姿态。');
      }
    }
    const replaced = instanceUsages.length > 0 && replacement
      ? this.poseUsageReplacer(id, poseId, replacement)
      : [];
    const response = this.mutatePoseConfig(id, `删除姿态 ${pose.name}`, (draft) => {
      draft.poses = draft.poses.filter((item) => item.id !== poseId);
      if (draft.defaultPoseId === poseId) draft.defaultPoseId = replacement;
    });
    return {
      removedPoseId: poseId,
      replacedInstances: replaced,
      replacementPoseId: instanceUsages.length > 0 ? replacement : null,
      editor: response.editor,
      manager: response.manager,
    };
  }

  /** 新增自定义类别：不能覆盖六大默认类别。 */
  addPoseCategory(id: string, input: PoseCategoryCreateRequest): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    if (BUILTIN_POSE_CATEGORY_IDS.includes(input.id)) {
      throw errors.validation('六大默认姿态类别不可重复添加或覆盖。');
    }
    if (descriptor.poseCategories.some((item) => item.id === input.id)) {
      throw errors.validation(`姿态类别 ID「${input.id}」已存在。`);
    }
    if (descriptor.poseCategories.length + 1 > POSE_CATEGORY_TECHNICAL_LIMIT) {
      throw errors.validation(`姿态类别数量达到技术安全上限 ${POSE_CATEGORY_TECHNICAL_LIMIT}。`);
    }
    const category: PoseCategory = {
      id: input.id,
      name: input.name,
      description: input.description ?? '',
      builtin: false,
      sortOrder: descriptor.poseCategories.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1,
    };
    return this.mutatePoseConfig(id, `新增姿态类别 ${category.name}`, (draft) => {
      draft.poseCategories.push(category);
    });
  }

  /** 删除自定义类别：默认类别与被姿态引用的类别不可删除。 */
  removePoseCategory(id: string, categoryId: string): PoseMutationResponse {
    const descriptor = this.readDescriptor(this.getRecord(id));
    const category = descriptor.poseCategories.find((item) => item.id === categoryId);
    if (!category) throw errors.validation(`姿态类别「${categoryId}」不存在。`);
    if (category.builtin) throw errors.validation('六大默认姿态类别不可删除。');
    const used = descriptor.poses.filter((pose) => pose.categoryId === categoryId);
    if (used.length > 0) {
      throw errors.validation(
        `类别「${category.name}」仍被 ${used.length} 个姿态使用（${used.map((p) => p.name).join('、')}），请先调整这些姿态的类别。`,
      );
    }
    return this.mutatePoseConfig(id, `删除姿态类别 ${category.name}`, (draft) => {
      draft.poseCategories = draft.poseCategories.filter((item) => item.id !== categoryId);
    });
  }

  /** 设置默认姿态；null 表示由解析规则使用第一个可用姿态。 */
  setDefaultPose(id: string, input: PoseDefaultRequest): PoseMutationResponse {
    if (input.poseId !== null) this.assertPoseExists(id, input.poseId);
    return this.mutatePoseConfig(id, '设置默认姿态', (draft) => {
      draft.defaultPoseId = input.poseId;
    });
  }

  // ---------------- V1.2.1 阶段三：完整图片模式的多姿态素材 ----------------

  /**
   * 上传 / 替换任意姿态的完整人物图片（PRD 6.3 / 专项验收 5）。
   * 文件落在 poses/<poseId>/full.<ext>，不覆盖旧版 standing.png / sitting.png。
   */
  uploadPoseFullImage(
    id: string,
    poseId: string,
    request: PoseFullImageUploadRequest,
  ): PoseMutationResponse {
    this.assertFullImageMode(id, poseId);
    const image = this.parseUploadedImage(request);
    if (image.width <= 0 || image.height <= 0) {
      throw errors.validation('图片尺寸解析失败，无法使用。');
    }
    const relative = this.poseFullImageFile(poseId, image.extension);
    this.assertSafe(relative);
    return this.commitPoseAsset(
      id,
      `上传姿态 ${poseId} 完整图片`,
      { relative, buffer: image.buffer },
      (draft) => {
        const pose = this.mustPose(draft.poses, poseId);
        pose.assets.fullImage = relative;
        pose.assets.fullImageSize = { width: image.width, height: image.height };
        pose.defaultSize = { width: image.width, height: image.height };
      },
    );
  }

  /**
   * 上传 / 替换某姿态的嘴型变体完整人物图。
   *
   * 对齐硬约束：变体图必须与该姿态主图完全同宽高，且共用姿态 anchor（不单独存几何）。
   * 逐帧切换只换图片路径、不改绘制矩形，从数据契约上杜绝「嘴型对歪 / 人物漂移」。
   */
  uploadPoseMouthImage(
    id: string,
    poseId: string,
    variant: PoseMouthVariant,
    request: PoseFullImageUploadRequest,
  ): PoseMutationResponse {
    const descriptor = this.assertFullImageMode(id, poseId);
    const pose = this.mustPose(descriptor.poses, poseId);
    const size = pose.assets.fullImageSize;
    if (!pose.assets.fullImage || !size) {
      throw errors.validation(`姿态「${pose.name}」尚未配置完整图片，请先上传主图再补嘴型图。`);
    }
    const image = this.parseUploadedImage(request);
    if (image.width !== size.width || image.height !== size.height) {
      throw errors.validation(
        `嘴型图尺寸必须与姿态主图完全一致（${size.width}×${size.height}），当前为 ${image.width}×${image.height}；`
        + '尺寸不一致会在切换嘴型时让整个人物位移、嘴型对歪，请先统一画布尺寸。',
      );
    }
    const relative = `poses/${poseId}/mouth_${variant}.${image.extension}`;
    this.assertSafe(relative);
    return this.commitPoseAsset(
      id,
      `上传姿态 ${poseId} ${variant} 嘴型图`,
      { relative, buffer: image.buffer },
      (draft) => {
        const target = this.mustPose(draft.poses, poseId);
        target.assets.mouthImages = { ...(target.assets.mouthImages ?? {}), [variant]: relative };
      },
    );
  }

  /** 删除某姿态的一张嘴型变体图；未配置的变体时按现有主图显示。 */
  deletePoseMouthImage(id: string, poseId: string, variant: PoseMouthVariant): PoseMutationResponse {
    const descriptor = this.assertFullImageMode(id, poseId);
    const pose = this.mustPose(descriptor.poses, poseId);
    if (!pose.assets.mouthImages?.[variant]) {
      throw errors.validation(`姿态「${pose.name}」尚未配置该嘴型图。`);
    }
    return this.commitPoseAsset(
      id,
      `删除姿态 ${poseId} ${variant} 嘴型图`,
      null,
      (draft) => {
        const target = this.mustPose(draft.poses, poseId);
        if (target.assets.mouthImages) delete target.assets.mouthImages[variant];
      },
    );
  }

  /** 删除某个姿态的完整图片：只清该姿态，其余姿态与另一模式数据不变。 */
  deletePoseFullImage(id: string, poseId: string): PoseMutationResponse {
    const descriptor = this.assertFullImageMode(id, poseId);
    const pose = this.mustPose(descriptor.poses, poseId);
    if (!pose.assets.fullImage) {
      throw errors.validation(`姿态「${pose.name}」尚未配置完整图片。`);
    }
    return this.commitPoseAsset(id, `删除姿态 ${poseId} 完整图片`, null, (draft) => {
      const target = this.mustPose(draft.poses, poseId);
      target.assets.fullImage = '';
      delete target.assets.fullImageSize;
      // 主图是变体图的尺寸基准，删掉主图后旧变体失去对齐依据，一并清除并回收文件。
      target.assets.mouthImages = {};
    });
  }

  /**
   * 把来源姿态的图片真实复制为目标姿态的初始素材（PRD 6.3）。
   * 必须由用户明确执行；目标已配置图片时需要显式确认覆盖；复制后两者独立编辑。
   */
  copyPoseFullImage(
    id: string,
    poseId: string,
    request: PoseFullImageCopyRequest,
  ): PoseMutationResponse {
    const descriptor = this.assertFullImageMode(id, poseId);
    const target = this.mustPose(descriptor.poses, poseId);
    if (request.fromPoseId === poseId) throw errors.validation('不能从姿态自身复制图片。');
    const source = this.mustPose(descriptor.poses, request.fromPoseId);
    if (!source.assets.fullImage) {
      throw errors.validation(`来源姿态「${source.name}」尚未配置完整图片。`);
    }
    if (target.assets.fullImage && !request.overwrite) {
      throw errors.validation(`姿态「${target.name}」已配置图片，请先删除或明确确认覆盖。`);
    }
    this.assertSafe(source.assets.fullImage);
    const absolute = path.join(this.dirFor(id), ...source.assets.fullImage.split('/'));
    if (!existsSync(absolute)) {
      throw errors.validation('来源姿态的图片文件不存在或已损坏，无法复制。');
    }
    const extension = source.assets.fullImage.split('.').pop()?.toLowerCase() ?? '';
    if (!IMAGE_EXTENSIONS.includes(extension as ImageExtension)) {
      throw errors.validation('来源图片扩展名不合法，无法复制。');
    }
    const image = this.parseUploadedImage({
      filename: `full.${extension}`,
      base64: readFileSync(absolute).toString('base64'),
    });
    const relative = this.poseFullImageFile(poseId, image.extension);
    this.assertSafe(relative);
    return this.commitPoseAsset(
      id,
      `复制 ${request.fromPoseId} 图片到 ${poseId}`,
      { relative, buffer: image.buffer },
      (draft) => {
        const next = this.mustPose(draft.poses, poseId);
        next.assets.fullImage = relative;
        next.assets.fullImageSize = { width: image.width, height: image.height };
        next.defaultSize = { width: image.width, height: image.height };
      },
    );
  }

  // ---------------- V1.2.1 阶段四：分层模式的多姿态素材与共享/覆盖 ----------------

  /**
   * 上传 / 替换分层图片（PRD 6.4 / 专项验收 6）。
   * scope='shared' 落在 shared/ 并对所有未覆盖的姿态生效；
   * scope='pose' 落在 poses/<poseId>/，只作为该姿态的专属覆盖。
   */
  uploadPoseLayer(id: string, poseId: string, request: PoseLayerUploadRequest): PoseMutationResponse {
    this.assertLayeredMode(id, poseId);
    if (request.scope === 'shared' && !SHARED_CAPABLE_SLOTS.has(request.slot)) {
      throw errors.validation(
        `槽位「${layerSlotLabel(request.slot)}」是姿态相关图层，只能上传为姿态专属素材。`,
      );
    }
    const image = this.parseUploadedImage(request);
    if (image.width <= 0 || image.height <= 0) {
      throw errors.validation('图片尺寸解析失败，无法使用。');
    }
    const relative =
      request.scope === 'shared'
        ? this.sharedLayerFile(request.slot, image.extension)
        : this.poseLayerFile(poseId, request.slot, image.extension);
    this.assertSafe(relative);
    return this.commitPoseAsset(
      id,
      `上传${POSE_LAYER_SCOPE_LABELS[request.scope]} ${poseId}/${request.slot}`,
      { relative, buffer: image.buffer },
      (draft) => {
        draft.imageSizes[relative] = { width: image.width, height: image.height };
        if (request.scope === 'shared') draft.sharedLayers[request.slot] = relative;
        else this.mustPose(draft.poses, poseId).assets.layers[request.slot] = relative;
      },
    );
  }

  /** 删除分层图片：scope='pose' 仅清专属覆盖；scope='shared' 删除人物共享素材。 */
  deletePoseLayer(
    id: string,
    poseId: string,
    slot: string,
    scope: PoseLayerScope,
    confirmed: boolean,
  ): PoseMutationResponse {
    const descriptor = this.assertLayeredMode(id, poseId);
    const pose = this.mustPose(descriptor.poses, poseId);
    if (scope === 'shared' && !SHARED_CAPABLE_SLOTS.has(slot)) {
      throw errors.validation(`槽位「${layerSlotLabel(slot)}」不允许使用人物共享素材。`);
    }
    if (scope === 'pose') {
      if (!pose.assets.layers[slot]) {
        if (descriptor.sharedLayers[slot]) {
          throw errors.validation(
            `「${layerSlotLabel(slot)}」当前使用人物共享素材，没有姿态专属覆盖可删除；`
            + '如需移除请到共享素材入口删除。',
          );
        }
        throw errors.validation(`姿态「${pose.name}」的「${layerSlotLabel(slot)}」尚未配置专属素材。`);
      }
      return this.commitPoseAsset(id, `删除姿态 ${poseId} 专属 ${slot}`, null, (draft) => {
        this.mustPose(draft.poses, poseId).assets.layers[slot] = '';
      });
    }
    if (!descriptor.sharedLayers[slot]) {
      throw errors.validation(`槽位「${layerSlotLabel(slot)}」尚未配置人物共享素材。`);
    }
    const affected = descriptor.poses.filter(
      (item) => SHARED_CAPABLE_SLOTS.has(slot) && !item.assets.layers[slot],
    );
    if (affected.length > 1 && !confirmed) {
      throw errors.validation(
        `共享素材「${layerSlotLabel(slot)}」正被 ${affected.length} 个姿态使用`
        + `（${affected.map((item) => item.name).join('、')}），确认删除需再次确认。`,
      );
    }
    return this.commitPoseAsset(id, `删除人物共享 ${slot}`, null, (draft) => {
      delete draft.sharedLayers[slot];
    });
  }

  /** 从其他姿态真实复制某个槽位的分层图片，作为当前姿态的专属素材。 */
  copyPoseLayer(id: string, poseId: string, request: PoseLayerCopyRequest): PoseMutationResponse {
    const descriptor = this.assertLayeredMode(id, poseId);
    const target = this.mustPose(descriptor.poses, poseId);
    if (request.fromPoseId === poseId) throw errors.validation('不能从姿态自身复制分层素材。');
    const source = this.mustPose(descriptor.poses, request.fromPoseId);
    const fromSlot = request.fromSlot ?? request.slot;
    const resolved = resolvePoseLayers(descriptor, request.fromPoseId).find(
      (item) => item.slot === fromSlot,
    );
    if (!resolved?.file) {
      throw errors.validation(
        `来源姿态「${source.name}」的「${layerSlotLabel(fromSlot)}」尚未配置素材。`,
      );
    }
    if (target.assets.layers[request.slot] && !request.overwrite) {
      throw errors.validation(
        `姿态「${target.name}」的「${layerSlotLabel(request.slot)}」已有专属素材，请先删除或明确确认覆盖。`,
      );
    }
    this.assertSafe(resolved.file);
    const absolute = path.join(this.dirFor(id), ...resolved.file.split('/'));
    if (!existsSync(absolute)) {
      throw errors.validation('来源分层文件不存在或已损坏，无法复制。');
    }
    const extension = resolved.file.split('.').pop()?.toLowerCase() ?? '';
    if (!IMAGE_EXTENSIONS.includes(extension as ImageExtension)) {
      throw errors.validation('来源分层图片扩展名不合法，无法复制。');
    }
    const image = this.parseUploadedImage({
      filename: `${layerSlotFileName(request.slot)}.${extension}`,
      base64: readFileSync(absolute).toString('base64'),
    });
    const relative = this.poseLayerFile(poseId, request.slot, image.extension);
    this.assertSafe(relative);
    return this.commitPoseAsset(
      id,
      `复制 ${request.fromPoseId}/${fromSlot} 到 ${poseId}/${request.slot}`,
      { relative, buffer: image.buffer },
      (draft) => {
        draft.imageSizes[relative] = { width: image.width, height: image.height };
        this.mustPose(draft.poses, poseId).assets.layers[request.slot] = relative;
      },
    );
  }

  /** 修改某姿态某槽位的显示几何：位置、尺寸、图层顺序、显示状态与缩放。 */
  updatePoseLayerGeometry(
    id: string,
    poseId: string,
    slot: string,
    patch: PoseLayerGeometryUpdateRequest,
  ): PoseMutationResponse {
    this.assertLayeredMode(id, poseId);
    return this.commitPoseAsset(id, `调整分层几何 ${poseId}/${slot}`, null, (draft) => {
      const pose = this.mustPose(draft.poses, poseId);
      const current = pose.assets.layerGeometry[slot] ?? defaultPoseLayerGeometry(slot);
      pose.assets.layerGeometry[slot] = { ...current, ...patch };
    });
  }

  /** 分层素材模式 + 姿态存在性校验；完整图片由阶段三通道处理。 */
  private assertLayeredMode(id: string, poseId: string): CharacterEditorDescriptor {
    const descriptor = this.readDescriptor(this.getRecord(id));
    if (descriptor.mode !== 'layered') {
      throw errors.validation('分层素材仅适用于分层素材模式；完整图片模式请使用完整人物图片。');
    }
    this.mustPose(descriptor.poses, poseId);
    return descriptor;
  }

  private poseLayerFile(poseId: string, slot: string, extension: ImageExtension): string {
    return `poses/${poseId}/${layerSlotFileName(slot)}.${extension}`;
  }

  private sharedLayerFile(slot: string, extension: ImageExtension): string {
    return `shared/${layerSlotFileName(slot)}.${extension}`;
  }

  /** 完整图片模式 + 姿态存在性校验；分层素材由阶段四通道处理。 */
  private assertFullImageMode(id: string, poseId: string): CharacterEditorDescriptor {
    const descriptor = this.readDescriptor(this.getRecord(id));
    if (descriptor.mode !== 'full_image') {
      throw errors.validation('完整人物图片素材仅适用于完整图片模式；分层模式请使用分层素材节点。');
    }
    this.mustPose(descriptor.poses, poseId);
    return descriptor;
  }

  private poseFullImageFile(poseId: string, extension: ImageExtension): string {
    return `poses/${poseId}/full.${extension}`;
  }

  private parseUploadedImage(
    request: { filename: string; base64: string },
  ): ReturnType<typeof validateImage> {
    let buffer: Buffer;
    try {
      buffer = Buffer.from(request.base64, 'base64');
    } catch {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(request.base64) || buffer.length === 0) {
      throw errors.validation('图片数据不是合法的 base64 内容。');
    }
    try {
      return validateImage(buffer, request.filename);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : '图片校验失败。');
    }
  }

  /**
   * 姿态素材写入统一入口：校验姿态配置一致性 → 版本快照 → 写新文件 →
   * 只删除不再被任何节点引用的旧文件 → 落盘描述符 → 返回编辑器与姿态管理状态。
   */
  private commitPoseAsset(
    id: string,
    note: string,
    write: { relative: string; buffer: Buffer } | null,
    mutator: (draft: CharacterEditorDescriptor) => void,
  ): PoseMutationResponse {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const draft = structuredClone(descriptor);
    mutator(draft);
    const config = characterPoseConfigSchema.parse({
      categories: draft.poseCategories,
      poses: draft.poses,
      defaultPoseId: draft.defaultPoseId,
    });
    draft.poses = config.poses;
    draft.poseCategories = config.categories;
    draft.defaultPoseId = config.defaultPoseId;
    // 先做一次兼容视图投影，文件差集与落盘都以同一份规范化描述符为准，
    // 否则 fullImage.standing 里残留的旧路径会让失效旧文件逃过清理。
    const normalized = withSyncedPoses(draft);

    // 旧版本快照必须在改动文件之前，历史版本目录保留完整的人物图片。
    this.bump(record, note);
    const dir = this.dirFor(id);
    const after = collectFiles(normalized);
    for (const file of collectFiles(descriptor)) {
      if (after.includes(file)) continue;
      this.assertSafe(file);
      const obsolete = path.join(dir, ...file.split('/'));
      if (existsSync(obsolete)) rmSync(obsolete, { force: true });
    }
    if (write) {
      this.assertSafe(write.relative);
      const absolute = path.join(dir, ...write.relative.split('/'));
      mkdirSync(path.dirname(absolute), { recursive: true });
      atomicWriteBuffer(absolute, write.buffer);
    }
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      characterEditorDescriptorSchema.parse({
        ...normalized,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return { editor: this.getState(id), manager: this.poseManagerState(id) };
  }

  /** 统一的姿态配置写入：校验一致性 → 版本快照 → 落盘 → 返回两个状态。 */
  private mutatePoseConfig(
    id: string,
    note: string,
    mutator: (draft: CharacterEditorDescriptor) => void,
  ): PoseMutationResponse {
    const record = this.getRecord(id);
    const descriptor = this.readDescriptor(record);
    const draft = structuredClone(descriptor);
    mutator(draft);
    const config = characterPoseConfigSchema.parse({
      categories: draft.poseCategories,
      poses: draft.poses,
      defaultPoseId: draft.defaultPoseId,
    });
    draft.poses = config.poses;
    draft.poseCategories = config.categories;
    draft.defaultPoseId = config.defaultPoseId;
    this.bump(record, note);
    const updated = this.library.get({ sourceType: 'global' }, id);
    this.writeDescriptor(
      id,
      characterEditorDescriptorSchema.parse({
        ...draft,
        version: updated.version,
        updatedAt: new Date().toISOString(),
      }),
    );
    return { editor: this.getState(id), manager: this.poseManagerState(id) };
  }

  private newPoseId(poses: CharacterPose[]): string {
    let id = `pose_${randomUUID().slice(0, 8)}`;
    while (poses.some((pose) => pose.id === id)) id = `pose_${randomUUID().slice(0, 8)}`;
    return id;
  }

  private copyName(poses: CharacterPose[], name: string): string {
    const base = `${name} 副本`;
    let candidate = base;
    let index = 2;
    while (poses.some((pose) => pose.name === candidate)) candidate = `${base} ${index++}`;
    return candidate.slice(0, 80);
  }

  private mustPose(poses: CharacterPose[], poseId: string): CharacterPose {
    const pose = poses.find((item) => item.id === poseId);
    if (!pose) throw errors.validation(`姿态「${poseId}」不存在。`);
    return pose;
  }

  private assertPoseExists(id: string, poseId: string): void {
    this.mustPose(this.readDescriptor(this.getRecord(id)).poses, poseId);
  }

  /** 剧本按名称精确匹配，重名会让匹配产生歧义，因此在写入前拒绝。 */
  private assertUniquePoseName(poses: CharacterPose[], name: string, exceptId: string | null): void {
    if (poses.some((pose) => pose.name === name && pose.id !== exceptId)) {
      throw errors.validation(`姿态名称「${name}」已存在，剧本按名称匹配时会产生歧义。`);
    }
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
      // V1.2.1：落盘的 poses 始终是兼容视图的真实投影，避免两份数据不一致。
      const normalized = withSyncedPoses(descriptor);
      // 阶段四：尺寸表只保留仍被描述符引用的图片路径，删除素材后不残留垃圾条目。
      const referenced = new Set(collectFiles(normalized));
      normalized.imageSizes = Object.fromEntries(
        Object.entries(normalized.imageSizes).filter(([file]) => referenced.has(file)),
      );
      atomicWriteJson(this.descriptorPath(id), characterEditorDescriptorSchema.parse(normalized));
    } catch (cause) {
      throw errors.io('保存人物素材描述失败，原有数据未被修改。', cause);
    }
  }

  /** 兼容 V1.0 迁移进来的分层描述符：归一化补齐 visible/scale/mode，不丢原有层数据。 */
  private readDescriptor(record: AssetRecord): CharacterEditorDescriptor {
    /** V1.2.1 迁移：旧描述符派生 poses 并只写回一次，之后读取为纯内存同步。 */
    const finish = (value: CharacterEditorDescriptor): CharacterEditorDescriptor => {
      const synced = withSyncedPoses(value);
      if (value.poses.length === 0) this.writeDescriptor(record.id, synced);
      return synced;
    };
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
      return finish(fresh);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io('人物素材描述文件损坏，无法读取。', cause);
    }
    const direct = characterEditorDescriptorSchema.safeParse(raw);
    if (direct.success) {
      if (direct.data.id === record.id) return finish(direct.data);
      // 复制素材会生成新 assetId 与新名称，描述符内容需一并重新绑定。
      const rebound = characterEditorDescriptorSchema.parse({
        ...direct.data,
        id: record.id,
        name: record.name,
        updatedAt: new Date().toISOString(),
      });
      return finish(rebound);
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
    return finish(migrated);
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
    const push = (
      node: string,
      label: string,
      file: string,
      extra: Partial<CharacterNodeStatus> = {},
    ): void => {
      this.assertSafe(file === '' ? 'placeholder.svg' : file);
      nodes.push({
        node,
        label,
        configured: file !== '',
        exists: file !== '' && existsSync(path.join(dir, ...file.split('/'))),
        ...extra,
      });
    };
    if (descriptor.mode === 'full_image') {
      // 阶段三：节点按姿态动态生成，停用姿态也逐项显示缺失状态，不写死两种姿态。
      const config = {
        categories: descriptor.poseCategories,
        poses: descriptor.poses,
        defaultPoseId: descriptor.defaultPoseId,
      };
      for (const pose of sortedPoses(config)) {
        // 只有真正配置了图片才展示尺寸；defaultSize 是姿态定义，不代表已有图片。
        const size = pose.assets.fullImage
          ? (pose.assets.fullImageSize ?? pose.defaultSize)
          : undefined;
        push(pose.id, `${pose.name} · 完整人物图片`, pose.assets.fullImage, {
          poseId: pose.id,
          enabled: pose.enabled,
          ...(size && size.width > 0 && size.height > 0
            ? { width: Math.round(size.width), height: Math.round(size.height) }
            : {}),
        });
      }
      return nodes;
    }
    // 阶段四：分层节点同样按姿态动态生成，槽位解析结果决定素材来源与缺失状态。
    const config = {
      categories: descriptor.poseCategories,
      poses: descriptor.poses,
      defaultPoseId: descriptor.defaultPoseId,
    };
    for (const pose of sortedPoses(config)) {
      for (const item of resolvePoseLayers(descriptor, pose.id)) {
        const sourceLabel =
          item.source === 'shared' ? '（共享）' : item.source === 'pose' ? '（专属）' : '';
        push(`${pose.id}/${item.slot}`, `${pose.name} · ${item.label}${sourceLabel}`, item.file, {
          poseId: pose.id,
          enabled: pose.enabled,
          slot: item.slot,
          scope: item.source,
          ...(item.width && item.height
            ? { width: Math.round(item.width), height: Math.round(item.height) }
            : {}),
        });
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
  // 阶段四：人物共享分层素材也必须进入文件访问白名单。
  for (const file of Object.values(descriptor.sharedLayers)) {
    if (file) files.push(file);
  }
  for (const pose of descriptor.poses) {
    if (pose.assets.fullImage) files.push(pose.assets.fullImage);
    for (const file of Object.values(pose.assets.mouthImages ?? {})) {
      if (file) files.push(file);
    }
    for (const file of Object.values(pose.assets.layers)) {
      if (file) files.push(file);
    }
  }
  return [...new Set(files)];
}

function slotOfLayer(layer: CharacterEditorLayer): string {
  return layer.variant ? `${layer.role}:${layer.variant}` : layer.role;
}

function healthFrom(nodes: CharacterNodeStatus[]): CharacterEditorState['health'] {
  // 停用姿态不参与「当前模式关键素材」判定，但仍逐项显示在状态面板中。
  const required = nodes.filter((node) => node.enabled !== false);
  const configured = required.filter((node) => node.configured);
  if (configured.length === 0) return 'unconfigured';
  if (configured.some((node) => !node.exists)) return 'file_error';
  if (configured.length < required.length) return 'partial';
  return 'complete';
}
