import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  characterEditorDescriptorSchema,
  createEmptyInstancesFile,
  createEmptySceneLayout,
  instancePosePlacementSchema,
  poseIdOf,
  posePlacementOf,
  poseSelectorStateOf,
  projectInstanceSchema,
  projectInstancesFileSchema,
  sceneEditorDescriptorSchema,
  withSyncedPoses,
  type AssetKind,
  type InstancePosePlacement,
  type InstancePoseSelectorState,
  type AssetRecord,
  type AssetSourceType,
  type ProjectInstance,
  type ProjectInstanceUpdateRequest,
  type ProjectResourceAddRequest,
  type ProjectResourceItem,
  type ProjectResourcesResponse,
  type ProjectSceneLayout,
} from '@animation/shared';
import { z } from 'zod';
import { errors } from '../errors';
import { atomicWriteJson } from '../utils/atomicWrite';
import { resolveProjectDir } from '../utils/projectPaths';
import type { AssetGroupService } from './assetGroupService';
import type { AssetLibraryService } from './assetLibraryService';

interface Scope {
  sourceType: AssetSourceType;
  projectId?: string;
}

/** 各类实例在工作台逻辑画布上的确定性初始位置，避免随机落点。 */
const INITIAL_POSITION: Record<AssetKind, { x: number; y: number; width: number; height: number }> = {
  character: { x: 540, y: 1600, width: 360, height: 600 },
  prop: { x: 540, y: 1400, width: 320, height: 180 },
  scene: { x: 0, y: 0, width: 1080, height: 1920 },
};

/**
 * V1.2 阶段六：工作台项目实例层（PRD 9.2 - 9.5 / 11 / 15.3）。
 *
 * 与 V1.0 舞台数据完全分离：实例落 <project>/instances.json，
 * 引用关系复用阶段一的 <project>/references.json，素材文件只读不复制。
 * 这样旧项目的剧本解析、时间轴、TTS、预览与 MP4 导出链路零改动。
 */
export class ProjectInstanceService {
  constructor(
    private readonly library: AssetLibraryService,
    /** V1.2.2：注入后工作台只展示当前项目已关联素材组中的素材。 */
    private readonly groups?: AssetGroupService,
  ) {}

  instancesPath(projectId: string): string {
    return path.join(this.projectDir(projectId), 'instances.json');
  }

  list(projectId: string, kind?: AssetKind): ProjectInstance[] {
    this.assertProject(projectId);
    const instances = this.read(projectId).instances;
    return kind ? instances.filter((item) => item.kind === kind) : instances.slice();
  }

  /** 资源选择器数据：全局 + 项目素材合并，附真实固定版本、实例数、健康状态与预览地址。 */
  resources(projectId: string, kind: AssetKind): ProjectResourcesResponse {
    this.assertProject(projectId);
    const visible = this.groups?.visibleAssetIds(projectId);
    const [globalRecords, projectRecords] = [
      this.library.listGlobal(kind),
      this.library.listProject(projectId, kind),
    ].map((records) => records.filter((record) => !visible || visible.has(record.id))) as [
      AssetRecord[],
      AssetRecord[],
    ];
    const references = this.library.readReferences(projectId);
    const instances = this.list(projectId);
    const health = this.library.status().health;

    const toItem = (record: AssetRecord): ProjectResourceItem => {
      const reference = references.references.find((item) => item.assetId === record.id);
      const fixedVersion = reference?.version ?? null;
      const scope = this.scopeOf(record.sourceType, projectId);
      const params = new URLSearchParams({
        source: record.sourceType,
        version: String(record.version),
      });
      if (record.sourceType === 'project') params.set('projectId', projectId);
      // 未上传图片的草稿不返回预览地址，避免前端发出无意义的 404 请求。
      const hasPreview = this.library.resolvePreviewFile(scope, record.id, record.version) !== null;
      return {
        assetId: record.id,
        name: record.name,
        kind: record.kind,
        sourceType: record.sourceType,
        latestVersion: record.version,
        fixedVersion,
        instanceCount: instances.filter((item) => item.assetId === record.id).length,
        outdated: fixedVersion !== null && fixedVersion < record.version,
        health: health.find((item) => item.assetId === record.id)?.health ?? 'unconfigured',
        previewUrl: hasPreview
          ? `/api/library/assets/${encodeURIComponent(record.id)}/preview?${params.toString()}`
          : '',
        category: record.category,
        groupId: record.groupId ?? '',
      };
    };

    return {
      items: [...globalRecords.map(toItem), ...projectRecords.map(toItem)],
      instances: instances.filter((item) => item.kind === kind),
      unknownReferences: references.unknownCount,
    };
  }

  /** 添加资源：从全局 / 项目素材库选择，或在项目内新建素材；一律固定当前版本。 */
  add(projectId: string, input: ProjectResourceAddRequest): ProjectInstance {
    this.assertProject(projectId);
    const scope = this.scopeOf(input.source, projectId);
    let record: AssetRecord;
    if (input.source === 'new') {
      record = this.library.create(scope, {
        name: input.name ?? '',
        kind: input.kind,
        ...(input.category ? { category: input.category } : {}),
        ...(input.description ? { description: input.description } : {}),
      });
    } else {
      record = this.library.get(scope, input.assetId ?? '');
      if (record.kind !== input.kind) {
        throw errors.validation('素材类型与当前 Tab 不一致，已取消添加。');
      }
      const visible = this.groups?.visibleAssetIds(projectId);
      if (visible && !visible.has(record.id)) {
        throw errors.validation('该素材不属于当前项目已关联的素材组，请先在项目资源中关联素材组。');
      }
    }

    const file = this.read(projectId);
    const now = new Date().toISOString();
    const position = INITIAL_POSITION[record.kind];
    const sameKind = file.instances.filter((item) => item.kind === record.kind);
    const zIndex = sameKind.reduce((max, item) => Math.max(max, item.zIndex), -1) + 1;
    const instance = projectInstanceSchema.parse({
      instanceId: `inst-${randomUUID()}`,
      assetId: record.id,
      assetVersion: record.version,
      sourceType: record.sourceType,
      kind: record.kind,
      name: record.name,
      x: position.x,
      y: position.y,
      width: record.width || position.width,
      height: record.height || position.height,
      rotation: 0,
      posture: 'standing',
      poseId: 'standing',
      zIndex,
      visible: true,
      scale: 1,
      ...(record.kind === 'scene'
        ? { sceneLayout: this.sceneLayoutOf(scope, record.id, record.version) }
        : {}),
      createdAt: now,
      updatedAt: now,
    });

    this.write(projectId, { ...file, instances: [...file.instances, instance], updatedAt: now });
    // 引用关系与实例同一次操作写入：删除保护、跨项目查询都依赖它。
    this.library.addReference(
      projectId,
      record.id,
      record.version,
      record.sourceType,
      instance.instanceId,
    );
    return instance;
  }

  /** 编辑实例自己的坐标 / 尺寸 / 姿态 / 缩放 / 图层 / 显示状态，不改固定版本。 */
  update(projectId: string, instanceId: string, patch: ProjectInstanceUpdateRequest): ProjectInstance {
    this.assertProject(projectId);
    const file = this.read(projectId);
    const current = file.instances.find((item) => item.instanceId === instanceId);
    if (!current) throw errors.assetNotFound('项目实例不存在或已被移除。');
    const now = new Date().toISOString();
    // 旧前端仍可能只传 posture；同步 poseId 避免兼容字段与新字段矛盾。
    // 阶段五：x/y 是人物实例的「逻辑锚点位置」，切换姿态（poseId）时不改动，
    // 显示偏移由运行时按新姿态锚点重新计算，因此人物不会无故跳动。
    const merged = { ...patch };
    if (merged.posture && !merged.poseId) merged.poseId = merged.posture;
    const next = projectInstanceSchema.parse({ ...current, ...merged, updatedAt: now });
    this.write(projectId, {
      ...file,
      instances: file.instances.map((item) => (item.instanceId === instanceId ? next : item)),
      updatedAt: now,
    });
    return next;
  }

  /**
   * 阶段六：工作台人物实例的姿态选择器（PRD 6.5.8 / 专项验收 9）。
   * 选项按实例固定的素材版本计算；返回实例当前引用的稳定 poseId，
   * 供工作台高亮选中项，且不依赖姿态显示名称。
   */
  poseSelector(projectId: string, instanceId: string): InstancePoseSelectorState {
    this.assertProject(projectId);
    const instance = this.read(projectId).instances.find((item) => item.instanceId === instanceId);
    if (!instance) throw errors.assetNotFound('项目实例不存在或已被移除。');
    if (instance.kind !== 'character') {
      throw errors.validation('只有人物实例支持姿态选择器。');
    }
    const descriptor = this.readFixedDescriptor(projectId, instance);
    return {
      ...poseSelectorStateOf(descriptor, instance.assetVersion),
      instanceId: instance.instanceId,
      currentPoseId: poseIdOf(instance),
    };
  }

  /**
   * 阶段五：实例切换姿态时的真实换算（PRD 6.5.5 / 专项验收 7）。
   * 逻辑锚点位置取实例 x/y（不随姿态变化），素材描述符按固定版本读取，
   * 因此全局素材后续更新不会改变已有项目的换算结果；不落盘、不改实例。
   */
  posePlacement(projectId: string, instanceId: string, requestedPoseId: string): InstancePosePlacement {
    this.assertProject(projectId);
    const instance = this.read(projectId).instances.find((item) => item.instanceId === instanceId);
    if (!instance) throw errors.assetNotFound('项目实例不存在或已被移除。');
    if (instance.kind !== 'character') {
      throw errors.validation('只有人物实例支持姿态锚点换算。');
    }
    const descriptor = this.readFixedDescriptor(projectId, instance);
    const currentPoseId = poseIdOf(instance);
    const fromPose = descriptor.poses.find((item) => item.id === currentPoseId);
    const toPose = descriptor.poses.find((item) => item.id === requestedPoseId);
    if (!fromPose) {
      throw errors.validation(`当前实例姿态「${currentPoseId}」不存在于固定版本素材配置中。`);
    }
    if (!toPose) {
      throw errors.validation(`目标姿态「${requestedPoseId}」不存在于固定版本素材配置中。`);
    }
    const logical = { x: instance.x, y: instance.y };
    const displaySize = { width: instance.width, height: instance.height };
    const from = posePlacementOf(fromPose, descriptor.mode, logical, displaySize);
    const to = posePlacementOf(toPose, descriptor.mode, logical, displaySize);
    return instancePosePlacementSchema.parse({
      from,
      to,
      logicalStable: from.logical.x === to.logical.x && from.logical.y === to.logical.y,
      displayDelta: {
        x: to.displayRect.x - from.displayRect.x,
        y: to.displayRect.y - from.displayRect.y,
      },
      instanceId: instance.instanceId,
      assetId: instance.assetId,
      assetVersion: instance.assetVersion,
      logical,
      displaySize,
    });
  }

  /** 删除实例：只动 instances.json 与 references.json，绝不删除素材库原始素材。 */
  remove(projectId: string, instanceId: string): { deleted: boolean } {
    this.assertProject(projectId);
    const file = this.read(projectId);
    const current = file.instances.find((item) => item.instanceId === instanceId);
    if (!current) throw errors.assetNotFound('项目实例不存在或已被移除。');
    this.write(projectId, {
      ...file,
      instances: file.instances.filter((item) => item.instanceId !== instanceId),
      updatedAt: new Date().toISOString(),
    });
    this.library.removeInstance(projectId, current.assetId, instanceId);
    return { deleted: true };
  }

  /**
   * 主动更新版本（PRD 9.3 / 9.5 / 15.3）：把该素材在本项目的所有实例
   * 与 references.json 的固定版本一起推进到当前版本，绝不自动执行。
   */
  updateVersion(projectId: string, instanceId: string): ProjectInstance {
    this.assertProject(projectId);
    const file = this.read(projectId);
    const current = file.instances.find((item) => item.instanceId === instanceId);
    if (!current) throw errors.assetNotFound('项目实例不存在或已被移除。');
    const scope = this.scopeOf(current.sourceType, projectId);
    let record: AssetRecord;
    try {
      record = this.library.get(scope, current.assetId);
    } catch {
      throw errors.validation('原始素材已被删除，无法更新版本。');
    }
    if (current.assetVersion >= record.version) {
      throw errors.validation('当前实例已是最新版本，无需更新。');
    }
    const now = new Date().toISOString();
    const next = projectInstanceSchema.parse({
      ...current,
      assetVersion: record.version,
      ...(record.kind === 'scene'
        ? { sceneLayout: this.sceneLayoutOf(scope, record.id, record.version) }
        : {}),
      updatedAt: now,
    });
    this.write(projectId, {
      ...file,
      instances: file.instances.map((item) =>
        item.assetId === current.assetId ? { ...item, assetVersion: record.version, updatedAt: now } : item,
      ),
      updatedAt: now,
    });
    this.library.setReferenceVersion(projectId, current.assetId, record.version);
    return next;
  }

  /** 实例固定版本的真实预览图绝对路径；版本不存在或图片缺失时返回 null。 */
  resolveInstanceFile(projectId: string, instanceId: string): string | null {
    this.assertProject(projectId);
    const instance = this.read(projectId).instances.find((item) => item.instanceId === instanceId);
    if (!instance) return null;
    return this.library.resolvePreviewFile(
      this.scopeOf(instance.sourceType, projectId),
      instance.assetId,
      instance.assetVersion,
    );
  }

  /** 场景实例独立布局：从该版本的场景描述符真实复制，不伪造数据。 */
  private sceneLayoutOf(scope: Scope, assetId: string, version: number): ProjectSceneLayout {
    const descriptorPath = this.library.resolveFile(scope, assetId, version);
    if (!descriptorPath || !existsSync(descriptorPath)) return createEmptySceneLayout();
    try {
      const descriptor = sceneEditorDescriptorSchema.parse(
        JSON.parse(readFileSync(descriptorPath, 'utf8')) as unknown,
      );
      return {
        backgroundAssetId: assetId,
        backgroundFit: descriptor.background.fit,
        props: descriptor.props.map((prop) => ({
          id: prop.id,
          name: prop.name,
          file: prop.file,
          assetId: prop.assetId,
          assetVersion: prop.assetVersion,
          x: prop.x,
          y: prop.y,
          width: prop.width,
          height: prop.height,
          rotation: prop.rotation,
          zIndex: prop.zIndex,
          visible: prop.visible,
        })),
        anchors: descriptor.anchors.map((anchor) => ({
          id: anchor.id,
          name: anchor.name,
          x: anchor.x,
          y: anchor.y,
        })),
        timeline: [],
      };
    } catch {
      return createEmptySceneLayout();
    }
  }

  /** 按实例固定版本读取真实人物描述符（全局库或项目库），只读、不写盘。 */
  private readFixedDescriptor(
    projectId: string,
    instance: ProjectInstance,
  ): ReturnType<typeof characterEditorDescriptorSchema.parse> {
    const descriptorPath = this.library.resolveFile(
      this.scopeOf(instance.sourceType, projectId),
      instance.assetId,
      instance.assetVersion,
    );
    if (!descriptorPath || !existsSync(descriptorPath)) {
      throw errors.validation('固定版本的素材描述符不存在，无法读取姿态数据。');
    }
    try {
      return withSyncedPoses(
        characterEditorDescriptorSchema.parse(JSON.parse(readFileSync(descriptorPath, 'utf8')) as unknown),
      );
    } catch {
      throw errors.validation('固定版本的人物描述符不兼容，无法读取姿态数据。');
    }
  }

  private scopeOf(source: AssetSourceType | 'new', projectId: string): Scope {
    return source === 'global'
      ? { sourceType: 'global' }
      : { sourceType: 'project', projectId };
  }

  private read(projectId: string): ReturnType<typeof projectInstancesFileSchema.parse> {
    const filePath = this.instancesPath(projectId);
    if (!existsSync(filePath)) return createEmptyInstancesFile();
    try {
      return projectInstancesFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io('项目实例文件校验失败，请检查 instances.json。', cause);
    }
  }

  private write(projectId: string, file: ReturnType<typeof projectInstancesFileSchema.parse>): void {
    try {
      atomicWriteJson(this.instancesPath(projectId), projectInstancesFileSchema.parse(file));
    } catch (cause) {
      throw errors.io('写入项目实例失败，原有数据未被修改。', cause);
    }
  }

  private projectDir(projectId: string): string {
    return resolveProjectDir(this.library.projectsDirectory, projectId);
  }

  private assertProject(projectId: string): void {
    if (!z.string().uuid().safeParse(projectId).success) {
      throw errors.validation('项目 ID 格式不正确。');
    }
    if (!existsSync(path.join(this.projectDir(projectId), 'project.json'))) {
      throw errors.notFound('项目不存在或已被删除。');
    }
  }
}
