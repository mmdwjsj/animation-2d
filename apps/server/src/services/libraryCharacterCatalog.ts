import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  characterEditorDescriptorSchema,
  withSyncedPoses,
  type CharacterEditorDescriptor,
  type LibraryCharacterPoseRender,
  type LibraryCharacterRender,
} from '@animation/shared';
import type { AssetGroupService } from './assetGroupService';
import type { AssetLibraryService } from './assetLibraryService';
import type { CharacterEditorService } from './characterEditorService';

/**
 * V1.2.2：素材库人物（完整图片模式）的渲染目录。
 *
 * 从磁盘上真实的 character.json 描述符投影出「姿态 ID → 图片文件 / 尺寸 / 锚点」，
 * 供工作台主画布、剧本草稿匹配与 Remotion 导出编译共用。不缓存、不猜测、不改写素材；
 * 分层模式人物仍由 V1.0 兼容视图渲染，不进入本目录。
 */
export class LibraryCharacterCatalog {
  constructor(
    private readonly library: AssetLibraryService,
    private readonly editor: CharacterEditorService,
    private readonly groups?: AssetGroupService,
  ) {}

  /** 项目已关联组内的人物（带 projectId 时）；不带项目时返回全局清单供校验使用。 */
  list(projectId?: string): LibraryCharacterRender[] {
    const result: LibraryCharacterRender[] = [];
    const visible = projectId && this.groups ? this.groups.visibleAssetIds(projectId) : null;
    for (const { asset, projectId: owner } of this.library.listAll()) {
      if (asset.kind !== 'character') continue;
      if (owner && owner !== projectId) continue;
      if (visible && !visible.has(asset.id)) continue;
      const descriptor = this.descriptorOf(asset.id, owner);
      if (!descriptor || descriptor.mode !== 'full_image') continue;
      const poses: LibraryCharacterPoseRender[] = [];
      for (const pose of descriptor.poses) {
        if (pose.enabled === false || !pose.assets.fullImage) continue;
        const size = pose.assets.fullImageSize ?? pose.defaultSize ?? { width: 360, height: 600 };
        const anchor = pose.anchor ?? { x: size.width / 2, y: size.height };
        poses.push({
          poseId: pose.id,
          file: pose.assets.fullImage,
          width: size.width,
          height: size.height,
          anchorX: Math.min(1, Math.max(0, anchor.x / size.width)),
          anchorY: Math.min(1, Math.max(0, anchor.y / size.height)),
          // 只传路径，不传独立尺寸/锚点：变体图与主图共用本姿态几何。
          // 目录只收录真实存在的图片，避免预览/导出选到空 src 出现整帧空白。
          mouthImages: Object.fromEntries(
            Object.entries(pose.assets.mouthImages ?? {}).filter(
              ([, file]) => file !== '' && this.poseFile(asset.id, file) !== null,
            ),
          ),
        });
      }
      if (poses.length === 0) continue;
      result.push({
        assetId: asset.id,
        name: asset.name,
        defaultPoseId: descriptor.defaultPoseId,
        poses,
      });
    }
    return result;
  }

  /** 读取某个姿态图片的真实绝对路径（导出端内联 data URI 用）。 */
  poseFile(assetId: string, relative: string): string | null {
    const descriptorPath = this.library.resolveFile({ sourceType: 'global' }, assetId);
    if (!descriptorPath || !existsSync(descriptorPath)) return null;
    this.library.assertSafeRelativePath(relative);
    const root = path.dirname(descriptorPath);
    const absolute = path.resolve(root, ...relative.replace(/\\/g, '/').split('/'));
    if (!absolute.startsWith(root + path.sep) || !existsSync(absolute)) return null;
    return absolute;
  }

  private descriptorOf(assetId: string, projectId?: string): CharacterEditorDescriptor | null {
    try {
      if (!projectId) return this.editor.getState(assetId).descriptor;
      const file = this.library.resolveFile({ sourceType: 'project', projectId }, assetId);
      if (!file || !file.toLowerCase().endsWith('.json') || !existsSync(file)) return null;
      const parsed = characterEditorDescriptorSchema.safeParse(
        JSON.parse(readFileSync(file, 'utf8')) as unknown,
      );
      return parsed.success ? withSyncedPoses(parsed.data) : null;
    } catch {
      // 单个素材损坏不应阻断整个目录。
      return null;
    }
  }
}
