import {
  projectDurationFrames,
  validateStage,
  type EvaluatorAssetBundle,
} from '@animation/animation-core';
import { availabilityIssueSchema, type AvailabilityIssue, type MaterialItem } from '@animation/shared';
import type { MaterialService } from './materialService';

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

/**
 * 统一可用性检查（PRD 12.5）：合并「素材清单 / 版本解析问题」与 animation-core
 * 的舞台静态校验结果，定位到具体素材、场景、Clip 或交互；只报告，不修改数据。
 */
export class AvailabilityService {
  constructor(private readonly material: MaterialService) {}

  check(projectId: string): ProjectAvailabilityReport {
    const resolved = this.material.resolveProject(projectId);
    const bundle: EvaluatorAssetBundle = {
      characters: resolved.characters,
      scenes: resolved.scenes,
      props: resolved.props,
      files: Object.fromEntries(
        Object.entries(resolved.files).map(([assetId, files]) => [assetId, new Set(files)]),
      ),
    };
    const stageIssues = validateStage({ stage: resolved.stage, assets: bundle });
    const seen = new Set<string>();
    const issues: AvailabilityIssue[] = [];
    const push = (raw: unknown): void => {
      const parsed = availabilityIssueSchema.safeParse(raw);
      if (!parsed.success) return;
      const issue = parsed.data;
      const key = [
        issue.code,
        issue.assetId ?? '',
        issue.sceneId ?? '',
        issue.clipId ?? '',
        (issue.clipIds ?? []).join(','),
        issue.interactionId ?? '',
        issue.message,
      ].join('|');
      if (seen.has(key)) return;
      seen.add(key);
      issues.push(issue);
    };
    for (const issue of resolved.issues) push(issue);
    for (const issue of stageIssues) push(issue);

    const entries = Object.entries(resolved.versions).map(([assetId, version]) => {
      const kind: 'character' | 'scene' | 'prop' = resolved.characters[assetId]
        ? 'character'
        : resolved.scenes[assetId]
          ? 'scene'
          : 'prop';
      return { assetId, kind, versionNumber: version.versionNumber, versionId: version.versionId };
    });

    return {
      projectId,
      issues,
      materials: resolved.materials.items,
      resolvedVersions: entries,
      projectDurationFrames: projectDurationFrames(resolved.stage),
    };
  }
}
