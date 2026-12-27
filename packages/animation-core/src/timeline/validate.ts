import { detectMotionConflicts, type MotionClipLike } from '../motion/motion';
import { validateMotionTargets } from '../rig/rig';
import { sequenceFrameRange } from './sequence';
import type {
  CharacterAssetLike,
  CharacterInstanceLike,
  CharacterModeLike,
  EvaluatorAssetBundle,
  InteractionInstanceLike,
  ObjectInstanceLike,
  ProjectStageLike,
  RigMotionClipLike,
  RigMotionLike,
  StageClipLike,
  StageSceneLike,
  TransformClipLike,
} from './types';

/**
 * 舞台静态校验（PRD 8.4 / 11.3）：在保存、发布、导出前一次性报告
 * 资源缺失、模式冲突、姿态/序列/动作重叠、交互进入/退出姿态不兼容、遮挡层缺失等问题。
 * 校验只报告，不修改、不删除任何数据。
 */

export interface StageValidationOptions {
  stage: ProjectStageLike;
  assets: EvaluatorAssetBundle;
  sceneIds?: readonly string[];
  tailFrames?: number;
}

export interface StageValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  assetId?: string;
  sceneId?: string;
  clipId?: string;
  clipIds?: string[];
  characterInstanceId?: string;
  interactionId?: string;
  frame?: number;
}

interface Span {
  start: number;
  end: number;
}

function overlap(a: Span, b: Span): Span | null {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return end > start ? { start, end } : null;
}

function spanOf(clip: { startFrame: number; durationFrames: number }): Span {
  return { start: clip.startFrame, end: clip.startFrame + clip.durationFrames };
}

type PoseClip = Extract<StageClipLike, { type: 'pose' }>;
type SequenceClip = Extract<StageClipLike, { type: 'sequence' }>;
type InteractionClip = Extract<StageClipLike, { type: 'interaction' }>;
type DialogueClip = Extract<StageClipLike, { type: 'dialogue' }>;
type ActiveClip = PoseClip | SequenceClip | RigMotionClipLike | InteractionClip;

function isActiveClip(clip: StageClipLike): clip is ActiveClip {
  return clip.type === 'pose' || clip.type === 'sequence' || clip.type === 'rig_motion' || clip.type === 'interaction';
}

function modeProfile(asset: CharacterAssetLike, mode: CharacterModeLike) {
  return mode === 'image' ? asset.image ?? null : asset.rig ?? null;
}

function clipMode(
  clip: ActiveClip,
  instance: CharacterInstanceLike,
  interactionDefs: ReadonlyMap<string, InteractionInstanceLike>,
): CharacterModeLike | null {
  if (clip.type === 'pose') return clip.mode ?? instance.defaultAnimationMode;
  if (clip.type === 'sequence') return 'image';
  if (clip.type === 'rig_motion') return 'rig';
  return interactionDefs.get(clip.interactionId)?.mode ?? null;
}

function clipLabel(clip: ActiveClip): string {
  switch (clip.type) {
    case 'pose':
      return `姿态 Clip「${clip.clipId}」`;
    case 'sequence':
      return `图片序列 Clip「${clip.clipId}」`;
    case 'rig_motion':
      return `骨骼动作 Clip「${clip.clipId}」`;
    case 'interaction':
      return `交互 Clip「${clip.clipId}」`;
  }
}

export function validateStage(options: StageValidationOptions): StageValidationIssue[] {
  const { stage, assets } = options;
  const issues: StageValidationIssue[] = [];
  const sceneFilter = options.sceneIds ? new Set(options.sceneIds) : null;

  const fileExists = (assetId: string, file: string): boolean => {
    if (!assets.files) return true;
    const set = assets.files[assetId];
    if (!set) return true;
    return set.has(file);
  };

  for (const scene of stage.scenes) {
    if (sceneFilter && !sceneFilter.has(scene.sceneId)) continue;
    validateScene(scene, assets, fileExists, issues);
  }
  return issues;
}

function validateScene(
  scene: StageSceneLike,
  assets: EvaluatorAssetBundle,
  fileExists: (assetId: string, file: string) => boolean,
  issues: StageValidationIssue[],
): void {
  const sceneId = scene.sceneId;
  const push = (issue: Omit<StageValidationIssue, 'sceneId'>): void => {
    issues.push({ ...issue, sceneId });
  };

  // ── 背景 ──
  if (scene.backgroundAssetId) {
    const sceneAsset = assets.scenes[scene.backgroundAssetId] ?? null;
    if (!sceneAsset) {
      push({
        code: 'material_missing',
        severity: 'error',
        message: `场景「${scene.name}」引用的背景素材不存在：${scene.backgroundAssetId}`,
        assetId: scene.backgroundAssetId,
      });
    } else if (!sceneAsset.background?.file) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `场景素材「${sceneAsset.name ?? sceneAsset.assetId}」尚未设置背景图。`,
        assetId: sceneAsset.assetId,
      });
    } else if (!fileExists(sceneAsset.assetId, sceneAsset.background.file)) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `场景「${scene.name}」的背景图文件缺失：${sceneAsset.background.file}`,
        assetId: sceneAsset.assetId,
      });
    }
  }

  // ── 对象与道具 ──
  const objectById = new Map<string, (typeof scene.objects)[number]>();
  for (const object of scene.objects) {
    objectById.set(object.objectInstanceId, object);
    const prop = assets.props[object.assetId] ?? null;
    if (!prop) {
      push({
        code: 'material_missing',
        severity: 'error',
        message: `对象「${object.name}」引用的道具素材不存在：${object.assetId}`,
        assetId: object.assetId,
      });
      continue;
    }
    if (!prop.image?.file) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `道具素材「${prop.name ?? prop.assetId}」尚未设置主图。`,
        assetId: prop.assetId,
      });
    } else if (!fileExists(prop.assetId, prop.image.file)) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `道具「${prop.name ?? prop.assetId}」的主图文件缺失：${prop.image.file}`,
        assetId: prop.assetId,
      });
    }
    const back = prop.occlusion?.back;
    if (back && !fileExists(prop.assetId, back)) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `道具「${prop.name ?? prop.assetId}」的后遮挡层文件缺失：${back}`,
        assetId: prop.assetId,
      });
    }
    const front = prop.occlusion?.front;
    if (front && !fileExists(prop.assetId, front)) {
      push({
        code: 'image_missing',
        severity: 'error',
        message: `道具「${prop.name ?? prop.assetId}」的前遮挡层文件缺失：${front}`,
        assetId: prop.assetId,
      });
    }
  }

  // ── 人物实例 ──
  const characterById = new Map<string, CharacterInstanceLike>();
  for (const instance of scene.characters) {
    characterById.set(instance.characterInstanceId, instance);
    const asset = assets.characters[instance.characterId] ?? null;
    if (!asset) {
      push({
        code: 'material_missing',
        severity: 'error',
        message: `人物实例「${instance.name}」引用的人物素材不存在：${instance.characterId}`,
        assetId: instance.characterId,
        characterInstanceId: instance.characterInstanceId,
      });
      continue;
    }
    if (!asset.image && !asset.rig) {
      push({
        code: 'profile_missing',
        severity: 'error',
        message: `人物素材「${asset.name}」尚未配置图片模式或骨骼模式。`,
        assetId: asset.assetId,
        characterInstanceId: instance.characterInstanceId,
      });
    }
  }

  // ── 交互定义 ──
  const interactionDefs = new Map<string, InteractionInstanceLike>();
  for (const interaction of scene.interactions) {
    interactionDefs.set(interaction.interactionId, interaction);
    const instance = characterById.get(interaction.characterInstanceId) ?? null;
    if (!instance) {
      push({
        code: 'clip_resource_missing',
        severity: 'error',
        message: `交互「${interaction.interactionId}」引用的人物实例不存在：${interaction.characterInstanceId}`,
        interactionId: interaction.interactionId,
        characterInstanceId: interaction.characterInstanceId,
      });
    }
    const object = objectById.get(interaction.objectInstanceId) ?? null;
    if (!object) {
      push({
        code: 'interaction_object_missing',
        severity: 'error',
        message: `交互「${interaction.interactionId}」绑定的对象实例不存在：${interaction.objectInstanceId}`,
        interactionId: interaction.interactionId,
      });
    }
    const prop = object ? assets.props[object.assetId] ?? null : null;
    if (object && !prop) {
      push({
        code: 'material_missing',
        severity: 'error',
        message: `交互「${interaction.interactionId}」绑定的对象素材不存在：${object.assetId}`,
        assetId: object.assetId,
        interactionId: interaction.interactionId,
      });
    }
    if (prop) {
      if (!interaction.objectAnchorId) {
        push({
          code: 'interaction_anchor_missing',
          severity: 'error',
          message: `交互「${interaction.interactionId}」未绑定对象锚点。`,
          assetId: prop.assetId,
          interactionId: interaction.interactionId,
        });
      } else if (!prop.anchors.some((anchor) => anchor.anchorId === interaction.objectAnchorId)) {
        push({
          code: 'interaction_anchor_missing',
          severity: 'error',
          message: `对象素材「${prop.name ?? prop.assetId}」上找不到交互锚点：${interaction.objectAnchorId}`,
          assetId: prop.assetId,
          interactionId: interaction.interactionId,
        });
      }
    }
    const asset = instance ? assets.characters[instance.characterId] ?? null : null;
    if (instance && asset) {
      const profile = modeProfile(asset, interaction.mode);
      if (!profile) {
        push({
          code: 'profile_missing',
          severity: 'error',
          message: `人物素材「${asset.name}」未配置${interaction.mode === 'image' ? '图片' : '骨骼'}模式，交互「${interaction.interactionId}」无法生效。`,
          assetId: asset.assetId,
          interactionId: interaction.interactionId,
          characterInstanceId: instance.characterInstanceId,
        });
      } else {
        const pose = profile.poses.find((item) => item.poseId === interaction.holdPoseId) ?? null;
        if (!pose) {
          push({
            code: 'interaction_pose_missing',
            severity: 'error',
            message: `交互「${interaction.interactionId}」的保持姿态不存在：${interaction.holdPoseId}`,
            assetId: asset.assetId,
            interactionId: interaction.interactionId,
            characterInstanceId: instance.characterInstanceId,
          });
        } else if (pose.enabled === false) {
          push({
            code: 'pose_disabled',
            severity: 'error',
            message: `交互「${interaction.interactionId}」的保持姿态「${pose.name ?? pose.poseId}」已停用。`,
            assetId: asset.assetId,
            interactionId: interaction.interactionId,
            characterInstanceId: instance.characterInstanceId,
          });
        }
        if (interaction.mode === 'image' && interaction.holdSequenceId && asset.image) {
          const sequence = asset.image.sequences.find((item) => item.sequenceId === interaction.holdSequenceId) ?? null;
          if (!sequence) {
            push({
              code: 'sequence_missing',
              severity: 'error',
              message: `交互「${interaction.interactionId}」的保持序列不存在：${interaction.holdSequenceId}`,
              assetId: asset.assetId,
              interactionId: interaction.interactionId,
              characterInstanceId: instance.characterInstanceId,
            });
          } else if (sequence.enabled === false) {
            push({
              code: 'sequence_missing',
              severity: 'error',
              message: `交互「${interaction.interactionId}」的保持序列「${sequence.name ?? sequence.sequenceId}」已停用。`,
              assetId: asset.assetId,
              interactionId: interaction.interactionId,
              characterInstanceId: instance.characterInstanceId,
            });
          }
        }
      }
    }
    if (interaction.zRelation === 'between' && prop && !prop.occlusion?.front) {
      push({
        code: 'occlusion_layer_missing',
        severity: 'warning',
        message: `交互「${interaction.interactionId}」要求夹层遮挡，但对象「${prop.name ?? prop.assetId}」没有前景遮挡层，人物将按最前层渲染。`,
        assetId: prop.assetId,
        interactionId: interaction.interactionId,
      });
    }
  }

  // ── 逐个 Clip 的资源校验 ──
  for (const clip of scene.clips) {
    if (clip.type === 'subtitle' || clip.type === 'audio') continue;
    if (clip.type === 'dialogue') {
      validateDialogueClip(clip, characterById, assets, push);
      continue;
    }
    if (clip.type === 'transform') {
      validateTransformClip(clip, characterById, objectById, push);
      continue;
    }
    const instance = characterById.get(clip.characterInstanceId) ?? null;
    if (!instance) {
      push({
        code: 'clip_resource_missing',
        severity: 'error',
        message: `${clipLabel(clip)} 引用的人物实例不存在：${clip.characterInstanceId}`,
        clipId: clip.clipId,
        characterInstanceId: clip.characterInstanceId,
      });
      continue;
    }
    const asset = assets.characters[instance.characterId] ?? null;
    if (!asset) continue;
    if (clip.type === 'pose') {
      validatePoseClip(clip, instance, asset, push);
    } else if (clip.type === 'sequence') {
      validateSequenceClip(clip, asset, fileExists, push);
    } else if (clip.type === 'rig_motion') {
      validateMotionClip(clip, instance, asset, push);
    } else if (clip.type === 'interaction') {
      const def = interactionDefs.get(clip.interactionId) ?? null;
      if (!def) {
        push({
          code: 'clip_resource_missing',
          severity: 'error',
          message: `交互 Clip「${clip.clipId}」引用的交互定义不存在：${clip.interactionId}`,
          clipId: clip.clipId,
          characterInstanceId: instance.characterInstanceId,
        });
      } else if (def.characterInstanceId !== instance.characterInstanceId) {
        push({
          code: 'clip_mode_mismatch',
          severity: 'error',
          message: `交互 Clip「${clip.clipId}」绑定的人物实例与交互定义「${def.interactionId}」不一致。`,
          clipId: clip.clipId,
          interactionId: def.interactionId,
          characterInstanceId: instance.characterInstanceId,
        });
      }
    }
  }

  // ── 变换 Clip 重叠检测：同一目标同一时刻只能有一个变换 Clip ──
  const transformGroups = new Map<string, TransformClipLike[]>();
  for (const clip of scene.clips) {
    if (clip.type !== 'transform') continue;
    const key = `${clip.targetKind ?? 'character'}:${clip.targetId}`;
    const list = transformGroups.get(key) ?? [];
    list.push(clip);
    transformGroups.set(key, list);
  }
  for (const list of transformGroups.values()) {
    if (list.length < 2) continue;
    const first = list[0] as TransformClipLike;
    const kind = first.targetKind ?? 'character';
    const targetId = first.targetId;
    const label =
      kind === 'character'
        ? `人物「${characterById.get(targetId)?.name ?? targetId}」`
        : `对象「${objectById.get(targetId)?.name ?? targetId}」`;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i] as TransformClipLike;
        const b = list[j] as TransformClipLike;
        const span = overlap(spanOf(a), spanOf(b));
        if (!span) continue;
        push({
          code: 'clip_transform_overlap',
          severity: 'error',
          message: `${label}的变换 Clip 在帧 ${span.start}–${span.end} 重叠（${a.clipId} / ${b.clipId}）。`,
          clipIds: [a.clipId, b.clipId],
          clipId: a.clipId,
          ...(kind === 'character' ? { characterInstanceId: targetId } : {}),
          frame: span.start,
        });
      }
    }
  }

  // ── 同一人物重叠检测 ──
  const byCharacter = new Map<string, ActiveClip[]>();
  for (const clip of scene.clips) {
    if (!isActiveClip(clip)) continue;
    const list = byCharacter.get(clip.characterInstanceId) ?? [];
    list.push(clip);
    byCharacter.set(clip.characterInstanceId, list);
  }
  for (const [characterInstanceId, list] of byCharacter) {
    const instance = characterById.get(characterInstanceId);
    if (!instance) continue;
    const sorted = list
      .slice()
      .sort((a, b) => (a.startFrame !== b.startFrame ? a.startFrame - b.startFrame : a.clipId.localeCompare(b.clipId)));
    // 模式冲突：不同模式（图片/骨骼）的动作/交互在同一时刻重叠
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i];
        const b = sorted[j];
        const shared = overlap(spanOf(a), spanOf(b));
        if (!shared) continue;
        const modeA = clipMode(a, instance, interactionDefs);
        const modeB = clipMode(b, instance, interactionDefs);
        if (modeA && modeB && modeA !== modeB) {
          push({
            code: 'clip_mode_mismatch',
            severity: 'error',
            message: `人物「${instance.name}」在帧 ${shared.start}–${shared.end} 同时存在图片模式与骨骼模式的动作/交互（${clipLabel(a)} 与 ${clipLabel(b)}）。`,
            clipIds: [a.clipId, b.clipId],
            clipId: a.clipId,
            characterInstanceId,
          });
        }
      }
    }
    // 同类型重叠：姿态 / 图片序列 / 交互
    const poseClips = sorted.filter((clip): clip is PoseClip => clip.type === 'pose');
    const sequenceClips = sorted.filter((clip): clip is SequenceClip => clip.type === 'sequence');
    const interactionClips = sorted.filter((clip): clip is InteractionClip => clip.type === 'interaction');
    reportPairOverlaps(poseClips, 'clip_pose_overlap', (a, b, span) => `人物「${instance.name}」的姿态 Clip 在帧 ${span.start}–${span.end} 重叠（${a.clipId} / ${b.clipId}）。`, instance, push);
    reportPairOverlaps(sequenceClips, 'clip_pose_overlap', (a, b, span) => `人物「${instance.name}」的图片序列在帧 ${span.start}–${span.end} 重叠（${a.clipId} / ${b.clipId}），一个角色同一时刻只能播放一个序列。`, instance, push);
    reportPairOverlaps(interactionClips, 'interaction_overlap', (a, b, span) => `人物「${instance.name}」的交互在帧 ${span.start}–${span.end} 重叠（${a.clipId} / ${b.clipId}），一个角色同一时刻只能有一个主交互。`, instance, push);

    // 骨骼动作：复用核心冲突检测（重叠 + 通道冲突）
    const motionClips = sorted.filter((clip): clip is RigMotionClipLike => clip.type === 'rig_motion');
    if (motionClips.length > 1) {
      const asset = assets.characters[instance.characterId] ?? null;
      const motionsById: Record<string, RigMotionLike | undefined> = {};
      for (const clip of motionClips) {
        motionsById[clip.motionId] = asset?.rig?.motions.find((item) => item.motionId === clip.motionId);
      }
      const clipList: MotionClipLike[] = motionClips.map((clip) => ({
        clipId: clip.clipId,
        characterInstanceId: clip.characterInstanceId,
        motionId: clip.motionId,
        startFrame: clip.startFrame,
        durationFrames: clip.durationFrames,
        speed: clip.speed,
        loop: clip.loop,
      }));
      const conflicts = detectMotionConflicts(clipList, motionsById);
      for (const conflict of conflicts) {
        if (conflict.code === 'clip_resource_missing') continue;
        push({
          code: conflict.code,
          severity: conflict.severity,
          message: conflict.message,
          clipIds: conflict.clipIds,
          clipId: conflict.clipIds[0],
          characterInstanceId,
          frame: conflict.startFrame,
        });
      }
    }
  }

  // ── 交互 Clip 的进入 / 退出姿态兼容性 ──
  for (const clip of scene.clips) {
    if (clip.type !== 'interaction') continue;
    const def = interactionDefs.get(clip.interactionId) ?? null;
    if (!def) continue;
    const instance = characterById.get(clip.characterInstanceId) ?? null;
    if (!instance || def.characterInstanceId !== instance.characterInstanceId) continue;
    const asset = assets.characters[instance.characterId] ?? null;
    if (!asset) continue;
    const neighbors = scene.clips.filter(
      (item): item is ActiveClip =>
        isActiveClip(item) && item.characterInstanceId === clip.characterInstanceId && item.type !== 'interaction',
    );
    const start = clip.startFrame;
    const end = clip.startFrame + clip.durationFrames;

    const enterClips = neighbors.filter((item) => item.startFrame + item.durationFrames === start);
    if (enterClips.length > 0) {
      enterClips.sort((a, b) => (b.startFrame !== a.startFrame ? b.startFrame - a.startFrame : a.clipId.localeCompare(b.clipId)));
      const enter = enterClips[0];
      const mode = clipMode(enter, instance, interactionDefs);
      if (mode !== def.mode) {
        push({
          code: 'clip_mode_mismatch',
          severity: 'error',
          message: `交互「${def.interactionId}」为${def.mode === 'image' ? '图片' : '骨骼'}模式，但进入它的 ${clipLabel(enter)} 属于${mode ? (mode === 'image' ? '图片' : '骨骼') : '未知'}模式。`,
          clipIds: [enter.clipId, clip.clipId],
          clipId: clip.clipId,
          interactionId: def.interactionId,
          characterInstanceId: instance.characterInstanceId,
          frame: start,
        });
      } else {
        const endPose = clipEndPose(enter, asset);
        if (!endPose || endPose !== def.holdPoseId) {
          push({
            code: 'enter_pose_incompatible',
            severity: 'error',
            message: `进入交互「${def.interactionId}」前的 ${clipLabel(enter)} ${endPose ? `结束姿态为「${endPose}」` : '未声明结束姿态'}，与交互保持姿态「${def.holdPoseId}」不兼容。`,
            clipIds: [enter.clipId, clip.clipId],
            clipId: clip.clipId,
            interactionId: def.interactionId,
            characterInstanceId: instance.characterInstanceId,
            frame: start,
          });
        }
      }
    }

    const exitClips = neighbors.filter((item) => item.startFrame === end);
    if (exitClips.length > 0) {
      exitClips.sort((a, b) => a.clipId.localeCompare(b.clipId));
      const exit = exitClips[0] ?? null;
      if (exit) {
        const mode = clipMode(exit, instance, interactionDefs);
        if (mode !== def.mode) {
          push({
            code: 'clip_mode_mismatch',
            severity: 'error',
            message: `交互「${def.interactionId}」为${def.mode === 'image' ? '图片' : '骨骼'}模式，但退出后的 ${clipLabel(exit)} 属于${mode ? (mode === 'image' ? '图片' : '骨骼') : '未知'}模式。`,
            clipIds: [clip.clipId, exit.clipId],
            clipId: clip.clipId,
            interactionId: def.interactionId,
            characterInstanceId: instance.characterInstanceId,
            frame: end,
          });
        } else {
          const startPose = clipStartPose(exit, asset);
          if (!startPose || startPose !== def.holdPoseId) {
            push({
              code: 'exit_pose_incompatible',
              severity: 'error',
              message: `退出交互「${def.interactionId}」后的 ${clipLabel(exit)} ${startPose ? `起始姿态为「${startPose}」` : '未声明起始姿态'}，与交互保持姿态「${def.holdPoseId}」不兼容。`,
              clipIds: [clip.clipId, exit.clipId],
              clipId: clip.clipId,
              interactionId: def.interactionId,
              characterInstanceId: instance.characterInstanceId,
              frame: end,
            });
          }
        }
      }
    }
  }
}

function clipEndPose(clip: ActiveClip, asset: CharacterAssetLike): string | null {
  if (clip.type === 'pose') return clip.poseId;
  if (clip.type === 'sequence') {
    return asset.image?.sequences.find((item) => item.sequenceId === clip.sequenceId)?.endPoseId ?? null;
  }
  if (clip.type === 'rig_motion') {
    return asset.rig?.motions.find((item) => item.motionId === clip.motionId)?.endPoseId ?? null;
  }
  return null;
}

function clipStartPose(clip: ActiveClip, asset: CharacterAssetLike): string | null {
  if (clip.type === 'pose') return clip.poseId;
  if (clip.type === 'sequence') {
    return asset.image?.sequences.find((item) => item.sequenceId === clip.sequenceId)?.defaultPoseId ?? null;
  }
  if (clip.type === 'rig_motion') {
    return asset.rig?.motions.find((item) => item.motionId === clip.motionId)?.startPoseId ?? null;
  }
  return null;
}

function reportPairOverlaps<T extends ActiveClip>(
  clips: readonly T[],
  code: string,
  message: (a: T, b: T, span: Span) => string,
  instance: CharacterInstanceLike,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  for (let i = 0; i < clips.length; i += 1) {
    for (let j = i + 1; j < clips.length; j += 1) {
      const span = overlap(spanOf(clips[i]), spanOf(clips[j]));
      if (!span) continue;
      push({
        code,
        severity: 'error',
        message: message(clips[i], clips[j], span),
        clipIds: [clips[i].clipId, clips[j].clipId],
        clipId: clips[i].clipId,
        characterInstanceId: instance.characterInstanceId,
        frame: span.start,
      });
    }
  }
}

function validatePoseClip(
  clip: PoseClip,
  instance: CharacterInstanceLike,
  asset: CharacterAssetLike,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  const mode = clip.mode ?? instance.defaultAnimationMode;
  const profile = modeProfile(asset, mode);
  if (!profile) {
    push({
      code: 'clip_mode_mismatch',
      severity: 'error',
      message: `${clipLabel(clip)} 按${mode === 'image' ? '图片' : '骨骼'}模式绑定，但人物素材「${asset.name}」未配置该模式。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
    return;
  }
  const pose = profile.poses.find((item) => item.poseId === clip.poseId) ?? null;
  if (!pose) {
    push({
      code: 'pose_missing',
      severity: 'error',
      message: `${clipLabel(clip)} 引用的${mode === 'image' ? '图片' : '骨骼'}姿态不存在：${clip.poseId}`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  } else if (pose.enabled === false) {
    push({
      code: 'pose_disabled',
      severity: 'error',
      message: `姿态「${pose.name ?? pose.poseId}」已停用，${clipLabel(clip)} 无法播放。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  }
}

function validateSequenceClip(
  clip: SequenceClip,
  asset: CharacterAssetLike,
  fileExists: (assetId: string, file: string) => boolean,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  const profile = asset.image ?? null;
  if (!profile) {
    push({
      code: 'clip_mode_mismatch',
      severity: 'error',
      message: `${clipLabel(clip)} 需要图片模式，但人物素材「${asset.name}」未配置图片模式。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
    });
    return;
  }
  const sequence = profile.sequences.find((item) => item.sequenceId === clip.sequenceId) ?? null;
  if (!sequence) {
    push({
      code: 'sequence_missing',
      severity: 'error',
      message: `${clipLabel(clip)} 引用的图片序列不存在：${clip.sequenceId}`,
      assetId: asset.assetId,
      clipId: clip.clipId,
    });
    return;
  }
  if (sequence.enabled === false) {
    push({
      code: 'sequence_missing',
      severity: 'error',
      message: `图片序列「${sequence.name ?? sequence.sequenceId}」已停用，${clipLabel(clip)} 无法播放。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
    });
  }
  const range = sequenceFrameRange(sequence);
  for (let index = range.start; index <= range.end; index += 1) {
    const frame = sequence.frames[index];
    if (!frame) continue;
    if (frame.image && !fileExists(asset.assetId, frame.image)) {
      push({
        code: 'sequence_frame_missing',
        severity: 'error',
        message: `图片序列「${sequence.name ?? sequence.sequenceId}」第 ${index + 1} 帧文件缺失：${frame.image}`,
        assetId: asset.assetId,
        clipId: clip.clipId,
      });
    }
  }
}

function validateMotionClip(
  clip: RigMotionClipLike,
  instance: CharacterInstanceLike,
  asset: CharacterAssetLike,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  const rig = asset.rig ?? null;
  if (!rig) {
    push({
      code: 'clip_mode_mismatch',
      severity: 'error',
      message: `${clipLabel(clip)} 需要骨骼模式，但人物素材「${asset.name}」未配置骨骼模式。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
    return;
  }
  const motion = rig.motions.find((item) => item.motionId === clip.motionId) ?? null;
  if (!motion) {
    push({
      code: 'clip_resource_missing',
      severity: 'error',
      message: `${clipLabel(clip)} 引用的骨骼动作不存在：${clip.motionId}`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
    return;
  }
  if (motion.enabled === false) {
    push({
      code: 'clip_resource_missing',
      severity: 'error',
      message: `骨骼动作「${motion.name ?? motion.motionId}」已停用，${clipLabel(clip)} 无法播放。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  }
  const targetIssues = validateMotionTargets({ motion, bones: rig.bones, layers: rig.layers, clipId: clip.clipId });
  for (const item of targetIssues) {
    push({
      code: item.code,
      severity: item.severity,
      message: item.message,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  }
}

const TRANSFORM_PROPERTY_NAMES: ReadonlySet<string> = new Set(['x', 'y', 'scale', 'rotation', 'depth']);
const TRANSFORM_PROPERTY_TEXT: Record<string, string> = {
  x: 'X 位移',
  y: 'Y 位移',
  scale: '缩放',
  rotation: '旋转',
  depth: '深度',
};

function validateTransformClip(
  clip: TransformClipLike,
  characterById: ReadonlyMap<string, CharacterInstanceLike>,
  objectById: ReadonlyMap<string, ObjectInstanceLike>,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  const targetKind = clip.targetKind ?? 'character';
  if (targetKind === 'character') {
    if (!characterById.has(clip.targetId)) {
      push({
        code: 'clip_resource_missing',
        severity: 'error',
        message: `变换 Clip「${clip.clipId}」引用的人物实例不存在：${clip.targetId}`,
        clipId: clip.clipId,
        characterInstanceId: clip.targetId,
      });
      return;
    }
  } else if (!objectById.has(clip.targetId)) {
    push({
      code: 'clip_resource_missing',
      severity: 'error',
      message: `变换 Clip「${clip.clipId}」引用的对象实例不存在：${clip.targetId}`,
      clipId: clip.clipId,
    });
    return;
  }
  const characterRef = targetKind === 'character' ? { characterInstanceId: clip.targetId } : {};
  if (clip.keyframes.length === 0) {
    push({
      code: 'clip_transform_empty',
      severity: 'warning',
      message: `变换 Clip「${clip.clipId}」没有任何关键帧，不会改变目标变换。`,
      clipId: clip.clipId,
      ...characterRef,
    });
    return;
  }
  for (let index = 0; index < clip.keyframes.length; index += 1) {
    const keyframe = clip.keyframes[index];
    if (!keyframe) continue;
    if (!TRANSFORM_PROPERTY_NAMES.has(keyframe.property)) {
      push({
        code: 'clip_transform_invalid',
        severity: 'error',
        message: `变换 Clip「${clip.clipId}」的第 ${index + 1} 个关键帧使用了未知属性：${keyframe.property}`,
        clipId: clip.clipId,
        ...characterRef,
      });
      continue;
    }
    if (keyframe.property === 'scale' && !(keyframe.value > 0)) {
      push({
        code: 'clip_transform_invalid',
        severity: 'error',
        message: `变换 Clip「${clip.clipId}」第 ${index + 1} 个关键帧（${TRANSFORM_PROPERTY_TEXT.scale}）的值必须大于 0：${keyframe.value}`,
        clipId: clip.clipId,
        ...characterRef,
      });
    }
    if (keyframe.frame >= clip.durationFrames) {
      push({
        code: 'clip_transform_keyframe_out_of_range',
        severity: 'warning',
        message: `变换 Clip「${clip.clipId}」的关键帧（帧 ${keyframe.frame}）超出 Clip 时长 ${clip.durationFrames} 帧，不会在活跃区间内生效。`,
        clipId: clip.clipId,
        ...characterRef,
      });
    }
  }
}

function validateDialogueClip(
  clip: DialogueClip,
  characterById: ReadonlyMap<string, CharacterInstanceLike>,
  assets: EvaluatorAssetBundle,
  push: (issue: Omit<StageValidationIssue, 'sceneId'>) => void,
): void {
  if (!clip.characterInstanceId) return;
  const instance = characterById.get(clip.characterInstanceId) ?? null;
  if (!instance) {
    push({
      code: 'clip_resource_missing',
      severity: 'error',
      message: `对白 Clip「${clip.clipId}」引用的人物实例不存在：${clip.characterInstanceId}`,
      clipId: clip.clipId,
      characterInstanceId: clip.characterInstanceId,
    });
    return;
  }
  if (!clip.poseId) return;
  const asset = assets.characters[instance.characterId] ?? null;
  if (!asset) return;
  const profile = modeProfile(asset, instance.defaultAnimationMode);
  if (!profile) return; // profile_missing 已报告
  const pose = profile.poses.find((item) => item.poseId === clip.poseId) ?? null;
  if (!pose) {
    push({
      code: 'pose_missing',
      severity: 'error',
      message: `对白 Clip「${clip.clipId}」绑定的${instance.defaultAnimationMode === 'image' ? '图片' : '骨骼'}姿态不存在：${clip.poseId}`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  } else if (pose.enabled === false) {
    push({
      code: 'pose_disabled',
      severity: 'error',
      message: `对白 Clip「${clip.clipId}」绑定的姿态「${pose.name ?? pose.poseId}」已停用。`,
      assetId: asset.assetId,
      clipId: clip.clipId,
      characterInstanceId: instance.characterInstanceId,
    });
  }
}
