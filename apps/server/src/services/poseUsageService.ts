import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  poseIdOf,
  projectInstancesFileSchema,
  type PoseUsage,
  type ProjectInstancesFile,
} from '@animation/shared';
import { atomicWriteJson } from '../utils/atomicWrite';

/**
 * V1.2.1 阶段二：姿态引用检查（PRD 6.5.3 / 18.12）。
 *
 * 只读扫描项目目录，检查某人物的某个姿态是否被项目实例、V1.0 舞台/时间轴事件
 * 或剧本草稿事件引用；确认删除时可把实例引用替换到默认姿态，避免悬空 poseId。
 * 不改动 V1.0 动画链路，也不写入素材库。
 */
export class PoseUsageService {
  constructor(private readonly projectsDir: string) {}

  usages(assetId: string, poseId: string): PoseUsage[] {
    const result: PoseUsage[] = [];
    for (const { projectId, projectName, dir } of this.projects()) {
      const instances = this.readInstances(dir);
      if (instances) {
        for (const instance of instances.instances) {
          if (instance.assetId === assetId && poseIdOf(instance) === poseId) {
            result.push({
              projectId,
              projectName,
              source: 'instance',
              detail: `实例「${instance.name}」（${instance.instanceId}）`,
            });
          }
        }
      }
      result.push(...this.scanJson(dir, 'animation/animation.json', poseId, 'timeline', projectId, projectName));
      result.push(...this.scanJson(dir, 'scripts/parsed-draft.json', poseId, 'script', projectId, projectName));
    }
    return result;
  }

  /** 确认删除后把项目实例引用替换到指定姿态；剧本/时间轴引用不允许自动改写。 */
  replaceInstanceReferences(assetId: string, fromPoseId: string, toPoseId: string): PoseUsage[] {
    const replaced: PoseUsage[] = [];
    for (const { projectId, projectName, dir } of this.projects()) {
      const filePath = path.join(dir, 'instances.json');
      const instances = this.readInstances(dir);
      if (!instances) continue;
      let changed = false;
      const nextInstances = instances.instances.map((instance) => {
        if (instance.assetId !== assetId || poseIdOf(instance) !== fromPoseId) return instance;
        changed = true;
        replaced.push({
          projectId,
          projectName,
          source: 'instance' as const,
          detail: `实例「${instance.name}」→ ${toPoseId}`,
        });
        const posture =
          toPoseId === 'standing' || toPoseId === 'sitting' ? toPoseId : instance.posture;
        return { ...instance, poseId: toPoseId, posture, updatedAt: new Date().toISOString() };
      });
      if (!changed) continue;
      atomicWriteJson(
        filePath,
        projectInstancesFileSchema.parse({
          ...instances,
          instances: nextInstances,
          updatedAt: new Date().toISOString(),
        }),
      );
    }
    return replaced;
  }

  private projects(): { projectId: string; projectName: string; dir: string }[] {
    if (!existsSync(this.projectsDir)) return [];
    const result: { projectId: string; projectName: string; dir: string }[] = [];
    for (const entry of readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.projectsDir, entry.name);
      const projectFile = path.join(dir, 'project.json');
      if (!existsSync(projectFile)) continue;
      let name = entry.name;
      try {
        const raw = JSON.parse(readFileSync(projectFile, 'utf8')) as { name?: unknown };
        if (typeof raw.name === 'string' && raw.name.trim() !== '') name = raw.name;
      } catch {
        // 项目文件损坏时仍以目录名参与检查，不静默跳过引用。
      }
      result.push({ projectId: entry.name, projectName: name, dir });
    }
    return result;
  }

  private readInstances(dir: string): ProjectInstancesFile | null {
    const filePath = path.join(dir, 'instances.json');
    if (!existsSync(filePath)) return null;
    try {
      return projectInstancesFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
    } catch {
      return null;
    }
  }

  private scanJson(
    dir: string,
    relative: string,
    poseId: string,
    source: 'timeline' | 'script',
    projectId: string,
    projectName: string,
  ): PoseUsage[] {
    const filePath = path.join(dir, ...relative.split('/'));
    if (!existsSync(filePath)) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    } catch {
      return [];
    }
    const hits: string[] = [];
    collectPoseFields(raw, poseId, relative, hits);
    return hits.map((detail) => ({ projectId, projectName, source, detail }));
  }
}

/** 递归查找 JSON 中所有 posture / poseId 命中，返回可读路径。 */
function collectPoseFields(value: unknown, target: string, trail: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectPoseFields(item, target, `${trail}[${index}]`, out));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = `${trail}.${key}`;
    if ((key === 'posture' || key === 'poseId') && child === target) out.push(next);
    if (child && typeof child === 'object') collectPoseFields(child, target, next, out);
  }
}
