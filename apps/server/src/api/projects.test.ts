import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CharacterAsset,
  MaterialItem,
  MaterialsManifest,
  Project,
  ProjectStage,
  PropAsset,
  SceneAsset,
} from '@animation/shared';
import {
  api,
  createCharacterFixture,
  createGroup,
  createProject,
  createPropFixture,
  createTestContext,
  errorOf,
  getAssetDetail,
  linkGroup,
  publishAsset,
  saveDescriptor,
  type TestContext,
} from '../test/support';

interface ResolvedResponse {
  project: Project;
  stage: ProjectStage;
  materials: MaterialsManifest;
  characters: Record<string, CharacterAsset>;
  scenes: Record<string, SceneAsset>;
  props: Record<string, PropAsset>;
  versions: Record<string, { versionNumber: number; versionId: string; contentHash: string }>;
  files: Record<string, string[]>;
  issues: Array<{ code: string; severity: string; message: string; assetId?: string }>;
}

interface AvailabilityResponse {
  projectId: string;
  issues: Array<{ code: string; severity: string; message: string; assetId?: string }>;
  materials: MaterialItem[];
  resolvedVersions: Array<{ assetId: string; kind: string; versionNumber: number; versionId: string }>;
  projectDurationFrames: number;
}

function stageWithCharacter(characterId: string, name: string): ProjectStage {
  return {
    version: 1,
    activeSceneId: 'scene-1',
    scenes: [
      {
        sceneId: 'scene-1',
        name: '客厅',
        backgroundAssetId: null,
        objects: [],
        characters: [
          {
            characterInstanceId: 'ci-1',
            characterId,
            name,
            defaultAnimationMode: 'image',
            x: 180,
            y: 1650,
            scale: 1,
            rotation: 0,
            depth: 0,
            flipX: false,
            zIndex: 20,
            visible: true,
          },
        ],
        clips: [],
        interactions: [],
        transition: null,
      },
    ],
  };
}

describe('项目、素材清单与版本解析 API', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('项目 CRUD、默认值与参数校验', async () => {
    const created = await createProject(ctx.app, '我的项目');
    expect(created.name).toBe('我的项目');
    expect(created.fps).toBe(30);
    expect(created.width).toBe(1080);
    expect(created.height).toBe(1920);
    expect(created.aspectRatio).toBe('9:16');
    expect(created.language).toBe('zh');
    expect(created.assetVersionPolicy).toBe('fixed');
    expect(created.fixedVersions).toEqual({});
    expect(created.linkedGroupIds).toEqual([]);

    const list = await api<{ projects: Project[] }>(ctx.app, 'GET', '/api/projects');
    expect(list.status).toBe(200);
    expect(list.body.projects.map((item) => item.id)).toEqual([created.id]);

    const fetched = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${created.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.project.name).toBe('我的项目');

    const patched = await api<{ project: Project }>(ctx.app, 'PATCH', `/api/projects/${created.id}`, {
      name: '改名项目',
      language: 'th',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.project.name).toBe('改名项目');
    expect(patched.body.project.language).toBe('th');

    const emptyPatch = await api(ctx.app, 'PATCH', `/api/projects/${created.id}`, {});
    expect(emptyPatch.status).toBe(400);
    const badLanguage = await api(ctx.app, 'PATCH', `/api/projects/${created.id}`, { language: 'fr' });
    expect(badLanguage.status).toBe(400);
    const badCreate = await api(ctx.app, 'POST', '/api/projects', { name: '   ' });
    expect(badCreate.status).toBe(400);
    expect(errorOf(badCreate.body).code).toBe('VALIDATION_ERROR');

    const missing = await api(ctx.app, 'GET', `/api/projects/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(errorOf(missing.body).code).toBe('PROJECT_NOT_FOUND');
    const badId = await api(ctx.app, 'GET', '/api/projects/not-a-uuid');
    expect(badId.status).toBe(400);
    expect(errorOf(badId.body).code).toBe('VALIDATION_ERROR');

    const removed = await api(ctx.app, 'DELETE', `/api/projects/${created.id}`);
    expect(removed.status).toBe(204);
    const afterRemove = await api(ctx.app, 'GET', `/api/projects/${created.id}`);
    expect(afterRemove.status).toBe(404);
    const listAfter = await api<{ projects: Project[] }>(ctx.app, 'GET', '/api/projects');
    expect(listAfter.body.projects).toHaveLength(0);
  });

  it('关联素材组自动同步素材清单：未发布为 needs_review，发布后自动可用并固定版本，手动停用不被同步覆盖', async () => {
    const group = await createGroup(ctx.app, '项目素材组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明', { publish: false });
    const prop = await createPropFixture(ctx.app, group.groupId, '椅子');
    const project = await createProject(ctx.app, '同步项目');

    const linked = await linkGroup(ctx.app, project.id, group.groupId);
    expect(linked.linkedGroupIds).toEqual([group.groupId]);
    const again = await linkGroup(ctx.app, project.id, group.groupId);
    expect(again.linkedGroupIds).toEqual([group.groupId]);

    const first = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    expect(first.status).toBe(200);
    expect(first.body.data.projectId).toBe(project.id);
    const items = first.body.data.items;
    expect(items).toHaveLength(2);
    const charItem = items.find((item) => item.assetId === character.assetId)!;
    const propItem = items.find((item) => item.assetId === prop.assetId)!;
    expect(charItem.kind).toBe('character');
    expect(charItem.status).toBe('needs_review');
    expect(charItem.note).toBe('素材尚未发布，发布后自动可用。');
    expect(charItem.enabled).toBe(true);
    expect(charItem.disabledByUser).toBe(false);
    expect(propItem.kind).toBe('prop');
    expect(propItem.status).toBe('ok');
    expect(propItem.note).toBe('');

    // 幂等：连续同步不会重写 syncedAt。
    const second = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    expect(second.body.data.syncedAt).toBe(first.body.data.syncedAt);

    // fixed 策略：已发布且启用的道具自动固定 v1，未发布的人物不固定。
    const projectAfterLink = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectAfterLink.body.project.fixedVersions[prop.assetId]).toBe(1);
    expect(projectAfterLink.body.project.fixedVersions[character.assetId]).toBeUndefined();

    // 发布人物后通过变更钩子自动同步为可用并固定 v1。
    await publishAsset(ctx.app, character.assetId, '发布 v1');
    const afterPublish = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    const publishedChar = afterPublish.body.data.items.find((item) => item.assetId === character.assetId)!;
    expect(publishedChar.status).toBe('ok');
    expect(publishedChar.note).toBe('');
    const projectAfterPublish = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectAfterPublish.body.project.fixedVersions[character.assetId]).toBe(1);

    // 手动停用道具：解除固定并标记 disabledByUser。
    const disabled = await api<{ data: MaterialsManifest }>(ctx.app, 'PATCH', `/api/projects/${project.id}/materials/${prop.assetId}`, {
      enabled: false,
    });
    expect(disabled.status).toBe(200);
    const disabledProp = disabled.body.data.items.find((item) => item.assetId === prop.assetId)!;
    expect(disabledProp.enabled).toBe(false);
    expect(disabledProp.disabledByUser).toBe(true);
    const projectAfterDisable = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectAfterDisable.body.project.fixedVersions[prop.assetId]).toBeUndefined();

    // 人物发布 v2 触发素材清单同步，但手动停用的道具必须保持停用、也不重新固定。
    const detail = await getAssetDetail(ctx.app, character.assetId);
    const edited = structuredClone(detail.descriptor) as CharacterAsset;
    edited.image!.poses[0]!.name = '站立 v2';
    await saveDescriptor(ctx.app, character.assetId, edited);
    await publishAsset(ctx.app, character.assetId, '发布 v2');
    const afterRepublish = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    const stillDisabled = afterRepublish.body.data.items.find((item) => item.assetId === prop.assetId)!;
    expect(stillDisabled.enabled).toBe(false);
    expect(stillDisabled.disabledByUser).toBe(true);
    const projectAfterRepublish = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectAfterRepublish.body.project.fixedVersions[prop.assetId]).toBeUndefined();
    expect(projectAfterRepublish.body.project.fixedVersions[character.assetId]).toBe(1);

    // 重新启用道具：disabledByUser 清除，fixed 策略下重新固定到当前版本 v1。
    const reenabled = await api<{ data: MaterialsManifest }>(ctx.app, 'PATCH', `/api/projects/${project.id}/materials/${prop.assetId}`, {
      enabled: true,
    });
    const enabledProp = reenabled.body.data.items.find((item) => item.assetId === prop.assetId)!;
    expect(enabledProp.enabled).toBe(true);
    expect(enabledProp.disabledByUser).toBe(false);
    const projectAfterEnable = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectAfterEnable.body.project.fixedVersions[prop.assetId]).toBe(1);

    const unknown = await api(ctx.app, 'PATCH', `/api/projects/${project.id}/materials/asset-unknown`, { enabled: true });
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown.body).message).toBe('项目素材清单中不存在该素材。');
  });

  it('fixed 与 latest 版本解析、策略切换原子固定以及未发布素材阻断切换', async () => {
    const group = await createGroup(ctx.app, '版本组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const project = await createProject(ctx.app, '版本项目');
    await linkGroup(ctx.app, project.id, group.groupId);

    const pinned = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(pinned.body.project.fixedVersions[character.assetId]).toBe(1);

    const detail = await getAssetDetail(ctx.app, character.assetId);
    const edited = structuredClone(detail.descriptor) as CharacterAsset;
    edited.image!.poses[0]!.name = '站立 v2';
    edited.rig!.bones[0]!.name = '根骨骼 v2';
    await saveDescriptor(ctx.app, character.assetId, edited);
    await publishAsset(ctx.app, character.assetId, '发布 v2');

    // fixed 仍解析到 v1 描述符。
    const resolvedFixed = await api<{ data: ResolvedResponse }>(ctx.app, 'GET', `/api/projects/${project.id}/resolved`);
    expect(resolvedFixed.status).toBe(200);
    expect(resolvedFixed.body.data.versions[character.assetId]?.versionNumber).toBe(1);
    expect(resolvedFixed.body.data.characters[character.assetId]?.image?.poses[0]?.name).toBe('站立');
    expect(resolvedFixed.body.data.characters[character.assetId]?.rig?.bones[0]?.name).toBe('根骨骼');
    expect(resolvedFixed.body.data.issues).toEqual([]);
    expect(resolvedFixed.body.data.files[character.assetId]).toContain(character.files.standing);

    // 项目素材文件路由读取的是固定版本 v1 的内容，且禁用缓存。
    const relPath = character.files.standing.replace(/^files\//, '');
    const projectFile = await api(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/assets/${character.assetId}/files/${relPath}`,
    );
    expect(projectFile.status).toBe(200);
    expect(String(projectFile.headers['content-type'])).toContain('image/svg+xml');
    expect(String(projectFile.headers['cache-control'])).toBe('no-store');
    expect(projectFile.raw.toString('utf8')).toContain('<svg');

    const unknownAssetFile = await api(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/assets/asset-unknown/files/${relPath}`,
    );
    expect(unknownAssetFile.status).toBe(409);
    expect(errorOf(unknownAssetFile.body).code).toBe('VERSION_UNRESOLVED');
    expect(errorOf(unknownAssetFile.body).message).toBe('素材在当前项目中未解析到已发布版本。');

    // 切到 latest：解析到 v2。
    const toLatest = await api<{ project: Project }>(ctx.app, 'PATCH', `/api/projects/${project.id}`, {
      assetVersionPolicy: 'latest',
    });
    expect(toLatest.status).toBe(200);
    expect(toLatest.body.project.assetVersionPolicy).toBe('latest');
    const resolvedLatest = await api<{ data: ResolvedResponse }>(ctx.app, 'GET', `/api/projects/${project.id}/resolved`);
    expect(resolvedLatest.body.data.versions[character.assetId]?.versionNumber).toBe(2);
    expect(resolvedLatest.body.data.characters[character.assetId]?.image?.poses[0]?.name).toBe('站立 v2');
    expect(resolvedLatest.body.data.characters[character.assetId]?.rig?.bones[0]?.name).toBe('根骨骼 v2');

    // 新加入一个未发布人物：latest 下清单为 needs_review，切回 fixed 必须被阻断且策略保持不变。
    const draft = await createCharacterFixture(ctx.app, group.groupId, '未发布人物', { publish: false });
    const toFixedBlocked = await api(ctx.app, 'PATCH', `/api/projects/${project.id}`, {
      assetVersionPolicy: 'fixed',
    });
    expect(toFixedBlocked.status).toBe(409);
    expect(errorOf(toFixedBlocked.body).code).toBe('VERSION_UNRESOLVED');
    expect(errorOf(toFixedBlocked.body).message.startsWith('无法切换到固定版本：')).toBe(true);
    expect(errorOf(toFixedBlocked.body).message).toContain('未发布人物');
    const projectStillLatest = await api<{ project: Project }>(ctx.app, 'GET', `/api/projects/${project.id}`);
    expect(projectStillLatest.body.project.assetVersionPolicy).toBe('latest');

    const availability = await api<{ data: AvailabilityResponse }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/availability`,
    );
    expect(availability.status).toBe(200);
    expect(availability.body.data.projectId).toBe(project.id);
    const unpublishedIssue = availability.body.data.issues.find((issue) => issue.code === 'material_unpublished');
    expect(unpublishedIssue).toBeDefined();
    expect(unpublishedIssue?.assetId).toBe(draft.assetId);
    expect(unpublishedIssue?.severity).toBe('error');
    expect(unpublishedIssue?.message).toBe('素材「未发布人物」尚未发布，发布后才能在项目中使用。');
    expect(availability.body.data.materials.find((item) => item.assetId === draft.assetId)?.status).toBe('needs_review');

    // 停用未发布人物后切回 fixed：只固定已发布的启用素材到当前最新版本 v2。
    const disableDraft = await api(ctx.app, 'PATCH', `/api/projects/${project.id}/materials/${draft.assetId}`, {
      enabled: false,
    });
    expect(disableDraft.status).toBe(200);
    const toFixed = await api<{ project: Project }>(ctx.app, 'PATCH', `/api/projects/${project.id}`, {
      assetVersionPolicy: 'fixed',
    });
    expect(toFixed.status).toBe(200);
    expect(toFixed.body.project.assetVersionPolicy).toBe('fixed');
    expect(toFixed.body.project.fixedVersions).toEqual({ [character.assetId]: 2 });

    const availabilityAfter = await api<{ data: AvailabilityResponse }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/availability`,
    );
    expect(availabilityAfter.body.data.issues).toEqual([]);
    expect(availabilityAfter.body.data.resolvedVersions).toEqual([
      expect.objectContaining({ assetId: character.assetId, kind: 'character', versionNumber: 2 }),
    ]);
    expect(availabilityAfter.body.data.projectDurationFrames).toBe(0);
  });

  it('解除素材组关联后：仍被舞台引用或已固定的素材保留为 missing，重新关联恢复', async () => {
    const group = await createGroup(ctx.app, '关联组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const prop = await createPropFixture(ctx.app, group.groupId, '椅子');
    const project = await createProject(ctx.app, '引用项目');
    await linkGroup(ctx.app, project.id, group.groupId);

    const stage = stageWithCharacter(character.assetId, '小明');
    const savedStage = await api<{ data: ProjectStage }>(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, stage);
    expect(savedStage.status).toBe(200);
    expect(savedStage.body.data.scenes[0]?.characters[0]?.characterId).toBe(character.assetId);

    const unlinked = await api<{ project: Project }>(
      ctx.app,
      'DELETE',
      `/api/projects/${project.id}/groups/${group.groupId}`,
    );
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.project.linkedGroupIds).toEqual([]);

    const materials = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    expect(materials.body.data.items).toHaveLength(2);
    const charItem = materials.body.data.items.find((item) => item.assetId === character.assetId)!;
    const propItem = materials.body.data.items.find((item) => item.assetId === prop.assetId)!;
    expect(charItem.status).toBe('missing');
    expect(charItem.enabled).toBe(true);
    expect(charItem.note).toBe('素材已不在关联素材组中，但项目仍在使用，请重新关联素材组或替换素材。');
    expect(propItem.status).toBe('missing');
    expect(propItem.note).toBe('素材已不在关联素材组中，仅保留固定版本记录。');

    // 重新关联后恢复 ok。
    await linkGroup(ctx.app, project.id, group.groupId);
    const restored = await api<{ data: MaterialsManifest }>(ctx.app, 'GET', `/api/projects/${project.id}/materials`);
    for (const item of restored.body.data.items) {
      expect(item.status).toBe('ok');
      expect(item.note).toBe('');
    }

    const availability = await api<{ data: AvailabilityResponse }>(
      ctx.app,
      'GET',
      `/api/projects/${project.id}/availability`,
    );
    expect(availability.body.data.issues).toEqual([]);
    expect(availability.body.data.resolvedVersions.map((item) => item.assetId).sort()).toEqual(
      [character.assetId, prop.assetId].sort(),
    );
  });

  it('舞台读写：空项目默认舞台、非法舞台被拒绝、activeSceneId 失效时自动修正', async () => {
    const project = await createProject(ctx.app, '舞台项目');
    const empty = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual({ version: 1, activeSceneId: null, scenes: [] });

    const invalid = await api(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, {
      version: 1,
      activeSceneId: null,
      scenes: 'broken',
    });
    expect(invalid.status).toBe(400);
    expect(errorOf(invalid.body).code).toBe('VALIDATION_ERROR');
    expect(errorOf(invalid.body).message.startsWith('舞台数据不合法')).toBe(true);

    const duplicate = await api(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, {
      version: 1,
      activeSceneId: null,
      scenes: [
        { sceneId: 'scene-1', name: 'A', backgroundAssetId: null, objects: [], characters: [], clips: [], interactions: [], transition: null },
        { sceneId: 'scene-1', name: 'B', backgroundAssetId: null, objects: [], characters: [], clips: [], interactions: [], transition: null },
      ],
    });
    expect(duplicate.status).toBe(400);

    // 保存一个引用不存在 activeSceneId 的舞台：应回退到第一个场景。
    const withStaleActive = await api<{ data: ProjectStage }>(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, {
      version: 1,
      activeSceneId: 'scene-missing',
      scenes: [
        { sceneId: 'scene-1', name: '第一场', objects: [], characters: [], clips: [], interactions: [] },
        { sceneId: 'scene-2', name: '第二场', objects: [], characters: [], clips: [], interactions: [] },
      ],
    });
    expect(withStaleActive.status).toBe(200);
    expect(withStaleActive.body.data.activeSceneId).toBe('scene-1');
    expect(withStaleActive.body.data.scenes[0]?.backgroundAssetId).toBeNull();
    expect(withStaleActive.body.data.scenes[0]?.transition).toBeNull();

    const reread = await api<{ data: ProjectStage }>(ctx.app, 'GET', `/api/projects/${project.id}/stage`);
    expect(reread.body.data.scenes.map((scene) => scene.name)).toEqual(['第一场', '第二场']);
  });
});
