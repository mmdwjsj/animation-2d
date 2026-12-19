import { existsSync, readFileSync } from 'node:fs';
import {
  characterEditorDescriptorSchema,
  scriptPoseCatalogEntryOf,
  scriptPoseCatalogSchema,
  withSyncedPoses,
  type CharacterEditorDescriptor,
  type ScriptPoseCatalog,
  type ScriptPoseOptions,
} from '@animation/shared';
import type { AssetGroupService } from './assetGroupService';
import type { AssetLibraryService } from './assetLibraryService';
import type { CharacterEditorService } from './characterEditorService';
import type { AssetRecord } from '@animation/shared';

/**
 * V1.2.1 阶段七：剧本姿态目录（PRD 6.5.9 / 专项验收 10）。
 *
 * 从真实的全局 / 当前项目人物素材库读取 character.json 描述文件，构建
 * 「角色名 → 姿态配置与可用姿态」目录，注入确定性剧本解析器。
 * 不缓存、不猜测、不改写素材：目录始终反映磁盘上的真实配置。
 */
export class ScriptPoseCatalogService {
  constructor(
    private readonly library: AssetLibraryService,
    private readonly editor: CharacterEditorService,
    private readonly groups?: AssetGroupService,
  ) {}

  /** 项目已关联组内的人物；同名角色以项目库为准。 */
  catalog(projectId?: string): ScriptPoseCatalog {
    const result: ScriptPoseCatalog = {};
    // 严格按组：注入组服务后，没有项目上下文就是空作用域，绝不回退全局人物清单。
    const visible = this.groups
      ? (projectId ? this.groups.visibleAssetIds(projectId) : new Set<string>())
      : null;
    for (const { asset, projectId: owner } of this.library.listAll()) {
      if (asset.kind !== 'character') continue;
      if (owner && owner !== projectId) continue;
      if (visible && !visible.has(asset.id)) continue;
      const descriptor = this.descriptorOf(asset, owner);
      if (descriptor) result[asset.name] = scriptPoseCatalogEntryOf(descriptor);
    }
    return scriptPoseCatalogSchema.parse(result);
  }

  /** 剧本页展示用：角色名 → 姿态选项（含停用 / 素材缺失原因）。 */
  options(projectId?: string): ScriptPoseOptions {
    return Object.fromEntries(
      Object.entries(this.catalog(projectId)).map(([name, entry]) => [name, entry.options]),
    );
  }

  private descriptorOf(asset: AssetRecord, projectId?: string): CharacterEditorDescriptor | null {
    try {
      // 全局人物复用编辑器服务的兼容读取（含旧描述符派生 poses 的迁移逻辑）。
      if (!projectId) return this.editor.getState(asset.id).descriptor;
      const file = this.library.resolveFile({ sourceType: 'project', projectId }, asset.id);
      if (!file || !file.toLowerCase().endsWith('.json') || !existsSync(file)) return null;
      const parsed = characterEditorDescriptorSchema.safeParse(
        JSON.parse(readFileSync(file, 'utf8')) as unknown,
      );
      return parsed.success ? withSyncedPoses(parsed.data) : null;
    } catch {
      // 单个素材损坏不应让整个剧本解析失败；解析时该角色退化为旧严格规则。
      return null;
    }
  }
}
