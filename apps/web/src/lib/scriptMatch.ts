import {
  CHARACTER_MODE_LABELS,
  type CharacterAsset,
  type CharacterMode,
  type MatchResource,
  type SemanticMapping,
} from '@animation/shared';

export interface ResourceCheck {
  state: 'matched' | 'disabled' | 'invalid';
  reason: string;
  resource: MatchResource | null;
}

/**
 * 前端复刻服务端的匹配资源校验规则，用于「手动指定 / 恢复自动」时即时给出状态与原因。
 * 与服务端 scriptService 的 evaluateResource 保持一致。
 */
export function evaluateMatchResource(
  asset: CharacterAsset,
  resource: MatchResource,
  files: readonly string[],
): ResourceCheck {
  const { mode, kind, resourceId, semantic } = resource;
  const withResource: MatchResource = { mode, kind, resourceId, semantic };
  if (kind === 'pose') {
    if (mode === 'image') {
      const pose = asset.image?.poses.find((item) => item.poseId === resourceId);
      if (!pose) {
        return { state: 'invalid', reason: `人物「${asset.name}」的图片模式中不存在姿态「${resourceId}」。`, resource: null };
      }
      if (!pose.enabled) {
        return { state: 'disabled', reason: `人物「${asset.name}」的姿态「${pose.name}」已停用。`, resource: withResource };
      }
      if (!pose.image || !files.includes(pose.image)) {
        return { state: 'invalid', reason: `人物「${asset.name}」的姿态「${pose.name}」缺少图片文件。`, resource: null };
      }
      return { state: 'matched', reason: '', resource: withResource };
    }
    const pose = asset.rig?.poses.find((item) => item.poseId === resourceId);
    if (!pose) {
      return { state: 'invalid', reason: `人物「${asset.name}」的骨骼模式中不存在姿态「${resourceId}」。`, resource: null };
    }
    if (!pose.enabled) {
      return { state: 'disabled', reason: `人物「${asset.name}」的骨骼姿态「${pose.name}」已停用。`, resource: withResource };
    }
    return { state: 'matched', reason: '', resource: withResource };
  }
  if (kind === 'sequence') {
    if (mode !== 'image') {
      return {
        state: 'invalid',
        reason: `人物「${asset.name}」当前为骨骼模式，不能使用图片序列「${resourceId}」。`,
        resource: null,
      };
    }
    const sequence = asset.image?.sequences.find((item) => item.sequenceId === resourceId);
    if (!sequence) {
      return { state: 'invalid', reason: `人物「${asset.name}」的图片模式中不存在图片序列「${resourceId}」。`, resource: null };
    }
    if (!sequence.enabled) {
      return { state: 'disabled', reason: `人物「${asset.name}」的图片序列「${sequence.name}」已停用。`, resource: withResource };
    }
    if (sequence.frames.some((frame) => !files.includes(frame.image))) {
      return { state: 'invalid', reason: `人物「${asset.name}」的图片序列「${sequence.name}」缺少帧图片文件。`, resource: null };
    }
    return { state: 'matched', reason: '', resource: withResource };
  }
  if (mode !== 'rig') {
    return {
      state: 'invalid',
      reason: `人物「${asset.name}」当前为图片模式，不能使用骨骼动作「${resourceId}」。`,
      resource: null,
    };
  }
  const motion = asset.rig?.motions.find((item) => item.motionId === resourceId);
  if (!motion) {
    return { state: 'invalid', reason: `人物「${asset.name}」的骨骼模式中不存在骨骼动作「${resourceId}」。`, resource: null };
  }
  if (!motion.enabled) {
    return { state: 'disabled', reason: `人物「${asset.name}」的骨骼动作「${motion.name}」已停用。`, resource: withResource };
  }
  return { state: 'matched', reason: '', resource: withResource };
}

export interface AutoMatchInput {
  characterName: string;
  characterId: string | null;
  asset: CharacterAsset | undefined;
  poseId: string | undefined;
  semanticMappings: SemanticMapping[];
  files: readonly string[];
}

export interface AutoMatchResult {
  characterId: string | null;
  state: 'matched' | 'disabled' | 'invalid' | 'unmatched';
  reason: string;
  resource: MatchResource | null;
}

/**
 * 自动匹配（姿态 ID → 语义映射 → 资源 semantics 声明），对应服务端 resolveFreshMatch，
 * 供「恢复自动」与人物素材手动改绑后即时重算单句匹配。
 */
export function autoMatchDialogue(input: AutoMatchInput): AutoMatchResult {
  const { characterName, characterId, asset, poseId, semanticMappings, files } = input;
  if (!characterId || !asset) {
    return {
      characterId: null,
      state: 'unmatched',
      reason: `未在已启用的人物素材中找到「${characterName}」。`,
      resource: null,
    };
  }
  const mode: CharacterMode = asset.defaultAnimationMode ?? 'image';
  const profileExists = mode === 'image' ? Boolean(asset.image) : Boolean(asset.rig);
  if (!profileExists) {
    return {
      characterId: asset.assetId,
      state: 'invalid',
      reason: `人物「${asset.name}」缺少${CHARACTER_MODE_LABELS[mode]}配置。`,
      resource: null,
    };
  }
  if (!poseId) {
    return {
      characterId: asset.assetId,
      state: 'invalid',
      reason: `剧本中的姿态无法映射到人物「${asset.name}」（缺少姿态标识）。`,
      resource: null,
    };
  }
  const directPose =
    mode === 'image'
      ? asset.image?.poses.find((pose) => pose.poseId === poseId)
      : asset.rig?.poses.find((pose) => pose.poseId === poseId);
  if (directPose) {
    const check = evaluateMatchResource(asset, { mode, kind: 'pose', resourceId: poseId, semantic: '' }, files);
    return { characterId: asset.assetId, ...check };
  }
  const semantic = poseId.length <= 40 ? poseId : null;
  if (semantic) {
    const mapping = semanticMappings.find(
      (item) => item.characterId === asset.assetId && item.semantic === semantic && item.mode === mode,
    );
    if (mapping) {
      const check = evaluateMatchResource(
        asset,
        { mode, kind: mapping.kind, resourceId: mapping.resourceId, semantic },
        files,
      );
      return { characterId: asset.assetId, ...check };
    }
    const candidates: Array<{ kind: 'pose' | 'sequence' | 'motion'; resourceId: string; enabled: boolean }> = [];
    if (mode === 'image') {
      for (const pose of asset.image?.poses ?? []) {
        if ((pose.semantics as readonly string[]).includes(semantic)) {
          candidates.push({ kind: 'pose', resourceId: pose.poseId, enabled: pose.enabled });
        }
      }
      for (const sequence of asset.image?.sequences ?? []) {
        if ((sequence.semantics as readonly string[]).includes(semantic)) {
          candidates.push({ kind: 'sequence', resourceId: sequence.sequenceId, enabled: sequence.enabled });
        }
      }
    } else {
      for (const pose of asset.rig?.poses ?? []) {
        if ((pose.semantics as readonly string[]).includes(semantic)) {
          candidates.push({ kind: 'pose', resourceId: pose.poseId, enabled: pose.enabled });
        }
      }
      for (const motion of asset.rig?.motions ?? []) {
        if ((motion.semantics as readonly string[]).includes(semantic)) {
          candidates.push({ kind: 'motion', resourceId: motion.motionId, enabled: motion.enabled });
        }
      }
    }
    const candidate = candidates.find((item) => item.enabled) ?? candidates[0];
    if (candidate) {
      const check = evaluateMatchResource(
        asset,
        { mode, kind: candidate.kind, resourceId: candidate.resourceId, semantic },
        files,
      );
      return { characterId: asset.assetId, ...check };
    }
  }
  return {
    characterId: asset.assetId,
    state: 'invalid',
    reason: `人物「${asset.name}」的${CHARACTER_MODE_LABELS[mode]}中没有姿态或动作「${poseId}」。`,
    resource: null,
  };
}

export type MatchResourceKind = 'pose' | 'sequence' | 'motion';

export function kindsForMode(mode: CharacterMode): MatchResourceKind[] {
  return mode === 'image' ? ['pose', 'sequence'] : ['pose', 'motion'];
}

export interface ResourceSelectOption {
  value: string;
  label: string;
}

/** 按人物 + 模式 + 资源类型列出可手动指定的资源（已停用的也列出并标注）。 */
export function resourceOptions(
  asset: CharacterAsset | undefined,
  mode: CharacterMode,
  kind: MatchResourceKind,
): ResourceSelectOption[] {
  if (!asset) return [];
  if (kind === 'pose') {
    const poses = mode === 'image' ? (asset.image?.poses ?? []) : (asset.rig?.poses ?? []);
    return poses.map((pose) => ({
      value: pose.poseId,
      label: `${pose.name}（${pose.poseId}）${pose.enabled ? '' : ' · 已停用'}`,
    }));
  }
  if (kind === 'sequence') {
    if (mode !== 'image') return [];
    return (asset.image?.sequences ?? []).map((sequence) => ({
      value: sequence.sequenceId,
      label: `${sequence.name}（${sequence.sequenceId}）${sequence.enabled ? '' : ' · 已停用'}`,
    }));
  }
  if (mode !== 'rig') return [];
  return (asset.rig?.motions ?? []).map((motion) => ({
    value: motion.motionId,
    label: `${motion.name}（${motion.motionId}）${motion.enabled ? '' : ' · 已停用'}`,
  }));
}
