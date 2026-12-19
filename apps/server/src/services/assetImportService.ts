import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  assetImportConfirmRequestSchema,
  assetImportAnalyzeRequestSchema,
  characterDescriptorSchema,
  characterEditorDescriptorSchema,
  characterNodeSchema,
  createDefaultPoseCategories,
  createEmptyLayeredPosture,
  layerSlotFileName,
  importPoseDefinitionSchema,
  importPoseRoleSchema,
  importSessionSchema,
  poseLayerSlotSchema,
  poseMouthVariantSchema,
  type AssetImportAnalyzeRequest,
  type AssetImportConfirmRequest,
  type AssetKind,
  type AssetRecord,
  type AssetSourceType,
  type ImportCandidate,
  type ImportDecision,
  type ImportFile,
  type ImportManualMapping,
  type ImportMappingRole,
  type ImportPoseDefinition,
  type ImportResult,
  type ImportResultItem,
  type ImportSession,
  type ImportUnrecognizedFile,
  type PoseMouthVariant,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import { validateImage } from '../utils/imageValidation';
import { assertSafePath, readZipArchive, ZIP_LIMITS, type ZipEntry } from '../utils/zipReader';
import type { AssetLibraryService } from './assetLibraryService';
import type { CharacterEditorService } from './characterEditorService';
import type { PropEditorService } from './propEditorService';
import type { SceneEditorService } from './sceneEditorService';

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'svg'] as const;
type ImageExtension = (typeof IMAGE_EXTENSIONS)[number];

interface ImageInfo {
  valid: boolean;
  extension: ImageExtension | '';
  width: number;
  height: number;
  reason: string;
}

interface PreparedFile {
  path: string;
  role: ImportMappingRole;
  buffer: Buffer;
  info: ImageInfo;
}

interface RecognitionResult {
  candidates: ImportCandidate[];
  unrecognized: ImportUnrecognizedFile[];
  missingFiles: string[];
  warnings: string[];
}

interface Scope {
  sourceType: AssetSourceType;
  projectId?: string;
}

/**
 * V1.2 阶段五：ZIP 素材包导入服务（PRD 10.2 - 10.7 / 15.4）。
 *
 * - analyze：安全解压 → 隔离会话目录真实落盘 → 识别标准目录 / 文件名 → 映射预览，
 *   全程不写素材库，不覆盖任何已有素材。
 * - confirm：按用户决策（跳过 / 重命名 / 创建副本 / 手动映射 / 导入目标）逐条导入，
 *   复用既有人物 / 场景 / 道具编辑服务，保证描述符、版本快照与图片校验都是真实逻辑。
 * - 事务保护：每条独立创建与回滚，失败保留会话目录并支持只重试失败项。
 */
export class AssetImportService {
  private readonly importsDir: string;

  constructor(
    dataDir: string,
    private readonly library: AssetLibraryService,
    private readonly characterEditor: CharacterEditorService,
    private readonly sceneEditor: SceneEditorService,
    private readonly propEditor: PropEditorService,
  ) {
    this.importsDir = path.join(dataDir, 'imports');
  }

  /** 分析 ZIP：返回可持久化的映射预览会话。 */
  analyze(input: unknown): ImportSession {
    const request: AssetImportAnalyzeRequest = assetImportAnalyzeRequestSchema.parse(input);
    const buffer = decodeBase64(request.base64);
    let archive: ReturnType<typeof readZipArchive>;
    try {
      archive = readZipArchive(buffer);
    } catch (cause) {
      throw errors.validation(cause instanceof Error ? cause.message : 'ZIP 解析失败。');
    }
    const kind = request.kind ?? detectKind(archive.entries, request.filename);
    const sessionId = `import-${randomUUID().slice(0, 12)}`;
    const sessionDir = this.sessionDir(sessionId);
    const filesDir = path.join(sessionDir, 'files');
    mkdirSync(filesDir, { recursive: true });
    // 会话目录内按已校验的相对路径真实落盘，确认阶段只从这里读取。
    for (const entry of archive.entries) {
      const absolute = this.fileAbsolute(filesDir, entry.path);
      mkdirSync(path.dirname(absolute), { recursive: true });
      atomicWriteBuffer(absolute, entry.buffer);
    }

    const infos = new Map<string, ImageInfo>();
    for (const entry of archive.entries) infos.set(entry.path, imageInfo(entry));
    const recognition = recognize(archive.entries, infos, kind, request.filename);
    const files: ImportFile[] = archive.entries.map((entry) => ({
      path: entry.path,
      size: entry.buffer.length,
      image: infos.get(entry.path)?.valid ?? false,
    }));
    const existing = this.library.listGlobal();
    const candidates = recognition.candidates.map((candidate) => {
      const duplicate = existing.find(
        (item) => item.kind === candidate.kind && item.name === candidate.name,
      );
      const withDuplicate: ImportCandidate = {
        ...candidate,
        duplicate: duplicate ? { assetId: duplicate.id, name: duplicate.name } : null,
        defaultAction: duplicate ? 'rename' : 'import',
      };
      return withDuplicate;
    });

    const session: ImportSession = importSessionSchema.parse({
      sessionId,
      filename: request.filename,
      kind,
      autoDetectedKind: request.kind === undefined,
      target: 'global',
      files,
      totalFiles: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      imageFiles: files.filter((file) => file.image).length,
      candidates,
      unrecognized: recognition.unrecognized,
      missingFiles: recognition.missingFiles,
      warnings: [
        ...recognition.warnings,
        ...archive.directories.map((dir) => `目录条目：${dir}`),
      ].slice(0, 100),
      createdAt: new Date().toISOString(),
    });
    atomicWriteJson(this.sessionFile(sessionId), session);
    return session;
  }

  /** 重新读取会话（刷新预览 / 失败重试前查看）。 */
  getSession(sessionId: string): ImportSession {
    return this.readSession(sessionId);
  }

  /** 放弃会话并清理解压文件。 */
  discard(sessionId: string): { discarded: boolean } {
    const file = this.sessionFile(sessionId);
    if (!existsSync(file)) throw errors.assetNotFound('导入会话不存在或已结束。');
    rmSync(path.dirname(file), { recursive: true, force: true });
    return { discarded: true };
  }

  /** 确认导入：逐条真实落盘，失败可重试。 */
  confirm(input: unknown): ImportResult {
    const request: AssetImportConfirmRequest = assetImportConfirmRequestSchema.parse(input);
    const session = this.readSession(request.sessionId);
    // V1.2.2：本次导入的所有素材归属用户选定的目标组，同步事务结束后立即清空。
    this.library.setExplicitGroupId(request.groupId);
    try {
      return this.confirmWithSession(request, session);
    } finally {
      this.library.setExplicitGroupId(undefined);
    }
  }

  private confirmWithSession(request: AssetImportConfirmRequest, session: ImportSession): ImportResult {
    const scope: Scope = {
      sourceType: request.target,
      ...(request.target === 'project' ? { projectId: request.projectId } : {}),
    };
    if (scope.sourceType === 'project' && !this.library.listProjectIds().includes(scope.projectId ?? '')) {
      throw errors.validation('导入目标项目不存在，请重新选择。');
    }
    const filesDir = path.join(this.sessionDir(request.sessionId), 'files');
    const decisions = new Map((request.decisions ?? []).map((item) => [item.key, item]));
    const onlyKeys = request.onlyKeys ? new Set(request.onlyKeys) : null;

    // 先应用手动映射与用户决策，得到本次真正要处理的候选集合。
    let candidates = applyMappings(session, request.mappings ?? [], session.kind);
    candidates = candidates.map((candidate) => applyDecision(candidate, decisions.get(candidate.key)));
    const targets = candidates.filter((candidate) => !onlyKeys || onlyKeys.has(candidate.key));

    const existing = scope.sourceType === 'global'
      ? this.library.listGlobal()
      : this.library.listProject(scope.projectId!);
    const usedNames = new Set(existing.map((item) => item.name));
    const imported: ImportResultItem[] = [];
    const skipped: ImportResultItem[] = [];
    const failed: ImportResultItem[] = [];
    const warnings: string[] = [];

    for (const candidate of targets) {
      const item = (reason?: string, assetId?: string, actualName?: string): ImportResultItem => ({
        key: candidate.key,
        name: actualName ?? candidate.name,
        files: candidate.files.length,
        ...(assetId ? { assetId } : {}),
        ...(reason ? { reason } : {}),
      });
      if (candidate.defaultAction === 'skip' || candidateAction(candidate, decisions.get(candidate.key)) === 'skip') {
        skipped.push(item('用户选择跳过'));
        continue;
      }
      const name = resolveName(candidate, decisions.get(candidate.key), usedNames, warnings);
      let createdId = '';
      try {
        const prepared = prepareFiles(filesDir, candidate);
        createdId = this.importOne(scope, candidate, name, prepared, (id) => {
          createdId = id;
        });
        usedNames.add(name);
        imported.push(item(undefined, createdId, name));
      } catch (cause) {
        if (createdId) {
          try {
            this.library.delete(scope, createdId);
          } catch (rollbackError) {
            warnings.push(`导入失败后的回滚未完成：${messageOf(rollbackError)}`);
          }
        }
        failed.push(item(messageOf(cause)));
      }
    }

    // 保留未处理与失败的候选，供 onlyKeys 重试；全部完成则清理会话。
    const handled = new Set(targets.map((candidate) => candidate.key));
    const remaining = candidates.filter((candidate) => !handled.has(candidate.key) || failed.some((item) => item.key === candidate.key));
    const sessionRetained = remaining.length > 0;
    if (sessionRetained) {
      atomicWriteJson(
        this.sessionFile(request.sessionId),
        importSessionSchema.parse({
          ...session,
          target: request.target,
          candidates: remaining,
          unrecognized: session.unrecognized.filter(
            (file) => !(request.mappings ?? []).some((mapping) => mapping.path === file.path),
          ),
          warnings: [...session.warnings, ...warnings].slice(0, 100),
        }),
      );
    } else {
      rmSync(this.sessionDir(request.sessionId), { recursive: true, force: true });
    }
    return {
      imported,
      skipped,
      failed,
      sessionRetained,
      warnings,
    };
  }

  // ---------------- 内部 ----------------

  private importOne(
    scope: Scope,
    candidate: ImportCandidate,
    name: string,
    files: PreparedFile[],
    onCreate: (id: string) => void,
  ): string {
    if (scope.sourceType === 'project') return this.importToProject(scope, candidate, name, files, onCreate);
    switch (candidate.kind) {
      case 'character': {
        const roles = files.map((file) => normalizeRole(file.role, file.path, 'character'));
        const dynamic = roles.some(isPoseRole);
        // 动态角色按 slot 判断分层模式；旧 standing/body 角色仍走阶段四兼容视图同步。
        const layered = dynamic
          ? roles.some((role) => parsePoseRole(role)?.slot != null)
          : roles.some((role) => role.includes('/'));
        const state = this.characterEditor.createCharacter({
          name,
          category: candidate.category,
          mode: layered ? 'layered' : 'full_image',
        });
        const id = state.descriptor.id;
        onCreate(id);
        this.applyPoseDefinitions(id, candidate);
        // 主图必须先于嘴型变体落盘：变体上传要以主图尺寸为对齐基准。
        const ordered = files
          .map((file, index) => ({ file, role: roles[index] }))
          .map((entry, index) => ({ ...entry, index }))
          .sort((a, b) =>
            (parsePoseRole(a.role)?.mouthVariant ? 1 : 0) - (parsePoseRole(b.role)?.mouthVariant ? 1 : 0)
            || a.index - b.index,
          );
        for (const { file, role } of ordered) {
          const parsed = parsePoseRole(role);
          if (parsed) {
            this.uploadPoseFile(id, candidate, parsed, file);
            continue;
          }
          const node = roleToNode(role, file.path, candidate.kind);
          this.characterEditor.uploadNode(id, { node, filename: uploadFilename(file), base64: file.buffer.toString('base64') });
        }
        if (candidate.defaultPoseId) {
          this.characterEditor.setDefaultPose(id, { poseId: candidate.defaultPoseId });
        }
        return id;
      }
      case 'scene': {
        const state = this.sceneEditor.createScene({ name, category: candidate.category });
        const id = state.descriptor.id;
        onCreate(id);
        for (const file of files) {
          const role = normalizeRole(file.role, file.path, candidate.kind);
          if (role !== 'background') {
            throw errors.validation(`场景 ZIP 内的「${file.path}」无法映射为背景，请选择背景角色或跳过。`);
          }
          this.sceneEditor.uploadFile(id, { target: 'background', filename: uploadFilename(file), base64: file.buffer.toString('base64') });
        }
        return id;
      }
      case 'prop': {
        const state = this.propEditor.createProp({ name, category: candidate.category });
        const id = state.descriptor.id;
        onCreate(id);
        for (const file of files) {
          const role = normalizeRole(file.role, file.path, candidate.kind);
          const target = role === 'cover' ? 'cover' : 'image';
          this.propEditor.uploadFile(id, { target, filename: uploadFilename(file), base64: file.buffer.toString('base64') });
        }
        return id;
      }
      default:
        throw errors.validation('不支持的素材类型。');
    }
  }

  /** 按 character.json 的姿态声明创建姿态与自定义类别，不写死 standing/sitting。 */
  private applyPoseDefinitions(id: string, candidate: ImportCandidate): void {
    // 没有 character.json 时按 poses/<id>/ 目录名动态建立姿态（PRD 10.3「按目录名识别」）。
    const definitions: ImportPoseDefinition[] =
      candidate.poseDefinitions.length > 0
        ? candidate.poseDefinitions
        : [...new Set(candidate.poseRoleOptions.map((role) => parsePoseRole(role)?.poseId).filter(Boolean))]
            .map((poseId) => ({ id: poseId!, name: poseId! }));
    const known = new Set(createDefaultPoseCategories().map((item) => item.id));
    for (const def of definitions) {
      const categoryId = def.categoryId ?? 'standing';
      if (!known.has(categoryId)) {
        this.characterEditor.addPoseCategory(id, { id: categoryId, name: categoryId });
        known.add(categoryId);
      }
    }
    for (const def of definitions) {
      const patch = {
        name: def.name,
        ...(def.categoryId ? { categoryId: def.categoryId } : {}),
        ...(def.description !== undefined ? { description: def.description } : {}),
        ...(def.enabled !== undefined ? { enabled: def.enabled } : {}),
        ...(def.sortOrder !== undefined ? { sortOrder: def.sortOrder } : {}),
        ...(def.anchor ? { anchor: def.anchor } : {}),
      };
      if (def.id === 'standing' || def.id === 'sitting') {
        this.characterEditor.updatePose(id, def.id, patch);
      } else {
        this.characterEditor.addPose(id, {
          id: def.id,
          name: def.name,
          categoryId: def.categoryId ?? 'standing',
          ...(def.description !== undefined ? { description: def.description } : {}),
          ...(def.anchor ? { anchor: def.anchor } : {}),
        });
        if (def.enabled !== undefined || def.sortOrder !== undefined) {
          this.characterEditor.updatePose(id, def.id, {
            ...(def.enabled !== undefined ? { enabled: def.enabled } : {}),
            ...(def.sortOrder !== undefined ? { sortOrder: def.sortOrder } : {}),
          });
        }
      }
    }
  }

  /** 动态角色 → 真实多姿态素材通道（完整图片 / 姿态专属层 / 人物共享层）。 */
  private uploadPoseFile(
    id: string,
    candidate: ImportCandidate,
    pose: NonNullable<ReturnType<typeof parsePoseRole>>,
    file: PreparedFile,
  ): void {
    const payload = { filename: uploadFilename(file), base64: file.buffer.toString('base64') };
    if (pose.scope === 'shared') {
      const firstPoseId = candidate.poseDefinitions[0]?.id ?? 'standing';
      this.characterEditor.uploadPoseLayer(id, firstPoseId, {
        slot: pose.slot!,
        scope: 'shared',
        ...payload,
      });
    } else if (pose.mouthVariant) {
      // 服务端 uploadPoseMouthImage 会强制校验与主图同尺寸，尺寸不符直接让该候选导入失败。
      this.characterEditor.uploadPoseMouthImage(id, pose.poseId, pose.mouthVariant, payload);
    } else if (pose.slot === null) {
      this.characterEditor.uploadPoseFullImage(id, pose.poseId, payload);
    } else {
      this.characterEditor.uploadPoseLayer(id, pose.poseId, {
        slot: pose.slot,
        scope: 'pose',
        ...payload,
      });
    }
  }

  /** 项目素材库：真实复制文件到 <project>/assets/<kind>/<id>/ 并绑定索引记录。 */
  private importToProject(
    scope: Scope,
    candidate: ImportCandidate,
    name: string,
    files: PreparedFile[],
    onCreate: (id: string) => void,
  ): string {
    const first = files[0];
    const record: AssetRecord = this.library.create(scope, {
      name,
      kind: candidate.kind,
      category: candidate.category,
      mode: 'full_image',
      width: first?.info.width || 320,
      height: first?.info.height || 180,
    });
    onCreate(record.id);
    const root = this.library.projectAssetsDir(scope.projectId!);
    const dir = path.join(root, candidate.kind, record.id);
    mkdirSync(dir, { recursive: true });
    // 阶段八：动态姿态素材包导入项目库，保持 poses/ / shared/ 结构并落真实描述符，
    // 使项目库人物同样能被剧本姿态目录与工作台选择器读取。
    if (candidate.kind === 'character' && candidate.poseRoleOptions.length > 0) {
      this.writeProjectCharacterDescriptor(scope, record.id, candidate, name, files, dir);
      return record.id;
    }
    let primary = '';
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const filename = `${index === 0 ? 'image' : `image-${index}`}.${file.info.extension}`;
      atomicWriteBuffer(path.join(dir, filename), file.buffer);
      if (index === 0) primary = `${candidate.kind}/${record.id}/${filename}`;
    }
    if (primary !== '') this.library.attachFile(scope, record.id, primary);
    return record.id;
  }

  /** 项目库人物：按动态姿态角色落 poses/ / shared/ 真实图片与 character.json 描述符。 */
  private writeProjectCharacterDescriptor(
    scope: Scope,
    recordId: string,
    candidate: ImportCandidate,
    name: string,
    files: PreparedFile[],
    dir: string,
  ): void {
    const layered = candidate.poseRoleOptions.some((role) => parsePoseRole(role)?.slot != null);
    const now = new Date().toISOString();
    const descriptor = characterEditorDescriptorSchema.parse({
      id: recordId,
      name,
      mode: layered ? 'layered' : 'full_image',
      version: 0,
      scale: 1,
      anchor: { x: 0.5, y: 1 },
      fullImage: { standing: null, sitting: null },
      layered: {
        standing: createEmptyLayeredPosture(),
        sitting: createEmptyLayeredPosture(),
      },
      poses: candidate.poseDefinitions.map((def, index) => ({
        id: def.id,
        name: def.name,
        categoryId: def.categoryId ?? 'standing',
        description: def.description ?? '',
        enabled: def.enabled ?? true,
        sortOrder: def.sortOrder ?? index,
        anchor: def.anchor ?? { x: 180, y: 600 },
        anchorLabel: '脚底中心',
        assets: { fullImage: '', layers: {}, layerGeometry: {} },
      })),
      poseCategories: createDefaultPoseCategories(),
      defaultPoseId: candidate.defaultPoseId,
      sharedLayers: {},
      imageSizes: {},
      createdAt: now,
      updatedAt: now,
    });
    this.library.update(scope, recordId, { mode: layered ? 'layered' : 'full_image' });

    // 先扫出每个姿态主图的真实尺寸，保证嘴型变体与主图严格同画布尺寸（不受 ZIP 条目顺序影响）。
    const mainSizes = new Map<string, { width: number; height: number }>();
    for (const file of files) {
      const parsed = parsePoseRole(normalizeRole(file.role, file.path, 'character'));
      if (parsed?.scope === 'pose' && parsed.slot === null && !parsed.mouthVariant) {
        mainSizes.set(parsed.poseId, { width: file.info.width, height: file.info.height });
      }
    }

    for (const file of files) {
      const parsed = parsePoseRole(normalizeRole(file.role, file.path, 'character'));
      if (!parsed) continue;
      const ext = file.info.extension;
      const relative =
        parsed.scope === 'shared'
          ? `shared/${layerSlotFileName(parsed.slot!)}.${ext}`
          : parsed.mouthVariant
            ? `poses/${parsed.poseId}/mouth_${parsed.mouthVariant}.${ext}`
            : parsed.slot === null
              ? `poses/${parsed.poseId}/full.${ext}`
              : `poses/${parsed.poseId}/${layerSlotFileName(parsed.slot)}.${ext}`;
      if (parsed.mouthVariant) {
        const main = mainSizes.get(parsed.poseId);
        if (main && (main.width !== file.info.width || main.height !== file.info.height)) {
          throw errors.validation(
            `嘴型图「${file.path}」尺寸 ${file.info.width}×${file.info.height} 与主图 ${main.width}×${main.height} 不一致，`
            + '切换嘴型时会对歪；请统一画布尺寸后重新导入。',
          );
        }
      }
      this.library.assertSafeRelativePath(relative);
      const absolute = path.join(dir, ...relative.split('/'));
      mkdirSync(path.dirname(absolute), { recursive: true });
      atomicWriteBuffer(absolute, file.buffer);
      descriptor.imageSizes[relative] = { width: file.info.width, height: file.info.height };
      if (parsed.scope === 'shared') {
        descriptor.sharedLayers[parsed.slot!] = relative;
        continue;
      }
      const pose = descriptor.poses.find((item) => item.id === parsed.poseId);
      if (!pose) continue; // 未声明姿态的图片不写入悬空引用，交由预览手动映射。
      if (parsed.mouthVariant) {
        pose.assets.mouthImages = { ...(pose.assets.mouthImages ?? {}), [parsed.mouthVariant]: relative };
      } else if (parsed.slot === null) {
        pose.assets.fullImage = relative;
        pose.assets.fullImageSize = { width: file.info.width, height: file.info.height };
        pose.defaultSize = { width: file.info.width, height: file.info.height };
      } else {
        pose.assets.layers[parsed.slot] = relative;
      }
    }
    atomicWriteJson(path.join(dir, 'character.json'), characterEditorDescriptorSchema.parse(descriptor));
    this.library.attachFile(scope, recordId, `${candidate.kind}/${recordId}/character.json`);
  }

  private sessionDir(sessionId: string): string {
    if (!/^import-[0-9a-f-]{12,}$/i.test(sessionId)) throw errors.validation('导入会话 ID 不合法。');
    return path.join(this.importsDir, sessionId);
  }

  private sessionFile(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), 'session.json');
  }

  private fileAbsolute(filesDir: string, relative: string): string {
    assertSafePath(relative);
    const absolute = path.join(filesDir, ...relative.split('/'));
    if (!absolute.startsWith(filesDir + path.sep)) throw errors.validation('ZIP 条目路径越界。');
    return absolute;
  }

  private readSession(sessionId: string): ImportSession {
    const file = this.sessionFile(sessionId);
    if (!existsSync(file)) throw errors.assetNotFound('导入会话不存在或已结束，请重新选择 ZIP 文件。');
    try {
      return importSessionSchema.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io('导入会话文件损坏，请重新选择 ZIP 文件。', cause);
    }
  }
}

// ---------------- 识别逻辑 ----------------

function decodeBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/=\s]+$/.test(value)) throw errors.validation('ZIP 数据不是合法的 base64 内容。');
  if (value.length > Math.ceil((ZIP_LIMITS.maxZipBytes * 4) / 3) + 4096) {
    throw errors.validation(`ZIP 文件超过大小限制（最大 ${Math.floor(ZIP_LIMITS.maxZipBytes / 1024 / 1024)} MB）。`);
  }
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length === 0) throw errors.validation('ZIP 数据为空。');
  return buffer;
}

function imageInfo(entry: ZipEntry): ImageInfo {
  const extension = entry.path.split('.').pop()?.toLowerCase() ?? '';
  if (!IMAGE_EXTENSIONS.includes(extension as ImageExtension)) {
    return { valid: false, extension: '', width: 0, height: 0, reason: '不是支持的图片格式（仅 PNG/JPG/JPEG/WebP/SVG）。' };
  }
  try {
    const image = validateImage(entry.buffer, `upload.${extension}`);
    return { valid: true, extension: image.extension, width: image.width, height: image.height, reason: '' };
  } catch (cause) {
    return {
      valid: false,
      extension: '',
      width: 0,
      height: 0,
      reason: cause instanceof Error ? cause.message : '图片校验失败。',
    };
  }
}

function detectKind(entries: ZipEntry[], filename: string): AssetKind {
  const paths = entries.map((entry) => entry.path.toLowerCase());
  if (paths.some((item) => item.endsWith('/character.json') || item === 'character.json')) return 'character';
  if (paths.some((item) => item.endsWith('/scene.json') || item === 'scene.json')) return 'scene';
  const roots = new Set(paths.map((item) => item.split('/')[0]));
  if (/props?\.zip$/i.test(filename) || [...roots].some((item) => /props?|道具/.test(item))) return 'prop';
  if ([...roots].some((item) => /characters?|人物/.test(item))) return 'character';
  if ([...roots].some((item) => /scenes?|场景/.test(item))) return 'scene';
  return 'prop';
}

function recognize(
  entries: ZipEntry[],
  infos: Map<string, ImageInfo>,
  kind: AssetKind,
  filename: string,
): RecognitionResult {
  const consumed = new Set<string>();
  const missingFiles: string[] = [];
  const warnings: string[] = [];
  const candidates: ImportCandidate[] = [];
  const images = entries.filter((entry) => infos.get(entry.path)?.valid);
  const brokenImages = entries.filter((entry) => {
    const info = infos.get(entry.path);
    const ext = entry.path.split('.').pop()?.toLowerCase() ?? '';
    return info && !info.valid && IMAGE_EXTENSIONS.includes(ext as ImageExtension);
  });
  for (const entry of brokenImages) {
    warnings.push(`图片校验失败：${entry.path}（${infos.get(entry.path)?.reason ?? '格式不支持'}）`);
  }

  const groups = new Map<string, ZipEntry[]>();
  for (const entry of images) {
    const group = groupKey(entry.path, kind);
    const list = groups.get(group) ?? [];
    list.push(entry);
    groups.set(group, list);
  }
  // 只有配置文件、没有任何图片的目录也必须进入识别流程，
  // 否则配置声明的缺失文件会被静默丢弃（PRD 10.6「显示缺失文件」）。
  if (kind !== 'prop') {
    for (const entry of entries) {
      if (!entry.path.endsWith('character.json') && !entry.path.endsWith('scene.json')) continue;
      const group = groupKey(entry.path, kind);
      if (group !== '' && !groups.has(group)) groups.set(group, []);
    }
  }

  for (const [group, groupImages] of groups) {
    if (group === '' || kind === 'prop') {
      // 根目录散装图片 / 道具包：每张图片独立成为候选（默认文件名作名称）。
      for (const entry of groupImages) {
        const role = roleFromPath(entry.path, kind);
        if (role === null) continue;
        consumed.add(entry.path);
        candidates.push(makeCandidate({
          key: entry.path,
          name: displayName(entry.path),
          kind,
          files: [entry.path],
          roles: [role],
          recognition: 'filename',
          poseRoleOptions: isPoseRole(role) ? [role] : [],
        }));
      }
      continue;
    }
    const configPathUsed = configPathFor(group, kind);
    const configEntry = entries.find((entry) => entry.path === configPathUsed);
    const config = configEntry ? parseConfig(configEntry, kind) : null;
    if (configEntry) consumed.add(configEntry.path);
    const files: string[] = [];
    const roles: ImportMappingRole[] = [];
    const poseRoles = new Set<string>();
    const prefix = groupPrefix(group);
    for (const entry of groupImages) {
      // 配置显式声明的角色优先；否则按目录/文件名推断。
      const declaredRole = config?.fileRoles[entry.path.slice(prefix.length)] as ImportMappingRole | undefined;
      const role = declaredRole ?? roleFromPath(entry.path, kind);
      if (role === null) continue;
      consumed.add(entry.path);
      files.push(entry.path);
      roles.push(role);
      if (isPoseRole(role)) poseRoles.add(role);
    }
    const declared = config?.declaredFiles ?? [];
    for (const relative of declared) {
      const absolute = `${prefix}${relative}`;
      if (!entries.some((entry) => entry.path === absolute)) missingFiles.push(absolute);
    }
    // 配置声明的姿态也要出现在手动映射下拉，缺失槽位可被用户补齐。
    for (const role of config?.poseRoleOptions ?? []) poseRoles.add(role);
    if (files.length === 0 && declared.length === 0 && poseRoles.size === 0) continue;
    candidates.push(makeCandidate({
      key: group,
      name: config?.name ?? (group === '__character__' ? displayName(filename) : displayName(group)),
      kind,
      files,
      roles,
      recognition: config ? 'standard' : 'directory',
      missing: declared.filter((relative) => missingFiles.includes(`${prefix}${relative}`)),
      issues: config?.issues ?? [],
      poseDefinitions: config?.poseDefinitions ?? [],
      poseRoleOptions: [...poseRoles],
      defaultPoseId: config?.defaultPoseId ?? null,
    }));
  }

  const unrecognized: ImportUnrecognizedFile[] = [];
  for (const entry of entries) {
    if (consumed.has(entry.path) || entry.path.endsWith('/')) continue;
    const info = infos.get(entry.path);
    if (info?.valid) {
      unrecognized.push({ path: entry.path, size: entry.buffer.length, reason: '无法按标准目录或文件名识别，请在预览中手动映射。' });
    } else if (!entry.path.endsWith('character.json') && !entry.path.endsWith('scene.json') && !entry.path.endsWith('prop.json')) {
      warnings.push(`已忽略非图片文件：${entry.path}`);
    }
  }
  return { candidates, unrecognized, missingFiles, warnings };
}

interface ConfigInfo {
  name?: string;
  declaredFiles: string[];
  issues: string[];
  /** 阶段八：character.json 声明的动态姿态与可映射角色。 */
  poseDefinitions: ImportPoseDefinition[];
  poseRoleOptions: string[];
  /** 配置文件明确声明的文件 → 角色（优先于文件名推断，避免 mouth_*.png 被当成分层嘴层）。 */
  fileRoles: Record<string, string>;
  defaultPoseId: string | null;
}

function parseConfig(entry: ZipEntry, kind: AssetKind): ConfigInfo | null {
  let raw: unknown;
  try {
    raw = JSON.parse(entry.buffer.toString('utf8')) as unknown;
  } catch {
    return {
      declaredFiles: [],
      issues: ['配置文件不是合法 JSON，已按目录与文件名识别。'],
      poseDefinitions: [],
      poseRoleOptions: [],
      fileRoles: {},
      defaultPoseId: null,
    };
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const name = typeof value.name === 'string' ? value.name.slice(0, 80) : undefined;
  const declaredFiles: string[] = [];
  const issues: string[] = [];
  const poseDefinitions: ImportPoseDefinition[] = [];
  const poseRoleOptions = new Set<string>();
  const fileRoles: Record<string, string> = {};
  let defaultPoseId: string | null = null;
  if (kind === 'character') {
    // V1.2.1 描述符：poses 是动态姿态主数据，不能写死 standing/sitting。
    if (Array.isArray(value.poses)) {
      for (const rawPose of value.poses) {
        if (!rawPose || typeof rawPose !== 'object') continue;
        const pose = rawPose as Record<string, unknown>;
        const parsed = importPoseDefinitionSchema.safeParse({
          id: pose.id,
          name: pose.name,
          ...(typeof pose.categoryId === 'string' ? { categoryId: pose.categoryId } : {}),
          ...(typeof pose.description === 'string' ? { description: pose.description } : {}),
          ...(typeof pose.enabled === 'boolean' ? { enabled: pose.enabled } : {}),
          ...(typeof pose.sortOrder === 'number' ? { sortOrder: pose.sortOrder } : {}),
          ...(pose.anchor && typeof pose.anchor === 'object' ? { anchor: pose.anchor } : {}),
        });
        if (!parsed.success) {
          issues.push(`配置中姿态「${String(pose.id ?? '')}」定义不合法，已跳过。`);
          continue;
        }
        poseDefinitions.push(parsed.data);
        poseRoleOptions.add(`pose:${parsed.data.id}`);
        const assets = pose.assets as Record<string, unknown> | undefined;
        const fullImage = assets?.fullImage;
        if (typeof fullImage === 'string' && fullImage !== '') declaredFiles.push(fullImage);
        const layers = assets?.layers;
        if (layers && typeof layers === 'object') {
          for (const [slot, file] of Object.entries(layers as Record<string, unknown>)) {
            if (typeof file === 'string' && file !== '') declaredFiles.push(file);
            if (poseLayerSlotSchema.safeParse(slot).success && typeof file === 'string') {
              poseRoleOptions.add(`pose:${parsed.data.id}/${slot}`);
            }
          }
        }
        // character.json 声明的嘴型变体整图：配置优先于文件名推断，导出包可原样回导。
        const mouthImages = assets?.mouthImages;
        if (mouthImages && typeof mouthImages === 'object') {
          for (const [variant, file] of Object.entries(mouthImages as Record<string, unknown>)) {
            if (typeof file === 'string' && file !== '') declaredFiles.push(file);
            if (poseMouthVariantSchema.safeParse(variant).success && typeof file === 'string' && file !== '') {
              const role = `mouth:${parsed.data.id}:${variant}`;
              poseRoleOptions.add(role);
              fileRoles[file] = role;
            }
          }
        }
      }
      if (typeof value.defaultPoseId === 'string') defaultPoseId = value.defaultPoseId;
    }
    const sharedLayers = value.sharedLayers;
    if (sharedLayers && typeof sharedLayers === 'object') {
      for (const [slot, file] of Object.entries(sharedLayers as Record<string, unknown>)) {
        if (typeof file === 'string' && file !== '') declaredFiles.push(file);
        if (poseLayerSlotSchema.safeParse(slot).success) poseRoleOptions.add(`shared:${slot}`);
      }
    }
    // 旧 V1.0 / V1.2 描述符兼容：只收集声明文件，姿态仍由旧目录映射规则派生。
    const legacy = characterDescriptorSchema.safeParse(raw);
    if (legacy.success) {
      for (const posture of Object.values(legacy.data.postures)) {
        for (const layer of posture.layers) {
          declaredFiles.push(layer.file);
          const extension = layer.file.split('.').pop()?.toLowerCase() ?? '';
          if (!IMAGE_EXTENSIONS.includes(extension as ImageExtension)) {
            issues.push(`分层文件「${layer.file}」不是支持的图片格式（PNG/JPG/JPEG/WebP/SVG）。`);
          }
        }
      }
    } else if (value.layered && typeof value.layered === 'object' && !Array.isArray(value.poses)) {
      for (const posture of Object.values(value.layered as Record<string, unknown>)) {
        const layers = (posture as { layers?: unknown })?.layers;
        if (Array.isArray(layers)) {
          for (const layer of layers) {
            if (layer && typeof layer === 'object' && typeof (layer as { file?: unknown }).file === 'string') {
              declaredFiles.push((layer as { file: string }).file);
            }
          }
        }
      }
    }
    const fullImage = value.fullImage as Record<string, unknown> | undefined;
    for (const posture of ['standing', 'sitting']) {
      const file = (fullImage?.[posture] as { file?: unknown } | null)?.file;
      if (typeof file === 'string' && file !== '') declaredFiles.push(file);
    }
  } else if (kind === 'scene') {
    const background = value.background as { file?: unknown } | undefined;
    if (typeof background?.file === 'string' && background.file !== '') declaredFiles.push(background.file);
  }
  return {
    name,
    declaredFiles: [...new Set(declaredFiles)],
    issues,
    poseDefinitions,
    poseRoleOptions: [...poseRoleOptions],
    fileRoles,
    defaultPoseId,
  };
}

/** 动态姿态角色：pose:<id>、pose:<id>/<slot>、shared:<slot>。 */
function isPoseRole(role: string): boolean {
  return importPoseRoleSchema.safeParse(role).success;
}

/** 分层文件名 → 槽位（eyes_open.png → eyes:open）。 */
function slotOfStem(stem: string): string | null {
  const aliases: Record<string, string> = {
    body: 'body',
    head: 'head',
    eyes_open: 'eyes:open',
    'eyes-open': 'eyes:open',
    eyes_closed: 'eyes:closed',
    'eyes-closed': 'eyes:closed',
    mouth_closed: 'mouth:closed',
    'mouth-closed': 'mouth:closed',
    mouth_open_small: 'mouth:open_small',
    'mouth-open-small': 'mouth:open_small',
    mouth_open_large: 'mouth:open_large',
    'mouth-open-large': 'mouth:open_large',
  };
  const slot = aliases[stem] ?? stem;
  return poseLayerSlotSchema.safeParse(slot).success ? slot : null;
}

/** 从 pose:/shared:/mouth: 角色中解析出姿态 ID、槽位、嘴型与作用域。 */
function parsePoseRole(role: string): {
  poseId: string;
  slot: string | null;
  mouthVariant: PoseMouthVariant | null;
  scope: 'pose' | 'shared';
} | null {
  if (!isPoseRole(role)) return null;
  if (role.startsWith('shared:')) {
    return { poseId: '', slot: role.slice('shared:'.length), mouthVariant: null, scope: 'shared' };
  }
  if (role.startsWith('mouth:')) {
    const [poseId, variant] = role.slice('mouth:'.length).split(':');
    return { poseId, slot: null, mouthVariant: variant as PoseMouthVariant, scope: 'pose' };
  }
  const [poseId, slot] = role.slice('pose:'.length).split('/');
  return { poseId, slot: slot ?? null, mouthVariant: null, scope: 'pose' };
}

/** 按目录/文件名把图片映射到编辑器节点或素材角色；返回 null 表示无法识别。 */
function roleFromPath(relative: string, kind: AssetKind): ImportMappingRole | null {
  const lower = relative.toLowerCase();
  const base = lower.split('/').pop() ?? '';
  const stem = base.replace(/\.[^.]+$/, '');
  if (kind === 'character') {
    // 阶段八：poses/<poseId>/ 与 shared/ 目录 → 动态姿态角色，不写死两种姿态。
    const parts = relative.split('/');
    const lowerParts = lower.split('/');
    const posesIndex = lowerParts.indexOf('poses');
    if (posesIndex >= 0 && parts.length >= posesIndex + 2) {
      const poseId = parts[posesIndex + 1];
      if (!/^[\p{L}\p{N}\p{M}_-]+$/u.test(poseId)) return null;
      if (stem === 'full' || stem === poseId.toLowerCase()) return `pose:${poseId}`;
      // 无 character.json 时可用的明确命名：mouth_full_<嘴型>.png 表示整图嘴型变体，
      // 与 mouth_<嘴型>.png（分层嘴层）区分，避免误判为分层模式。
      const mouth = /^mouth_full_(closed|open_small|open_large)$/.exec(stem);
      if (mouth) return `mouth:${poseId}:${mouth[1]}`;
      const slot = slotOfStem(stem);
      return slot ? `pose:${poseId}/${slot}` : null;
    }
    const sharedIndex = lowerParts.indexOf('shared');
    if (sharedIndex >= 0 && parts.length === sharedIndex + 2) {
      const slot = slotOfStem(stem);
      return slot ? `shared:${slot}` : null;
    }
    const posture = lower.includes('/standing/') || stem.startsWith('standing') || lower.includes('/standing_')
      ? 'standing'
      : lower.includes('/sitting/') || stem.startsWith('sitting') || lower.includes('/sitting_')
        ? 'sitting'
        : null;
    if (posture === 'standing' || posture === 'sitting') {
      const layerStem = stem.replace(/^(standing|sitting)[_-]?/, '');
      const layerMap: Record<string, ImportMappingRole> = {
        body: `${posture}/body`,
        head: `${posture}/head`,
        eyes_open: `${posture}/eyes:open`,
        'eyes-open': `${posture}/eyes:open`,
        eyes_closed: `${posture}/eyes:closed`,
        'eyes-closed': `${posture}/eyes:closed`,
        mouth_closed: `${posture}/mouth:closed`,
        mouth_open_small: `${posture}/mouth:open_small`,
        mouth_open_large: `${posture}/mouth:open_large`,
      };
      if (layerMap[layerStem]) return layerMap[layerStem];
      if (layerStem === '' || layerStem === 'full' || layerStem === posture) return posture;
      return null;
    }
    // standing/body.png 这类分层目录（去掉目录前缀后判断）
    for (const p of ['standing', 'sitting'] as const) {
      if (!lower.includes(`${p}/`)) continue;
      const leaf = stem;
      const layerMap: Record<string, ImportMappingRole> = {
        body: `${p}/body`,
        head: `${p}/head`,
        eyes_open: `${p}/eyes:open`,
        eyes_closed: `${p}/eyes:closed`,
        mouth_closed: `${p}/mouth:closed`,
        mouth_open_small: `${p}/mouth:open_small`,
        mouth_open_large: `${p}/mouth:open_large`,
      };
      if (layerMap[leaf]) return layerMap[leaf];
      if (leaf === p || leaf === 'full') return p;
    }
    return null;
  }
  if (kind === 'scene') {
    if (/^(background|bg|背景)/.test(stem)) return 'background';
    return null;
  }
  if (stem === 'cover') return null;
  if (/^(image|main|prop|道具)/.test(stem)) return 'image';
  return 'image';
}

function normalizeRole(role: ImportMappingRole, relative: string, kind: AssetKind): ImportMappingRole {
  if (role !== 'auto') return role;
  return roleFromPath(relative, kind) ?? (kind === 'scene' ? 'background' : 'image');
}

function roleToNode(role: ImportMappingRole, relative: string, kind: AssetKind): string {
  const normalized = normalizeRole(role, relative, kind);
  const parsed = characterNodeSchema.safeParse(normalized);
  if (!parsed.success) {
    throw errors.validation(`「${relative}」的映射角色「${normalized}」不是合法的人物节点，请重新指定。`);
  }
  return parsed.data;
}

/**
 * 目录分组：根目录的 character.json / poses/ / shared/ 视为一个单人物包，
 * 归到 '__character__' 组；其余按第一级目录分组；根目录散装图片为 ''。
 */
function groupKey(relative: string, kind: AssetKind): string {
  const first = relative.split('/')[0];
  if (kind === 'character' && (first === 'poses' || first === 'shared' || first === 'character.json')) {
    return '__character__';
  }
  const index = relative.indexOf('/');
  return index === -1 ? '' : relative.slice(0, index);
}

function groupPrefix(group: string): string {
  return group === '__character__' ? '' : `${group}/`;
}

function configPathFor(group: string, kind: AssetKind): string {
  return kind === 'character'
    ? `${groupPrefix(group)}character.json`
    : `${groupPrefix(group)}scene.json`;
}

function displayName(relative: string): string {
  const last = relative.split('/').filter(Boolean).pop() ?? '导入素材';
  const stem = last.replace(/\.[^.]+$/, '');
  const cleaned = stem.replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  return cleaned || '导入素材';
}

function makeCandidate(input: {
  key: string;
  name: string;
  kind: AssetKind;
  files: string[];
  roles: ImportMappingRole[];
  recognition: ImportCandidate['recognition'];
  missing?: string[];
  issues?: string[];
  poseDefinitions?: ImportPoseDefinition[];
  poseRoleOptions?: string[];
  defaultPoseId?: string | null;
}): ImportCandidate {
  return {
    key: input.key,
    name: input.name,
    kind: input.kind,
    category: '未分类',
    files: input.files,
    roles: input.roles,
    recognition: input.recognition,
    missing: input.missing ?? [],
    issues: input.issues ?? [],
    poseDefinitions: input.poseDefinitions ?? [],
    poseRoleOptions: input.poseRoleOptions ?? [],
    defaultPoseId: input.defaultPoseId ?? null,
    duplicate: null,
    defaultAction: 'import',
  };
}

// ---------------- 确认阶段辅助 ----------------

function applyMappings(
  session: ImportSession,
  mappings: ImportManualMapping[],
  kind: AssetKind,
): ImportCandidate[] {
  if (mappings.length === 0) return session.candidates.map((candidate) => ({ ...candidate }));
  const candidates = session.candidates.map((candidate) => ({
    ...candidate,
    files: [...candidate.files],
    roles: [...candidate.roles],
  }));
  const known = new Set(session.unrecognized.map((file) => file.path));
  for (const mapping of mappings) {
    if (!known.has(mapping.path)) throw errors.validation(`无法映射不存在的文件：${mapping.path}`);
    let target = candidates.find((candidate) => candidate.key === mapping.candidateKey);
    if (!target) {
      if (mapping.candidateKey !== '') throw errors.validation(`映射目标候选不存在：${mapping.candidateKey}`);
      target = makeCandidate({
        key: `manual:${mapping.path}`,
        name: mapping.name ?? displayName(mapping.path),
        kind,
        files: [],
        roles: [],
        recognition: 'manual',
      });
      candidates.push(target);
    }
    target.files.push(mapping.path);
    target.roles.push(mapping.role);
  }
  return candidates;
}

function applyDecision(candidate: ImportCandidate, decision: ImportDecision | undefined): ImportCandidate {
  if (!decision) return candidate;
  return {
    ...candidate,
    ...(decision.name ? { name: decision.name } : {}),
    ...(decision.category ? { category: decision.category } : {}),
    defaultAction: decision.action,
  };
}

function candidateAction(candidate: ImportCandidate, decision: ImportDecision | undefined): string {
  return decision?.action ?? candidate.defaultAction;
}

function resolveName(
  candidate: ImportCandidate,
  decision: ImportDecision | undefined,
  usedNames: Set<string>,
  warnings: string[],
): string {
  let name = decision?.name ?? candidate.name;
  const action = decision?.action ?? candidate.defaultAction;
  if (action === 'copy') name = `${name} 副本`;
  if (usedNames.has(name)) {
    if (action === 'skip') return name;
    let suffix = 2;
    let candidateName = `${name} (${suffix})`;
    while (usedNames.has(candidateName)) {
      suffix += 1;
      candidateName = `${name} (${suffix})`;
    }
    warnings.push(`「${name}」已存在，未覆盖原素材，导入为「${candidateName}」。`);
    return candidateName;
  }
  return name;
}

function prepareFiles(filesDir: string, candidate: ImportCandidate): PreparedFile[] {
  if (candidate.files.length === 0) throw errors.validation('该候选没有任何可导入的图片文件。');
  const result: PreparedFile[] = [];
  for (let index = 0; index < candidate.files.length; index += 1) {
    const relative = candidate.files[index];
    assertSafePath(relative);
    const absolute = path.join(filesDir, ...relative.split('/'));
    if (!absolute.startsWith(filesDir + path.sep) || !existsSync(absolute)) {
      throw errors.validation(`素材文件缺失：${relative}`);
    }
    const buffer = readFileSync(absolute);
    const info = imageInfo({ path: relative, buffer });
    if (!info.valid) throw errors.validation(`${relative}：${info.reason}`);
    result.push({
      path: relative,
      role: candidate.roles[index] ?? 'auto',
      buffer,
      info,
    });
  }
  return result;
}

function uploadFilename(file: PreparedFile): string {
  return `upload.${file.info.extension}`;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : '导入失败，原因未知。';
}
