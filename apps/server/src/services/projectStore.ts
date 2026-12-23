import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  audioAssetFileSchema,
  createEmptyStage,
  materialsManifestSchema,
  projectSchema,
  projectStageSchema,
  scriptDraftSchema,
  scriptMatchesSchema,
  type AudioAssetFile,
  type MaterialsManifest,
  type Project,
  type ProjectStage,
  type ScriptDraft,
  type ScriptMatches,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteJson, atomicWriteRaw } from '../utils/atomicWrite';
import { assertProjectId, resolveProjectDir } from '../utils/projectPaths';

/**
 * 项目文件系统存储（PRD 9.3 / 10.1）：
 *   projects/<projectId>/
 *     project.json       项目元数据与素材版本策略
 *     stage.json         统一时间轴 / 舞台（ProjectStage）
 *     materials.json     项目素材清单（MaterialsManifest，同步索引）
 *     scripts/original.txt + draft.json + matches.json
 *     audio/assets.json + audio/<id>.wav
 *     snapshots/<snapshotId>/snapshot.json
 *     renders/...
 */
export class ProjectStore {
  readonly projectsDir: string;

  constructor(dataDir: string) {
    this.projectsDir = path.join(dataDir, 'projects');
    mkdirSync(this.projectsDir, { recursive: true });
  }

  dirOf(projectId: string): string {
    assertProjectId(projectId);
    return resolveProjectDir(this.projectsDir, projectId);
  }

  requireDir(projectId: string): string {
    const dir = this.dirOf(projectId);
    if (!existsSync(path.join(dir, 'project.json'))) {
      throw errors.projectNotFound('项目不存在或已被删除。');
    }
    return dir;
  }

  listProjectIds(): string[] {
    if (!existsSync(this.projectsDir)) return [];
    return readdirSync(this.projectsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(this.projectsDir, entry.name, 'project.json')))
      .map((entry) => entry.name)
      .filter((name) => z.string().uuid().safeParse(name).success)
      .sort();
  }

  listProjects(): Project[] {
    return this.listProjectIds().map((id) => this.readProject(id));
  }

  readProject(projectId: string): Project {
    const file = path.join(this.requireDir(projectId), 'project.json');
    return this.parseJson(file, projectSchema, '项目文件');
  }

  writeProject(project: Project): Project {
    const parsed = projectSchema.parse(project);
    const dir = this.dirOf(parsed.id);
    mkdirSync(dir, { recursive: true });
    atomicWriteJson(path.join(dir, 'project.json'), parsed);
    return parsed;
  }

  createProjectFiles(project: Project): Project {
    const dir = this.dirOf(project.id);
    mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    mkdirSync(path.join(dir, 'audio'), { recursive: true });
    mkdirSync(path.join(dir, 'renders'), { recursive: true });
    mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    this.writeProject(project);
    this.writeStage(project.id, createEmptyStage());
    return project;
  }

  deleteProject(projectId: string): void {
    const dir = this.requireDir(projectId);
    rmSync(dir, { recursive: true, force: true });
  }

  readStage(projectId: string): ProjectStage {
    const file = path.join(this.requireDir(projectId), 'stage.json');
    if (!existsSync(file)) return createEmptyStage();
    return this.parseJson(file, projectStageSchema, '舞台数据');
  }

  writeStage(projectId: string, stage: ProjectStage): ProjectStage {
    const parsed = projectStageSchema.parse(stage);
    const dir = this.requireDir(projectId);
    atomicWriteJson(path.join(dir, 'stage.json'), parsed);
    return parsed;
  }

  readMaterials(projectId: string): MaterialsManifest | null {
    const file = path.join(this.requireDir(projectId), 'materials.json');
    if (!existsSync(file)) return null;
    const manifest = this.parseJson(file, materialsManifestSchema, '项目素材清单');
    return manifest.projectId === projectId ? manifest : null;
  }

  writeMaterials(manifest: MaterialsManifest): void {
    const parsed = materialsManifestSchema.parse(manifest);
    const dir = this.requireDir(parsed.projectId);
    atomicWriteJson(path.join(dir, 'materials.json'), parsed);
  }

  readAudio(projectId: string): AudioAssetFile {
    const file = path.join(this.requireDir(projectId), 'audio', 'assets.json');
    if (!existsSync(file)) return audioAssetFileSchema.parse({ version: 0, assets: [] });
    try {
      return audioAssetFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    } catch (cause) {
      throw errors.io('音频资产索引校验失败，文件可能已损坏。', cause);
    }
  }

  writeAudio(projectId: string, file: AudioAssetFile): AudioAssetFile {
    const parsed = audioAssetFileSchema.parse(file);
    const dir = this.requireDir(projectId);
    mkdirSync(path.join(dir, 'audio'), { recursive: true });
    atomicWriteJson(path.join(dir, 'audio', 'assets.json'), parsed);
    return parsed;
  }

  readScriptOriginal(projectId: string): string | null {
    const file = path.join(this.requireDir(projectId), 'scripts', 'original.txt');
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  }

  writeScriptOriginal(projectId: string, text: string): void {
    const dir = path.join(this.requireDir(projectId), 'scripts');
    mkdirSync(dir, { recursive: true });
    atomicWriteRaw(path.join(dir, 'original.txt'), text);
  }

  readScriptDraft(projectId: string): ScriptDraft | null {
    const file = path.join(this.requireDir(projectId), 'scripts', 'draft.json');
    if (!existsSync(file)) return null;
    return this.parseJson(file, scriptDraftSchema, '剧本解析草稿');
  }

  writeScriptDraft(projectId: string, draft: ScriptDraft | null): void {
    const dir = path.join(this.requireDir(projectId), 'scripts');
    if (draft === null) {
      rmSync(path.join(dir, 'draft.json'), { force: true });
      return;
    }
    mkdirSync(dir, { recursive: true });
    atomicWriteJson(path.join(dir, 'draft.json'), scriptDraftSchema.parse(draft));
  }

  readScriptMatches(projectId: string): ScriptMatches | null {
    const file = path.join(this.requireDir(projectId), 'scripts', 'matches.json');
    if (!existsSync(file)) return null;
    return this.parseJson(file, scriptMatchesSchema, '剧本匹配结果');
  }

  writeScriptMatches(projectId: string, matches: ScriptMatches | null): void {
    const dir = path.join(this.requireDir(projectId), 'scripts');
    if (matches === null) {
      rmSync(path.join(dir, 'matches.json'), { force: true });
      return;
    }
    mkdirSync(dir, { recursive: true });
    atomicWriteJson(path.join(dir, 'matches.json'), scriptMatchesSchema.parse(matches));
  }

  private parseJson<S extends z.ZodTypeAny>(file: string, schema: S, label: string): z.output<S> {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch (cause) {
      throw errors.io(`${label}无法读取，文件可能已损坏。`, cause);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw errors.io(`${label}校验失败：${issue ? issue.message : '结构不合法'}`, parsed.error);
    }
    return parsed.data;
  }
}
