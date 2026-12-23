import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssetGroupSummary, AssetRecord, CharacterAsset, PropAsset } from '@animation/shared';
import {
  api,
  createAsset,
  createCharacterFixture,
  createGroup,
  createProject,
  createPropFixture,
  createSceneFixture,
  createTestContext,
  errorOf,
  getAssetDetail,
  linkGroup,
  publishAsset,
  saveDescriptor,
  uploadFile,
  type TestContext,
} from '../test/support';

interface GroupCopyResponse {
  group: AssetGroupSummary;
}

interface ZipExportResponse {
  data: {
    filename: string;
    base64: string;
    summary: {
      formatVersion: string;
      groupName: string;
      assetCount: number;
      fileCount: number;
      kinds: { character: number; scene: number; prop: number };
    };
  };
}

interface ZipImportResponse {
  data: {
    group: AssetGroupSummary;
    assets: Array<{ assetId: string; kind: string; name: string }>;
  };
}

function versionManifest(dataDir: string, assetId: string, version: number): {
  versionNumber: number;
  descriptor: CharacterAsset | PropAsset | Record<string, unknown>;
} {
  const file = path.join(dataDir, 'versions', assetId, `v${version}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as {
    versionNumber: number;
    descriptor: CharacterAsset | PropAsset | Record<string, unknown>;
  };
}

describe('素材库 API', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('素材组 CRUD 与删除冲突（组内有素材 / 项目已关联）', async () => {
    const created = await createGroup(ctx.app, '第一组', '描述');
    expect(created.name).toBe('第一组');
    expect(created.assetCount).toBe(0);

    const emptyName = await api(ctx.app, 'POST', '/api/library/groups', { name: '   ' });
    expect(emptyName.status).toBe(400);
    expect(errorOf(emptyName.body).code).toBe('VALIDATION_ERROR');

    const renamed = await api<{ group: AssetGroupSummary }>(
      ctx.app,
      'PATCH',
      `/api/library/groups/${created.groupId}`,
      { name: '改名组', description: '新描述' },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.group.name).toBe('改名组');
    expect(renamed.body.group.description).toBe('新描述');

    const list = await api<{ groups: AssetGroupSummary[] }>(ctx.app, 'GET', '/api/library/groups');
    expect(list.body.groups.map((item) => item.groupId)).toEqual([created.groupId]);

    const asset = await createAsset(ctx.app, 'prop', '椅子', created.groupId);
    const blockedByAsset = await api(ctx.app, 'DELETE', `/api/library/groups/${created.groupId}`);
    expect(blockedByAsset.status).toBe(409);
    expect(errorOf(blockedByAsset.body).code).toBe('CONFLICT');
    expect(errorOf(blockedByAsset.body).message).toContain('仍有 1 个素材');

    const removed = await api(ctx.app, 'DELETE', `/api/library/assets/${asset.record.assetId}`);
    expect(removed.status).toBe(204);

    const project = await createProject(ctx.app, '关联项目');
    await linkGroup(ctx.app, project.id, created.groupId);
    const blockedByProject = await api(ctx.app, 'DELETE', `/api/library/groups/${created.groupId}`);
    expect(blockedByProject.status).toBe(409);
    expect(errorOf(blockedByProject.body).code).toBe('CONFLICT');
    expect(errorOf(blockedByProject.body).message).toContain('关联项目');

    await api(ctx.app, 'DELETE', `/api/projects/${project.id}/groups/${created.groupId}`);
    const deleted = await api(ctx.app, 'DELETE', `/api/library/groups/${created.groupId}`);
    expect(deleted.status).toBe(204);
    const after = await api<{ groups: AssetGroupSummary[] }>(ctx.app, 'GET', '/api/library/groups');
    expect(after.body.groups).toHaveLength(0);
  });

  it('人物双模式描述符：发布、未变化不重复出版本、修改后出版本 2 且 v1 不可变', async () => {
    const group = await createGroup(ctx.app, '人物组');
    const fixture = await createCharacterFixture(ctx.app, group.groupId, '小明', { publish: false });
    const { assetId } = fixture;

    const beforePublish = await getAssetDetail(ctx.app, assetId);
    expect(beforePublish.record.currentVersion).toBe(0);
    expect(beforePublish.published).toBe(false);
    expect(beforePublish.draftFiles.length).toBe(8);
    const draftCharacter = beforePublish.descriptor as CharacterAsset;
    const image = draftCharacter.image;
    const rig = draftCharacter.rig;
    expect(image?.poses.map((pose) => pose.poseId)).toEqual(['standing', 'sitting']);
    expect(image?.sequences[0]?.sequenceId).toBe('walk');
    expect(image?.adaptations[0]?.adaptationId).toBe('sit-image');
    expect(rig?.bones.map((bone) => bone.boneId)).toEqual(['root', 'arm']);
    expect(rig?.layers.map((layer) => layer.layerId)).toEqual(['layer-body', 'layer-arm']);
    expect(rig?.motions[0]?.motionId).toBe('wave');

    const v1 = await publishAsset(ctx.app, assetId, '首次发布');
    expect(v1.unchanged).toBe(false);
    expect(v1.record.currentVersion).toBe(1);
    expect(v1.record.versions).toHaveLength(1);
    expect(v1.record.versions[0]?.note).toBe('首次发布');

    const publishedDetail = await getAssetDetail(ctx.app, assetId);
    expect(publishedDetail.published).toBe(true);

    const repeat = await publishAsset(ctx.app, assetId, '再次发布');
    expect(repeat.unchanged).toBe(true);
    expect(repeat.record.currentVersion).toBe(1);
    expect(repeat.record.versions).toHaveLength(1);

    // 只改图片侧姿态名与骨骼侧骨骼名，再发布 v2；rig 与 image 都完整保留。
    const edited = structuredClone(fixture.descriptor);
    edited.image!.poses[0]!.name = '站立（改）';
    edited.rig!.bones[0]!.name = '根骨骼改';
    const saved = await saveDescriptor(ctx.app, assetId, edited);
    expect(saved.published).toBe(false);
    expect(saved.record.currentVersion).toBe(1);
    const v2 = await publishAsset(ctx.app, assetId, '第二次发布');
    expect(v2.unchanged).toBe(false);
    expect(v2.record.currentVersion).toBe(2);
    expect(v2.record.versions.map((item) => item.versionNumber)).toEqual([1, 2]);

    const v1Manifest = versionManifest(ctx.dataDir, assetId, 1);
    const v1Descriptor = v1Manifest.descriptor as CharacterAsset;
    expect(v1Descriptor.image?.poses[0]?.name).toBe('站立');
    expect(v1Descriptor.rig?.bones[0]?.name).toBe('根骨骼');
    expect(v1Descriptor.rig?.layers).toHaveLength(2);

    const v2Manifest = versionManifest(ctx.dataDir, assetId, 2);
    const v2Descriptor = v2Manifest.descriptor as CharacterAsset;
    expect(v2Descriptor.image?.poses[0]?.name).toBe('站立（改）');
    expect(v2Descriptor.rig?.bones[0]?.name).toBe('根骨骼改');
    expect(v2Descriptor.rig?.motions[0]?.motionId).toBe('wave');
    expect(v2Descriptor.image?.sequences[0]?.sequenceId).toBe('walk');

    // 草稿文件与版本文件路由：内容一致、缓存头区分。
    const relPath = fixture.files.standing.replace(/^files\//, '');
    const draftFile = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/files/${relPath}`);
    expect(draftFile.status).toBe(200);
    expect(String(draftFile.headers['content-type'])).toContain('image/svg+xml');
    expect(draftFile.raw.toString('utf8')).toContain('<svg');

    const v1File = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/versions/1/files/${relPath}`);
    expect(v1File.status).toBe(200);
    expect(String(v1File.headers['cache-control'])).toContain('immutable');
    expect(v1File.raw.equals(draftFile.raw)).toBe(true);

    const v2File = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/versions/2/files/${relPath}`);
    expect(v2File.status).toBe(200);
    expect(v2File.raw.equals(draftFile.raw)).toBe(true);

    const missingVersion = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/versions/9/files/${relPath}`);
    expect(missingVersion.status).toBe(404);
    const missingFile = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/versions/1/files/files-nope.svg`);
    expect(missingFile.status).toBe(404);
    const badVersion = await api(ctx.app, 'GET', `/api/library/assets/${assetId}/versions/abc/files/${relPath}`);
    expect(badVersion.status).toBe(400);

    // 保存引用未上传文件的描述符必须被拒绝。
    const badDescriptor = structuredClone(edited);
    badDescriptor.cover = 'files/not-uploaded.svg';
    const badSave = await api(ctx.app, 'PUT', `/api/library/assets/${assetId}/descriptor`, {
      descriptor: badDescriptor,
    });
    expect(badSave.status).toBe(400);
    expect(errorOf(badSave.body).message).toContain('描述符引用了尚未上传的文件');

    // 无任何图片文件的空素材不能发布。
    const empty = await createAsset(ctx.app, 'character', '空人物', group.groupId);
    const emptyPublish = await api(ctx.app, 'POST', `/api/library/assets/${empty.record.assetId}/publish`, {});
    expect(emptyPublish.status).toBe(400);
    expect(errorOf(emptyPublish.body).message).toContain('无法发布');
  });

  it('复制素材组会重建人物双模式、道具锚点的全部稳定 ID，已完成发布的素材复制为 v1', async () => {
    const group = await createGroup(ctx.app, '源组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const prop = await createPropFixture(ctx.app, group.groupId, '椅子');
    const scene = await createSceneFixture(ctx.app, group.groupId, '客厅');

    const copied = await api<GroupCopyResponse>(
      ctx.app,
      'POST',
      `/api/library/groups/${group.groupId}/copy`,
      { name: '副本组' },
    );
    expect(copied.status).toBe(201);
    const copyGroup = copied.body.group;
    expect(copyGroup.groupId).not.toBe(group.groupId);
    expect(copyGroup.name).toBe('副本组');
    expect(copyGroup.assetCount).toBe(3);

    const originalAssets = await api<{ assets: AssetRecord[] }>(
      ctx.app,
      'GET',
      `/api/library/assets?groupId=${group.groupId}`,
    );
    const copiedAssets = await api<{ assets: AssetRecord[] }>(
      ctx.app,
      'GET',
      `/api/library/assets?groupId=${copyGroup.groupId}`,
    );
    expect(originalAssets.body.assets).toHaveLength(3);
    expect(copiedAssets.body.assets).toHaveLength(3);
    const originalIds = new Set(originalAssets.body.assets.map((asset) => asset.assetId));
    for (const record of copiedAssets.body.assets) {
      expect(originalIds.has(record.assetId)).toBe(false);
      expect(record.currentVersion).toBe(1);
      expect(record.versions).toHaveLength(1);
    }

    const copiedCharacterRecord = copiedAssets.body.assets.find((asset) => asset.kind === 'character');
    expect(copiedCharacterRecord).toBeDefined();
    const copiedCharacter = await getAssetDetail(ctx.app, copiedCharacterRecord!.assetId);
    expect(copiedCharacter.published).toBe(true);
    const descriptor = copiedCharacter.descriptor as CharacterAsset;
    expect(descriptor.assetId).toBe(copiedCharacterRecord!.assetId);
    expect(descriptor.groupId).toBe(copyGroup.groupId);
    const image = descriptor.image!;
    expect(image.poses.map((pose) => pose.poseId)).toEqual(['pose-1', 'pose-2']);
    expect(image.defaultPoseId).toBe('pose-1');
    expect(image.sequences.map((sequence) => sequence.sequenceId)).toEqual(['seq-1']);
    expect(image.sequences[0]?.defaultPoseId).toBe('pose-1');
    expect(image.sequences[0]?.endPoseId).toBe('pose-1');
    expect(image.adaptations.map((item) => item.adaptationId)).toEqual(['adp-1']);
    expect(image.adaptations[0]?.poseId).toBe('pose-2');
    const rig = descriptor.rig!;
    expect(rig.bones.map((bone) => bone.boneId)).toEqual(['bone-1', 'bone-2']);
    expect(rig.bones[1]?.parentId).toBe('bone-1');
    expect(rig.layers.map((layer) => layer.layerId)).toEqual(['layer-1', 'layer-2']);
    expect(rig.layers[0]?.boneId).toBe('bone-1');
    expect(rig.layers[1]?.boneId).toBe('bone-2');
    expect(rig.poses.map((pose) => pose.poseId)).toEqual(['pose-1']);
    expect(rig.defaultPoseId).toBe('pose-1');
    expect(rig.poses[0]?.overrides[0]?.boneId).toBe('bone-2');
    expect(rig.poses[0]?.layerVisibility).toEqual({ 'layer-1': true, 'layer-2': true });
    expect(rig.motions.map((motion) => motion.motionId)).toEqual(['motion-1']);
    expect(rig.motions[0]?.startPoseId).toBe('pose-1');
    expect(rig.motions[0]?.endPoseId).toBe('pose-1');
    expect(rig.motions[0]?.keyframes.map((frame) => frame.targetId)).toEqual(['bone-2', 'bone-2', 'layer-2']);
    expect(rig.adaptations.map((item) => item.adaptationId)).toEqual(['adp-1']);
    expect(rig.adaptations[0]?.poseId).toBe('pose-1');
    // 文件路径保持哈希命名且在新素材目录下可读。
    const relPath = fixtureRel(image.poses[0]!.image);
    const copiedFile = await api(
      ctx.app,
      'GET',
      `/api/library/assets/${copiedCharacterRecord!.assetId}/versions/1/files/${relPath}`,
    );
    expect(copiedFile.status).toBe(200);

    const copiedPropRecord = copiedAssets.body.assets.find((asset) => asset.kind === 'prop');
    const copiedProp = await getAssetDetail(ctx.app, copiedPropRecord!.assetId);
    expect((copiedProp.descriptor as PropAsset).anchors.map((anchor) => anchor.anchorId)).toEqual(['anchor-1']);
    const copiedSceneRecord = copiedAssets.body.assets.find((asset) => asset.kind === 'scene');
    expect(copiedSceneRecord?.name).toBe(scene.name);
    expect(prop.assetId).not.toBe(copiedPropRecord!.assetId);
    expect(character.assetId).not.toBe(copiedCharacterRecord!.assetId);
  });

  it('素材组 ZIP 导出导入往返：校验哈希、导入为新组、稳定 ID 重建、篡改与垃圾包回滚', async () => {
    const group = await createGroup(ctx.app, '迁移组', '用于 ZIP 往返');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const prop = await createPropFixture(ctx.app, group.groupId, '椅子');
    // 仅保存工作副本未发布：导出取工作副本内容，导入后自动发布为 v1。
    const draftScene = await createSceneFixture(ctx.app, group.groupId, '客厅', { publish: false });

    const exported = await api<ZipExportResponse>(
      ctx.app,
      'GET',
      `/api/library/groups/${group.groupId}/export`,
    );
    expect(exported.status).toBe(200);
    const transfer = exported.body.data;
    expect(transfer.filename).toContain('.animation-group.zip');
    expect(transfer.summary.formatVersion).toBe('animation-group/1');
    expect(transfer.summary.groupName).toBe('迁移组');
    expect(transfer.summary.assetCount).toBe(3);
    expect(transfer.summary.kinds).toEqual({ character: 1, scene: 1, prop: 1 });
    expect(transfer.summary.fileCount).toBe(12);

    const imported = await api<ZipImportResponse>(ctx.app, 'POST', '/api/library/groups/import', {
      filename: transfer.filename,
      base64: transfer.base64,
    });
    expect(imported.status).toBe(201);
    const result = imported.body.data;
    expect(result.group.name).toBe('迁移组');
    expect(result.group.groupId).not.toBe(group.groupId);
    expect(result.group.assetCount).toBe(3);
    expect(result.assets).toHaveLength(3);

    const importedCharacter = result.assets.find((item) => item.kind === 'character')!;
    const detail = await getAssetDetail(ctx.app, importedCharacter.assetId);
    expect(detail.published).toBe(true);
    expect(detail.record.currentVersion).toBe(1);
    expect(detail.record.versions[0]?.note).toBe('从素材组 ZIP 导入');
    const descriptor = detail.descriptor as CharacterAsset;
    expect(descriptor.assetId).toBe(importedCharacter.assetId);
    expect(descriptor.image?.poses.map((pose) => pose.poseId)).toEqual(['pose-1', 'pose-2']);
    expect(descriptor.image?.poses[0]?.mouthImages.closed).toBeDefined();
    expect(descriptor.image?.sequences[0]?.sequenceId).toBe('seq-1');
    expect(descriptor.rig?.bones.map((bone) => bone.boneId)).toEqual(['bone-1', 'bone-2']);
    expect(descriptor.rig?.motions[0]?.motionId).toBe('motion-1');
    expect(descriptor.rig?.adaptations[0]?.adaptationId).toBe('adp-1');
    const draftPaths = new Set(detail.draftFiles.map((file) => file.path));
    for (const pose of descriptor.image!.poses) expect(draftPaths.has(pose.image)).toBe(true);
    for (const layer of descriptor.rig!.layers) expect(draftPaths.has(layer.file)).toBe(true);

    const importedScene = result.assets.find((item) => item.kind === 'scene')!;
    const sceneDetail = await getAssetDetail(ctx.app, importedScene.assetId);
    expect(sceneDetail.record.currentVersion).toBe(1);
    expect(draftScene.assetId).not.toBe(importedScene.assetId);

    const importedProp = result.assets.find((item) => item.kind === 'prop')!;
    const propDetail = await getAssetDetail(ctx.app, importedProp.assetId);
    expect((propDetail.descriptor as PropAsset).anchors.map((anchor) => anchor.anchorId)).toEqual(['anchor-1']);
    expect(prop.assetId).not.toBe(importedProp.assetId);
    expect(character.assetId).not.toBe(importedCharacter.assetId);

    const groupsAfterImport = await api<{ groups: AssetGroupSummary[] }>(ctx.app, 'GET', '/api/library/groups');
    expect(groupsAfterImport.body.groups).toHaveLength(2);

    // 篡改第一个条目（manifest.json）数据区的一个字节：必须 400 IMPORT_FAILED，并且不留下半成品。
    // 不能简单翻转压缩包中点字节——ZIP 元数据（版本号/时间等）不在读校验范围内，位置会随清单长度漂移。
    const rawZip = Buffer.from(transfer.base64, 'base64');
    const tampered = Buffer.from(rawZip);
    expect(tampered.readUInt32LE(0)).toBe(0x04034b50);
    const entryNameLength = tampered.readUInt16LE(26);
    const entryExtraLength = tampered.readUInt16LE(28);
    const entryCompressedSize = tampered.readUInt32LE(18);
    expect(entryCompressedSize).toBeGreaterThan(2);
    const entryDataOffset = 30 + entryNameLength + entryExtraLength;
    const tamperIndex = entryDataOffset + Math.floor(entryCompressedSize / 2);
    tampered[tamperIndex] = (tampered[tamperIndex] ?? 0) ^ 0xff;
    const tamperedRes = await api(ctx.app, 'POST', '/api/library/groups/import', {
      filename: 'tampered.zip',
      base64: tampered.toString('base64'),
    });
    expect(tamperedRes.status).toBe(400);
    expect(errorOf(tamperedRes.body).code).toBe('IMPORT_FAILED');

    const garbageRes = await api(ctx.app, 'POST', '/api/library/groups/import', {
      filename: 'garbage.zip',
      base64: Buffer.from('this is not a zip archive', 'utf8').toString('base64'),
    });
    expect(garbageRes.status).toBe(400);
    expect(errorOf(garbageRes.body).code).toBe('IMPORT_FAILED');

    const groupsAfterFailures = await api<{ groups: AssetGroupSummary[] }>(ctx.app, 'GET', '/api/library/groups');
    expect(groupsAfterFailures.body.groups).toHaveLength(2);
    const assetsAfterFailures = await api<{ assets: AssetRecord[] }>(ctx.app, 'GET', '/api/library/assets');
    expect(assetsAfterFailures.body.assets).toHaveLength(6);
  });

  it('被项目舞台引用的素材禁止删除；素材列表过滤参数校验', async () => {
    const group = await createGroup(ctx.app, '项目组');
    const character = await createCharacterFixture(ctx.app, group.groupId, '小明');
    const project = await createProject(ctx.app, '引用项目');
    await linkGroup(ctx.app, project.id, group.groupId);

    const stagePayload = {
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
              characterId: character.assetId,
              name: '小明',
              defaultAnimationMode: 'image',
              x: 180,
              y: 1650,
              scale: 1,
              rotation: 0,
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
    const savedStage = await api(ctx.app, 'PUT', `/api/projects/${project.id}/stage`, stagePayload);
    expect(savedStage.status).toBe(200);

    const blocked = await api(ctx.app, 'DELETE', `/api/library/assets/${character.assetId}`);
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked.body).code).toBe('ASSET_REFERENCED');
    expect(errorOf(blocked.body).message).toContain('引用项目');

    const deletedProject = await api(ctx.app, 'DELETE', `/api/projects/${project.id}`);
    expect(deletedProject.status).toBe(204);
    const deletedAsset = await api(ctx.app, 'DELETE', `/api/library/assets/${character.assetId}`);
    expect(deletedAsset.status).toBe(204);

    const filtered = await api<{ assets: AssetRecord[] }>(ctx.app, 'GET', '/api/library/assets?kind=character');
    expect(filtered.status).toBe(200);
    expect(filtered.body.assets).toHaveLength(0);
    const badKind = await api(ctx.app, 'GET', '/api/library/assets?kind=unknown');
    expect(badKind.status).toBe(400);
    const missingAsset = await api(ctx.app, 'GET', '/api/library/assets/asset-not-exist');
    expect(missingAsset.status).toBe(404);
    expect(errorOf(missingAsset.body).code).toBe('ASSET_NOT_FOUND');
  });

  it('上传图片校验：非法扩展名 / 非图片内容被拒绝', async () => {
    const group = await createGroup(ctx.app, '上传组');
    const detail = await createAsset(ctx.app, 'prop', '测试', group.groupId);
    const assetId = detail.record.assetId;

    const badExt = await api(ctx.app, 'POST', `/api/library/assets/${assetId}/files`, {
      filename: 'notes.txt',
      base64: Buffer.from('hello').toString('base64'),
    });
    expect(badExt.status).toBe(400);
    expect(errorOf(badExt.body).message).toContain('文件名不合法');

    const fakePng = await api(ctx.app, 'POST', `/api/library/assets/${assetId}/files`, {
      filename: 'fake.png',
      base64: Buffer.from('not a png').toString('base64'),
    });
    expect(fakePng.status).toBe(400);
    expect(errorOf(fakePng.body).message).toContain('不支持的图片格式');

    const uploaded = await uploadFile(ctx.app, assetId, 'photo', 320, 180);
    expect(uploaded.path).toMatch(/^files\/[0-9a-f]{16}\.svg$/);
    expect(uploaded.width).toBe(320);
    expect(uploaded.height).toBe(180);
    expect(uploaded.mime).toBe('image/svg+xml');

    // 相同内容重复上传复用同一路径。
    const again = await uploadFile(ctx.app, assetId, 'photo', 320, 180);
    expect(again.path).toBe(uploaded.path);
  });
});

function fixtureRel(filePath: string): string {
  return filePath.replace(/^files\//, '');
}
