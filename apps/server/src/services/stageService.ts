import { projectStageSchema, type ProjectStage } from '@animation/shared';
import { parseOrThrow } from '../utils/parse';
import type { MaterialService, ResolvedProject } from './materialService';
import type { ProjectStore } from './projectStore';

/** 舞台 / 统一时间轴存储（PRD 8）：保存前做 Schema 校验并修正失效的 activeSceneId。 */
export class StageService {
  constructor(
    private readonly store: ProjectStore,
    private readonly material: MaterialService,
  ) {}

  getStage(projectId: string): ProjectStage {
    this.store.requireDir(projectId);
    return this.store.readStage(projectId);
  }

  saveStage(projectId: string, rawStage: unknown): ProjectStage {
    this.store.requireDir(projectId);
    const parsed = parseOrThrow(projectStageSchema, rawStage, '舞台数据不合法');
    const activeSceneId =
      parsed.activeSceneId && parsed.scenes.some((scene) => scene.sceneId === parsed.activeSceneId)
        ? parsed.activeSceneId
        : parsed.scenes[0]?.sceneId ?? null;
    return this.store.writeStage(projectId, { ...parsed, activeSceneId });
  }

  /** 工作区加载：解析后的项目素材 + 舞台 + 可用性问题。 */
  resolved(projectId: string): ResolvedProject {
    this.store.requireDir(projectId);
    return this.material.resolveProject(projectId);
  }
}
