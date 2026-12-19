import {
  MAX_CHARACTERS_PER_SCENE,
  type Asset,
  type DraftImpact,
  type DraftMatch,
  type LibraryCharacterRender,
  type ScriptDraft,
  type StageData,
} from '@animation/shared';
import { errors } from '../errors';
import type { AssetService } from './assetService';
import type { AssetLibraryService } from './assetLibraryService';
import { buildStageFromDraft, matchDraft, summarizeImpact, type DraftGroupScope } from './draftMapping';
import type { LibraryCharacterCatalog } from './libraryCharacterCatalog';
import type { StageService } from './stageService';

/**
 * Draft / Import Module（架构 5.4、11 节）。
 * 纯映射逻辑在 draftMapping.ts；本服务负责组合素材库、当前动画数据与持久化。
 * 关键约束：preview 只读不写；import 必须收到 confirmed=true 才覆盖动画数据。
 */
export class DraftImportService {
  constructor(
    private readonly assets: AssetService,
    private readonly stages: StageService,
    private readonly libraryCharacters?: LibraryCharacterCatalog,
    /** V1.2.2：项目关联组内的素材 ID 集合；剧本匹配严格以此为边界。 */
    private readonly visibleAssetIds?: (projectId: string) => ReadonlySet<string>,
    /** V1.2.2：组内场景素材也要参与剧本场景匹配，不再只认只读索引。 */
    private readonly assetLibrary?: AssetLibraryService,
  ) {}

  /** 名称 → 真实素材 ID 的匹配结果；只在项目已关联的素材组里找。 */
  match(projectId: string | null, draft: ScriptDraft): DraftMatch {
    // 严格按组：没有项目上下文时按空作用域处理，绝不回退到全局素材清单。
    const visible: ReadonlySet<string> | null = this.visibleAssetIds
      ? (projectId ? this.visibleAssetIds(projectId) : new Set<string>())
      : null;
    const inScope = (assetId: string): boolean => !visible || visible.has(assetId);
    const allExtra: readonly LibraryCharacterRender[] = this.libraryCharacters?.list(projectId ?? undefined) ?? [];
    const extra = allExtra.filter((item) => inScope(item.assetId));
    const scopedScenes: Asset[] = (this.assetLibrary?.listAll() ?? [])
      .filter(({ asset }) => asset.kind === 'scene' && inScope(asset.id))
      .map(({ asset }) => ({
        id: asset.id,
        kind: 'scene' as const,
        name: asset.name,
        file: asset.file,
        width: asset.width,
        height: asset.height,
        category: asset.category,
        anchorX: asset.anchorX,
        anchorY: asset.anchorY,
      }));
    const hiddenNames = new Set<string>();
    if (visible) {
      for (const asset of this.assets.list()) {
        if (!visible.has(asset.id)) hiddenNames.add(asset.name);
      }
      for (const character of this.assets.listCharacters()) {
        if (!visible.has(character.id)) hiddenNames.add(character.name);
      }
      for (const item of allExtra) {
        if (!visible.has(item.assetId)) hiddenNames.add(item.name);
      }
    }
    const group: DraftGroupScope | undefined = visible
      ? { visibleAssetIds: visible, hiddenNames }
      : undefined;
    return matchDraft(
      draft,
      [...this.assets.list(), ...scopedScenes],
      this.assets.listCharacters(),
      extra,
      group,
    );
  }

  /** 只计算影响，不修改任何文件。 */
  preview(projectId: string, draft: ScriptDraft): DraftImpact {
    this.assertImportable(draft);
    const current = this.stages.getStage(projectId);
    return summarizeImpact(current, draft, this.match(projectId, draft));
  }

  /** 用户确认后整体替换动画数据；复用 StageService 的素材校验与版本递增。 */
  import(projectId: string, draft: ScriptDraft, confirmed: true): StageData {
    this.assertImportable(draft);
    if (confirmed !== true) {
      throw errors.validation('创建动画草稿前必须确认替换影响。');
    }
    const current = this.stages.getStage(projectId);
    const next = buildStageFromDraft(
      projectId,
      draft,
      this.match(projectId, draft),
      current.version,
      current.language,
    );
    return this.stages.saveStage(projectId, next);
  }

  private assertImportable(draft: ScriptDraft): void {
    if (draft.errors.length > 0) {
      throw errors.scriptParse(
        `剧本仍有 ${draft.errors.length} 处解析错误，请先修正后再创建动画草稿。`,
      );
    }
    if (draft.scenes.length === 0) {
      throw errors.scriptParse('剧本中没有可导入的场景，请先写一个 # 场景： 声明。');
    }
    for (const scene of draft.scenes) {
      if (scene.characters.length > MAX_CHARACTERS_PER_SCENE) {
        throw errors.scriptParse(
          `场景「${scene.name}」角色数量超过 ${MAX_CHARACTERS_PER_SCENE} 个，请先删减。`,
        );
      }
    }
  }
}
