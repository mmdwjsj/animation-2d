import {
  characterAssetSchema,
  propAssetSchema,
  sceneAssetSchema,
  type AssetKind,
  type CharacterAsset,
  type PropAsset,
  type SceneAsset,
} from '@animation/shared';

/**
 * 素材复制 / ZIP 导入时的 ID 重建与文件路径重写（PRD 10 / 13）：
 * 复制素材组后，组内所有稳定内部 ID（姿态 / 序列 / 骨骼 / 图层 / 动作 / 交互适配 / 对象锚点）
 * 必须重新生成，并同步重建描述符内部引用；绝不能与源素材共用 ID。
 */

/** 收集描述符实际引用的素材文件相对路径（files/...），去重且保持稳定顺序。 */
export function collectReferencedFiles(kind: AssetKind, descriptor: unknown): string[] {
  const found = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.trim()) found.add(value);
  };
  if (kind === 'character') {
    const value = descriptor as Partial<CharacterAsset>;
    add(value.cover);
    if (value.image) {
      for (const pose of value.image.poses ?? []) {
        add(pose.image);
        add(pose.mouthImages?.closed);
        add(pose.mouthImages?.open_small);
        add(pose.mouthImages?.open_large);
      }
      for (const sequence of value.image.sequences ?? []) {
        for (const frame of sequence.frames ?? []) add(frame.image);
      }
    }
    if (value.rig) {
      for (const layer of value.rig.layers ?? []) add(layer.file);
    }
  } else if (kind === 'prop') {
    const value = descriptor as Partial<PropAsset>;
    add(value.cover);
    add(value.image?.file);
    add(value.occlusion?.back);
    add(value.occlusion?.front);
  } else {
    const value = descriptor as Partial<SceneAsset>;
    add(value.cover);
    add(value.background?.file);
  }
  return [...found];
}

/** 按映射重写描述符内的全部文件引用（用于 ZIP 导入后文件名按新哈希重命名）。 */
export function remapFilePaths(
  kind: AssetKind,
  descriptor: unknown,
  map: ReadonlyMap<string, string>,
): unknown {
  const rewrite = (value: string): string => map.get(value) ?? value;
  const copy = structuredClone(descriptor) as Record<string, unknown>;
  if (kind === 'character') {
    const asset = copy as unknown as CharacterAsset;
    if (asset.cover) asset.cover = rewrite(asset.cover);
    if (asset.image) {
      for (const pose of asset.image.poses) {
        pose.image = rewrite(pose.image);
        const mouth = pose.mouthImages ?? {};
        if (mouth.closed) mouth.closed = rewrite(mouth.closed);
        if (mouth.open_small) mouth.open_small = rewrite(mouth.open_small);
        if (mouth.open_large) mouth.open_large = rewrite(mouth.open_large);
        pose.mouthImages = mouth;
      }
      for (const sequence of asset.image.sequences) {
        for (const frame of sequence.frames) frame.image = rewrite(frame.image);
      }
    }
    if (asset.rig) {
      for (const layer of asset.rig.layers) layer.file = rewrite(layer.file);
    }
  } else if (kind === 'prop') {
    const asset = copy as unknown as PropAsset;
    if (asset.cover) asset.cover = rewrite(asset.cover);
    if (asset.image) asset.image.file = rewrite(asset.image.file);
    if (asset.occlusion) {
      if (asset.occlusion.back) asset.occlusion.back = rewrite(asset.occlusion.back);
      if (asset.occlusion.front) asset.occlusion.front = rewrite(asset.occlusion.front);
    }
  } else {
    const asset = copy as unknown as SceneAsset;
    if (asset.cover) asset.cover = rewrite(asset.cover);
    if (asset.background) asset.background.file = rewrite(asset.background.file);
  }
  return copy;
}

export function remapCharacterAssetIds(
  asset: CharacterAsset,
  newAssetId: string,
  newGroupId: string,
): CharacterAsset {
  const poseMap = new Map<string, string>();
  const sequenceMap = new Map<string, string>();

  const image = asset.image
    ? {
        ...asset.image,
        poses: asset.image.poses.map((pose, index) => {
          const nextId = `pose-${index + 1}`;
          poseMap.set(pose.poseId, nextId);
          return { ...pose, poseId: nextId };
        }),
        sequences: asset.image.sequences.map((sequence, index) => {
          const nextId = `seq-${index + 1}`;
          sequenceMap.set(sequence.sequenceId, nextId);
          return { ...sequence, sequenceId: nextId };
        }),
        adaptations: asset.image.adaptations.map((item, index) => ({ ...item, adaptationId: `adp-${index + 1}` })),
      }
    : undefined;
  if (image) {
    image.defaultPoseId = image.defaultPoseId ? poseMap.get(image.defaultPoseId) ?? null : null;
    image.sequences = image.sequences.map((sequence) => ({
      ...sequence,
      defaultPoseId: sequence.defaultPoseId ? poseMap.get(sequence.defaultPoseId) ?? null : null,
      endPoseId: sequence.endPoseId ? poseMap.get(sequence.endPoseId) ?? null : null,
    }));
    image.adaptations = image.adaptations.map((item) => ({
      ...item,
      poseId: poseMap.get(item.poseId) ?? item.poseId,
      sequenceId: item.sequenceId ? sequenceMap.get(item.sequenceId) ?? item.sequenceId : item.sequenceId,
    }));
  }

  let rig: CharacterAsset['rig'];
  if (asset.rig) {
    const source = asset.rig;
    const boneMap = new Map<string, string>();
    const layerMap = new Map<string, string>();
    const rigPoseMap = new Map<string, string>();
    const motionMap = new Map<string, string>();
    const bones = source.bones.map((bone, index) => {
      const nextId = `bone-${index + 1}`;
      boneMap.set(bone.boneId, nextId);
      return { ...bone, boneId: nextId };
    });
    const layers = source.layers.map((layer, index) => {
      const nextId = `layer-${index + 1}`;
      layerMap.set(layer.layerId, nextId);
      return { ...layer, layerId: nextId };
    });
    const poses = source.poses.map((pose, index) => {
      const nextId = `pose-${index + 1}`;
      rigPoseMap.set(pose.poseId, nextId);
      return {
        ...pose,
        poseId: nextId,
        overrides: pose.overrides.map((override) => ({
          ...override,
          boneId: boneMap.get(override.boneId) ?? override.boneId,
        })),
      };
    });
    const motions = source.motions.map((motion, index) => {
      const nextId = `motion-${index + 1}`;
      motionMap.set(motion.motionId, nextId);
      return {
        ...motion,
        motionId: nextId,
        keyframes: motion.keyframes.map((keyframe) => ({
          ...keyframe,
          targetId:
            keyframe.targetType === 'bone'
              ? boneMap.get(keyframe.targetId) ?? keyframe.targetId
              : layerMap.get(keyframe.targetId) ?? keyframe.targetId,
        })),
      };
    });
    rig = {
      ...source,
      base: { ...source.base },
      defaultPoseId: source.defaultPoseId ? rigPoseMap.get(source.defaultPoseId) ?? null : null,
      bones: bones.map((bone) => ({
        ...bone,
        parentId: bone.parentId === null ? null : boneMap.get(bone.parentId) ?? null,
      })),
      layers: layers.map((layer) => ({
        ...layer,
        boneId: layer.boneId === null ? null : boneMap.get(layer.boneId) ?? null,
      })),
      poses: poses.map((pose) => ({
        ...pose,
        layerVisibility: Object.fromEntries(
          Object.entries(pose.layerVisibility).map(([layerId, visible]) => [layerMap.get(layerId) ?? layerId, visible]),
        ),
      })),
      motions: motions.map((motion) => ({
        ...motion,
        startPoseId: motion.startPoseId ? rigPoseMap.get(motion.startPoseId) ?? null : null,
        endPoseId: motion.endPoseId ? rigPoseMap.get(motion.endPoseId) ?? null : null,
      })),
      adaptations: source.adaptations.map((item, index) => ({
        ...item,
        adaptationId: `adp-${index + 1}`,
        poseId: rigPoseMap.get(item.poseId) ?? item.poseId,
      })),
    };
  }

  return characterAssetSchema.parse({
    ...asset,
    assetId: newAssetId,
    groupId: newGroupId,
    ...(image ? { image } : {}),
    ...(rig ? { rig } : {}),
  });
}

export function remapPropAssetIds(asset: PropAsset, newAssetId: string, newGroupId: string): PropAsset {
  return propAssetSchema.parse({
    ...asset,
    assetId: newAssetId,
    groupId: newGroupId,
    anchors: asset.anchors.map((anchor, index) => ({ ...anchor, anchorId: `anchor-${index + 1}` })),
  });
}

export function remapSceneAssetIds(asset: SceneAsset, newAssetId: string, newGroupId: string): SceneAsset {
  return sceneAssetSchema.parse({
    ...asset,
    assetId: newAssetId,
    groupId: newGroupId,
  });
}

/** 按素材类型解析描述符并重建全部稳定 ID。 */
export function remapAssetIds(
  kind: AssetKind,
  descriptor: unknown,
  newAssetId: string,
  newGroupId: string,
): CharacterAsset | SceneAsset | PropAsset {
  if (kind === 'character') {
    return remapCharacterAssetIds(characterAssetSchema.parse(descriptor), newAssetId, newGroupId);
  }
  if (kind === 'prop') {
    return remapPropAssetIds(propAssetSchema.parse(descriptor), newAssetId, newGroupId);
  }
  return remapSceneAssetIds(sceneAssetSchema.parse(descriptor), newAssetId, newGroupId);
}
