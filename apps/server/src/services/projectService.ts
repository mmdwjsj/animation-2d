import { randomUUID } from 'node:crypto';
import {
  DEFAULT_PROJECT_LANGUAGE,
  projectSchema,
  type CreateProjectRequest,
  type MaterialsManifest,
  type Project,
  type UpdateProjectRequest,
} from '@animation/shared';
import { errors } from '../errors';
import { nowIso } from '../utils/ids';
import { parseOrThrow } from '../utils/parse';
import type { LibraryService } from './libraryService';
import type { MaterialService } from './materialService';
import type { ProjectStore } from './projectStore';

/**
 * 项目服务（PRD 9.3）：项目只保存素材版本策略与关联素材组；
 * fixed/latest 切换必须是原子的——任何启用的素材未发布或版本缺失都会拒绝切换。
 */
export class ProjectService {
  constructor(
    private readonly store: ProjectStore,
    private readonly library: LibraryService,
    private readonly material: MaterialService,
  ) {}

  listProjects(): Project[] {
    return this.store
      .listProjects()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.createdAt.localeCompare(b.createdAt));
  }

  getProject(projectId: string): Project {
    return this.store.readProject(projectId);
  }

  createProject(request: CreateProjectRequest): Project {
    const now = nowIso();
    const project = parseOrThrow(
      projectSchema,
      {
        id: randomUUID(),
        name: request.name,
        language: request.language ?? DEFAULT_PROJECT_LANGUAGE,
        assetVersionPolicy: request.assetVersionPolicy ?? 'fixed',
        createdAt: now,
        updatedAt: now,
      },
      '项目数据不合法',
    );
    this.store.createProjectFiles(project);
    this.material.syncProject(project.id);
    return this.store.readProject(project.id);
  }

  updateProject(projectId: string, request: UpdateProjectRequest): Project {
    this.store.requireDir(projectId);
    this.material.syncProject(projectId);
    const project = this.store.readProject(projectId);
    const now = nowIso();
    const base = {
      ...project,
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.language !== undefined ? { language: request.language } : {}),
      updatedAt: now,
    };
    let next = parseOrThrow(projectSchema, base, '项目数据不合法');
    const targetPolicy = request.assetVersionPolicy ?? project.assetVersionPolicy;
    if (request.assetVersionPolicy !== undefined && targetPolicy !== project.assetVersionPolicy) {
      if (targetPolicy === 'fixed') {
        const resolved = this.material.resolveProject(projectId);
        const blocking = resolved.issues.filter((issue) => issue.severity === 'error');
        if (blocking.length > 0) {
          throw errors.versionUnresolved(
            `无法切换到固定版本：${blocking.map((issue) => issue.message).join('；')}`,
          );
        }
        const fixedVersions: Record<string, number> = {};
        for (const item of resolved.materials.items) {
          if (!item.enabled) continue;
          const version = resolved.versions[item.assetId];
          if (!version) {
            throw errors.versionUnresolved(`无法固定素材「${item.name}」：未找到可用的已发布版本。`);
          }
          fixedVersions[item.assetId] = version.versionNumber;
        }
        next = parseOrThrow(
          projectSchema,
          { ...next, assetVersionPolicy: 'fixed', fixedVersions },
          '项目数据不合法',
        );
      } else {
        next = parseOrThrow(projectSchema, { ...next, assetVersionPolicy: 'latest' }, '项目数据不合法');
      }
    }
    this.store.writeProject(next);
    this.material.syncProject(projectId);
    return this.store.readProject(projectId);
  }

  deleteProject(projectId: string): void {
    this.store.deleteProject(projectId);
  }

  linkGroup(projectId: string, groupId: string): Project {
    this.library.requireGroup(groupId);
    const project = this.store.readProject(projectId);
    if (project.linkedGroupIds.includes(groupId)) return project;
    const saved = parseOrThrow(
      projectSchema,
      {
        ...project,
        linkedGroupIds: [...project.linkedGroupIds, groupId],
        updatedAt: nowIso(),
      },
      '项目数据不合法',
    );
    this.store.writeProject(saved);
    this.material.syncProject(projectId);
    return this.store.readProject(projectId);
  }

  unlinkGroup(projectId: string, groupId: string): Project {
    const project = this.store.readProject(projectId);
    if (!project.linkedGroupIds.includes(groupId)) return project;
    const saved = parseOrThrow(
      projectSchema,
      {
        ...project,
        linkedGroupIds: project.linkedGroupIds.filter((id) => id !== groupId),
        updatedAt: nowIso(),
      },
      '项目数据不合法',
    );
    this.store.writeProject(saved);
    this.material.syncProject(projectId);
    return this.store.readProject(projectId);
  }

  listMaterials(projectId: string): MaterialsManifest {
    this.store.requireDir(projectId);
    return this.material.syncProject(projectId);
  }

  setMaterialEnabled(projectId: string, assetId: string, enabled: boolean): MaterialsManifest {
    this.store.requireDir(projectId);
    return this.material.setMaterialEnabled(projectId, assetId, enabled);
  }
}
