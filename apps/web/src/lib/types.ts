import type {
  AvailabilityIssue,
  CharacterAsset,
  MaterialItem,
  MaterialsManifest,
  Project,
  ProjectStage,
  PropAsset,
  SceneAsset,
} from '@animation/shared';

/** 与后端 materialService.ResolvedProject 对应的前端视图类型。 */
export interface ResolvedAssetVersion {
  versionNumber: number;
  versionId: string;
  contentHash: string;
}

export interface ResolvedProject {
  project: Project;
  stage: ProjectStage;
  materials: MaterialsManifest;
  characters: Record<string, CharacterAsset>;
  scenes: Record<string, SceneAsset>;
  props: Record<string, PropAsset>;
  versions: Record<string, ResolvedAssetVersion>;
  files: Record<string, string[]>;
  issues: AvailabilityIssue[];
}

export interface ProjectAvailabilityReport {
  projectId: string;
  issues: AvailabilityIssue[];
  materials: MaterialItem[];
  resolvedVersions: Array<{
    assetId: string;
    kind: 'character' | 'scene' | 'prop';
    versionNumber: number;
    versionId: string;
  }>;
  projectDurationFrames: number;
}

/** 浏览器本地草稿备份（PRD 12.4：服务端保存失败时保留编辑内容）。 */
export interface LocalDraft<T> {
  savedAt: number;
  value: T;
}

export type SelectionKind = 'object' | 'character' | 'clip' | 'interaction';

/** 舞台编辑器的选中项：`<kind>:<id>`。 */
export interface StageSelection {
  kind: SelectionKind;
  id: string;
}

export function parseSelectionKey(key: string | null): StageSelection | null {
  if (!key) return null;
  const index = key.indexOf(':');
  if (index <= 0) return null;
  const kind = key.slice(0, index);
  const id = key.slice(index + 1);
  if (!id) return null;
  if (kind !== 'object' && kind !== 'character' && kind !== 'clip' && kind !== 'interaction') return null;
  return { kind, id };
}

export function selectionKey(kind: SelectionKind, id: string): string {
  return `${kind}:${id}`;
}
