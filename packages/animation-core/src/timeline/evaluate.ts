import {
  mouthStateAtFrame,
  type MouthState,
} from '../character/transform';
import { computeInteractionPlacement, interactionCharacterZ, Z_SORT_OFFSETS } from '../interaction/interaction';
import {
  composeTRS,
  multiply,
  translation,
  type AffineMatrix,
} from '../math/affine';
import {
  depthScaleFactor,
  depthSortBias,
  depthVerticalOffset,
  normalizeDepth,
} from '../math/depth';
import { sampleMotion } from '../motion/motion';
import { sampleTransformClip, type TransformValues } from '../motion/transform';
import { resolveRigLayers, validateMotionTargets } from '../rig/rig';
import { mouthStateFromEnvelope, type MouthSource } from './mouthEnvelope';
import { selectSequenceFrame } from './sequence';
import {
  imageSourceKey,
  type CharacterAssetLike,
  type CharacterInstanceLike,
  type CharacterModeLike,
  type DialogueClipLike,
  type EvaluatedCharacterState,
  type EvaluatedFrameState,
  type EvaluatedLayer,
  type EvaluatedObjectState,
  type EvaluatedSubtitle,
  type EvaluatorAssetBundle,
  type FrameIssue,
  type ImagePoseLike,
  type ImageSequenceLike,
  type InteractionInstanceLike,
  type ObjectAnchorLike,
  type ObjectInstanceLike,
  type ProjectStageLike,
  type PropAssetLike,
  type RigMotionClipLike,
  type RigProfileLike,
  type StageClipLike,
  type StageSceneLike,
  type TransformClipLike,
} from './types';

/**
 * 统一运行时求值器（PRD 8）：给定舞台、已解析素材集合、场景与整数帧，
 * 返回该帧完整的图层绘制指令（含 2D 仿射矩阵）、人物状态、遮挡排序与字幕。
 *
 * 纯函数：不读时钟、不用随机数、不依赖上一帧；预览（Web）与导出（Remotion）
 * 共用同一函数，因此任意跳帧都得到完全相同的结果。
 *
 * 每帧解析顺序（PRD 8.2）：
 *   模式 → 基础姿态 → 动作 Clip → Interaction/锚点 → 实例变换 → 统一渲染状态
 */

export const MIN_SCENE_DURATION_FRAMES = 60;
export const DEFAULT_SCENE_TAIL_FRAMES = 30;

export function normalizeFrame(frame: number): number {
  if (!Number.isFinite(frame)) return 0;
  return Math.max(0, Math.floor(frame));
}

/** 整数帧 → 秒（只用于显示与外部接口，不参与求值）。 */
export function frameToSeconds(frame: number, fps: number): number {
  return normalizeFrame(frame) / fps;
}

export function secondsToFrame(seconds: number, fps: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.round(seconds * fps));
}

export function formatTimecode(frame: number, fps: number): string {
  const safeFps = fps > 0 ? Math.floor(fps) : 30;
  const normalized = normalizeFrame(frame);
  const totalSeconds = Math.floor(normalized / safeFps);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const frames = normalized % safeFps;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

export function isClipActive(clip: { startFrame: number; durationFrames: number }, frame: number): boolean {
  return frame >= clip.startFrame && frame < clip.startFrame + clip.durationFrames;
}

/** 场景时长：最后一个 Clip 结束 + 尾部留白，至少 MIN_SCENE_DURATION_FRAMES。 */
export function sceneDurationFrames(
  scene: { clips: readonly { startFrame: number; durationFrames: number }[] },
  tailFrames: number = DEFAULT_SCENE_TAIL_FRAMES,
): number {
  const end = scene.clips.reduce((max, clip) => Math.max(max, clip.startFrame + clip.durationFrames), 0);
  const tail = Number.isFinite(tailFrames) ? Math.max(0, Math.floor(tailFrames)) : DEFAULT_SCENE_TAIL_FRAMES;
  return Math.max(MIN_SCENE_DURATION_FRAMES, end + tail);
}

export function projectDurationFrames(
  stage: { scenes: readonly { clips: readonly { startFrame: number; durationFrames: number }[] }[] },
  tailFrames: number = DEFAULT_SCENE_TAIL_FRAMES,
): number {
  return stage.scenes.reduce((total, scene) => total + sceneDurationFrames(scene, tailFrames), 0);
}

function pickLatest<T extends { startFrame: number; clipId: string }>(clips: readonly T[]): T | null {
  let best: T | null = null;
  for (const clip of clips) {
    if (!best) {
      best = clip;
      continue;
    }
    if (clip.startFrame > best.startFrame || (clip.startFrame === best.startFrame && clip.clipId < best.clipId)) {
      best = clip;
    }
  }
  return best;
}

/** 当前帧生效的对白：半开区间 [start, start+dur)；后开始者优先，同起点按 clipId 最小者优先。 */
export function activeDialogueAtFrame(scene: Pick<StageSceneLike, 'clips'>, frame: number): DialogueClipLike | null {
  const active = scene.clips.filter(
    (clip): clip is DialogueClipLike => clip.type === 'dialogue' && isClipActive(clip, frame),
  );
  return pickLatest(active);
}

export interface EvaluateOptions {
  stage: ProjectStageLike;
  assets: EvaluatorAssetBundle;
  sceneId: string;
  frame: number;
  fps?: number;
  tailFrames?: number;
  mouthCycleFrames?: number;
  audioEnvelopes?: Readonly<Record<string, readonly number[]>>;
  logicalWidth?: number;
  logicalHeight?: number;
}

const MODE_LABELS: Record<CharacterModeLike, string> = { image: '图片模式', rig: '骨骼模式' };

function instanceMatrix(
  placement: { x: number; y: number; scale: number; rotation: number },
  anchorX: number,
  anchorY: number,
  flipX = false,
): AffineMatrix {
  const scaleX = flipX ? -placement.scale : placement.scale;
  return multiply(composeTRS(placement.x, placement.y, placement.rotation, scaleX, placement.scale), translation(-anchorX, -anchorY));
}

interface InteractionContext {
  interaction: InteractionInstanceLike;
  object: ObjectInstanceLike | null;
  prop: PropAssetLike | null;
  anchor: ObjectAnchorLike | null;
  objectAnchor: { anchorX: number; anchorY: number };
  /** 对象动画缩放 × 深度缩放倍率（与对象图层矩阵一致）。 */
  objectScale: number;
}

/** 对象在本帧叠加变换 Clip 与深度折算后的有效几何。 */
interface EffectiveObjectFrame {
  /** 有效实例值（y 尚未叠加深度纵向偏移）。 */
  object: ObjectInstanceLike;
  /** 动画缩放 × 深度缩放倍率。 */
  scale: number;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolveInteractionContext(
  interaction: InteractionInstanceLike,
  scene: StageSceneLike,
  assets: EvaluatorAssetBundle,
  issues: FrameIssue[],
  frame: number,
  objectFrames: ReadonlyMap<string, EffectiveObjectFrame>,
): InteractionContext {
  const frameObject = objectFrames.get(interaction.objectInstanceId) ?? null;
  const object =
    frameObject?.object ?? scene.objects.find((item) => item.objectInstanceId === interaction.objectInstanceId) ?? null;
  if (!object) {
    issues.push({
      code: 'interaction_object_missing',
      severity: 'error',
      message: `交互「${interaction.interactionId}」绑定的对象实例不存在：${interaction.objectInstanceId}`,
      interactionId: interaction.interactionId,
      frame,
    });
    return { interaction, object: null, prop: null, anchor: null, objectAnchor: { anchorX: 0.5, anchorY: 1 }, objectScale: 1 };
  }
  const prop = assets.props[object.assetId] ?? null;
  if (!prop) {
    issues.push({
      code: 'material_missing',
      severity: 'error',
      message: `交互绑定的对象素材不存在：${object.assetId}`,
      assetId: object.assetId,
      interactionId: interaction.interactionId,
      frame,
    });
  }
  const objectAnchor = { anchorX: prop?.anchorX ?? 0.5, anchorY: prop?.anchorY ?? 1 };
  let anchor: ObjectAnchorLike | null = null;
  if (prop && interaction.objectAnchorId) {
    anchor = prop.anchors.find((item) => item.anchorId === interaction.objectAnchorId) ?? null;
  }
  if (!anchor) {
    issues.push({
      code: 'interaction_anchor_missing',
      severity: 'error',
      message: interaction.objectAnchorId
        ? `对象素材「${prop?.name ?? object.assetId}」上找不到交互锚点：${interaction.objectAnchorId}`
        : `交互「${interaction.interactionId}」未绑定对象锚点。`,
      assetId: object.assetId,
      interactionId: interaction.interactionId,
      frame,
    });
  }
  if (interaction.zRelation === 'between' && !prop?.occlusion?.front) {
    issues.push({
      code: 'occlusion_layer_missing',
      severity: 'warning',
      message: `交互「${interaction.interactionId}」要求夹层遮挡，但对象「${prop?.name ?? object.assetId}」没有前景遮挡层，人物将按最前层渲染。`,
      assetId: object.assetId,
      interactionId: interaction.interactionId,
      frame,
    });
  }
  return {
    interaction,
    object,
    prop,
    anchor,
    objectAnchor,
    objectScale: frameObject ? frameObject.scale : depthScaleFactor(normalizeDepth(object.depth)),
  };
}

function missingAssetCharacter(instance: CharacterInstanceLike): EvaluatedCharacterState {
  return {
    characterInstanceId: instance.characterInstanceId,
    characterId: instance.characterId,
    name: instance.name,
    visible: instance.visible,
    mode: 'none',
    poseId: null,
    sequenceId: null,
    motionId: null,
    interactionId: null,
    mouthState: 'closed',
    mouthSource: 'silent',
    mouthType: 'none',
    isSpeaking: false,
    activeDialogueId: null,
    x: instance.x,
    y: instance.y,
    scale: instance.scale,
    rotation: instance.rotation,
    depth: normalizeDepth(instance.depth),
    flipX: instance.flipX === true,
  };
}

export function evaluateStageFrame(options: EvaluateOptions): EvaluatedFrameState | null {
  const { stage, assets } = options;
  const scene = stage.scenes.find((item) => item.sceneId === options.sceneId);
  if (!scene) return null;

  const fps = options.fps && options.fps > 0 ? options.fps : 30;
  const frame = normalizeFrame(options.frame);
  const logicalWidth = options.logicalWidth ?? 1080;
  const logicalHeight = options.logicalHeight ?? 1920;
  const durationFrames = sceneDurationFrames(scene, options.tailFrames);
  const issues: FrameIssue[] = [];

  const fileExists = (assetId: string, file: string): boolean => {
    if (!assets.files) return true;
    const set = assets.files[assetId];
    if (!set) return true;
    return set.has(file);
  };

  const pushFileIssue = (
    code: string,
    severity: 'error' | 'warning',
    assetId: string,
    file: string,
    label: string,
    extra: Partial<FrameIssue> = {},
  ): void => {
    if (fileExists(assetId, file)) return;
    issues.push({
      code,
      severity,
      message: `${label} 的文件缺失：${file}`,
      assetId,
      frame,
      ...extra,
    });
  };

  const activeClips = scene.clips.filter((clip) => isClipActive(clip, frame));
  const activeDialogue = activeDialogueAtFrame(scene, frame);

  // ── 字幕：对白优先；无对白时取独立的 subtitle Clip ──
  let subtitle: EvaluatedSubtitle | null = null;
  if (activeDialogue) {
    const speakerInstance = activeDialogue.characterInstanceId
      ? scene.characters.find((item) => item.characterInstanceId === activeDialogue.characterInstanceId) ?? null
      : null;
    subtitle = {
      source: 'dialogue',
      id: activeDialogue.clipId,
      text: activeDialogue.text,
      speakerName: (activeDialogue.speakerName ?? '').trim() || speakerInstance?.name || '',
    };
  } else {
    const subtitleClips = activeClips.filter(
      (clip): clip is Extract<StageClipLike, { type: 'subtitle' }> => clip.type === 'subtitle',
    );
    const picked = pickLatest(subtitleClips);
    if (picked) subtitle = { source: 'subtitle', id: picked.clipId, text: picked.text, speakerName: '' };
  }

  // ── 背景 ──
  let background: EvaluatedFrameState['background'] = null;
  if (scene.backgroundAssetId) {
    const sceneAsset = assets.scenes[scene.backgroundAssetId] ?? null;
    if (!sceneAsset) {
      issues.push({
        code: 'material_missing',
        severity: 'error',
        message: `场景「${scene.name}」引用的背景素材不存在：${scene.backgroundAssetId}`,
        assetId: scene.backgroundAssetId,
        frame,
      });
    } else if (!sceneAsset.background?.file) {
      issues.push({
        code: 'image_missing',
        severity: 'error',
        message: `场景素材「${sceneAsset.name ?? sceneAsset.assetId}」尚未设置背景图。`,
        assetId: sceneAsset.assetId,
        frame,
      });
    } else {
      background = { assetId: sceneAsset.assetId, file: sceneAsset.background.file };
      pushFileIssue('image_missing', 'error', sceneAsset.assetId, sceneAsset.background.file, `场景「${scene.name}」的背景图`);
    }
  }

  const layers: EvaluatedLayer[] = [];
  const objects: EvaluatedObjectState[] = [];
  const characters: EvaluatedCharacterState[] = [];

  // ── 实例变换 Clip：按目标归组，同目标多 Clip 重叠时按 clipId 最小者确定性求值 ──
  const transformClipsByTarget = new Map<string, TransformClipLike[]>();
  for (const clip of activeClips) {
    if (clip.type !== 'transform') continue;
    const key = `${clip.targetKind ?? 'character'}:${clip.targetId}`;
    const list = transformClipsByTarget.get(key) ?? [];
    list.push(clip);
    transformClipsByTarget.set(key, list);
  }
  const resolveTransformValues = (
    kind: 'character' | 'object',
    targetId: string,
    targetLabel: string,
  ): TransformValues => {
    const list = transformClipsByTarget.get(`${kind}:${targetId}`);
    if (!list || list.length === 0) return {};
    const sorted = list.slice().sort((a, b) => a.clipId.localeCompare(b.clipId));
    const picked = sorted[0] as TransformClipLike;
    if (sorted.length > 1) {
      issues.push({
        code: 'clip_transform_overlap',
        severity: 'error',
        message: `${targetLabel}在帧 ${frame} 同时存在 ${sorted.length} 个变换 Clip，已按 clipId 最小者求值。`,
        clipIds: sorted.map((clip) => clip.clipId),
        clipId: picked.clipId,
        ...(kind === 'character' ? { characterInstanceId: targetId } : {}),
        frame,
      });
    }
    return sampleTransformClip(picked, frame);
  };

  // ── 对象与道具层（主体 / 后遮挡层 / 前遮挡层） ──
  const objectFrames = new Map<string, EffectiveObjectFrame>();
  for (const object of scene.objects) {
    const transform = resolveTransformValues('object', object.objectInstanceId, `对象「${object.name}」`);
    const objectX = finiteOr(transform.x, object.x);
    const objectInstanceY = finiteOr(transform.y, object.y);
    const objectRotation = finiteOr(transform.rotation, object.rotation);
    const objectAnimScale = positiveOr(transform.scale, 1);
    const objectDepth = normalizeDepth(transform.depth !== undefined ? transform.depth : object.depth);
    const objectFlipX = object.flipX === true;
    const objectScale = objectAnimScale * depthScaleFactor(objectDepth);
    const objectY = objectInstanceY + depthVerticalOffset(objectDepth);
    const objectSortZ = object.zIndex + depthSortBias(objectDepth);
    objects.push({
      objectInstanceId: object.objectInstanceId,
      assetId: object.assetId,
      visible: object.visible,
      x: objectX,
      y: objectInstanceY,
      width: object.width,
      height: object.height,
      rotation: objectRotation,
      depth: objectDepth,
      flipX: objectFlipX,
      zIndex: objectSortZ,
    });
    objectFrames.set(object.objectInstanceId, {
      object: { ...object, x: objectX, y: objectInstanceY, rotation: objectRotation, depth: objectDepth },
      scale: objectScale,
    });
    if (!object.visible) continue;
    const prop = assets.props[object.assetId] ?? null;
    if (!prop) {
      issues.push({
        code: 'material_missing',
        severity: 'error',
        message: `对象「${object.name}」引用的道具素材不存在：${object.assetId}`,
        assetId: object.assetId,
        frame,
      });
      continue;
    }
    if (!prop.image?.file) {
      issues.push({
        code: 'image_missing',
        severity: 'error',
        message: `道具素材「${prop.name ?? prop.assetId}」尚未设置主图。`,
        assetId: prop.assetId,
        frame,
      });
    } else {
      const anchorX = prop.anchorX ?? 0.5;
      const anchorY = prop.anchorY ?? 1;
      const matrix = instanceMatrix(
        { x: objectX, y: objectY, scale: objectScale, rotation: objectRotation },
        anchorX * object.width,
        anchorY * object.height,
        objectFlipX,
      );
      const pushPropLayer = (file: string, zOffset: number, role: 'main' | 'back' | 'front', label: string): void => {
        pushFileIssue('image_missing', 'error', prop.assetId, file, label);
        layers.push({
          kind: 'object',
          assetId: prop.assetId,
          file,
          width: object.width,
          height: object.height,
          matrix,
          opacity: 1,
          zIndex: objectSortZ + zOffset,
          ownerId: object.objectInstanceId,
          role,
        });
      };
      if (prop.occlusion?.back) pushPropLayer(prop.occlusion.back, Z_SORT_OFFSETS.propBack, 'back', `道具「${prop.name ?? prop.assetId}」后遮挡层`);
      pushPropLayer(prop.image.file, Z_SORT_OFFSETS.propMain, 'main', `道具「${prop.name ?? prop.assetId}」主图`);
      if (prop.occlusion?.front) pushPropLayer(prop.occlusion.front, Z_SORT_OFFSETS.propFront, 'front', `道具「${prop.name ?? prop.assetId}」前遮挡层`);
    }
  }

  // ── 人物 ──
  for (const instance of scene.characters) {
    if (!instance.visible) {
      characters.push(missingAssetCharacter(instance));
      continue;
    }
    const asset = assets.characters[instance.characterId] ?? null;
    if (!asset) {
      issues.push({
        code: 'material_missing',
        severity: 'error',
        message: `人物实例「${instance.name}」引用的人物素材不存在：${instance.characterId}`,
        assetId: instance.characterId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
      characters.push(missingAssetCharacter(instance));
      continue;
    }
    if (!asset.image && !asset.rig) {
      issues.push({
        code: 'profile_missing',
        severity: 'error',
        message: `人物素材「${asset.name}」尚未配置图片模式或骨骼模式。`,
        assetId: asset.assetId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }

    const charClips = activeClips.filter(
      (clip): clip is StageClipLike & { characterInstanceId: string } =>
        'characterInstanceId' in clip && clip.characterInstanceId === instance.characterInstanceId,
    );
    const poseClips = charClips
      .filter((clip): clip is Extract<StageClipLike, { type: 'pose' }> => clip.type === 'pose')
      .sort((a, b) => a.clipId.localeCompare(b.clipId));
    const sequenceClips = charClips
      .filter((clip): clip is Extract<StageClipLike, { type: 'sequence' }> => clip.type === 'sequence')
      .sort((a, b) => a.clipId.localeCompare(b.clipId));
    const motionClips = charClips
      .filter((clip): clip is RigMotionClipLike => clip.type === 'rig_motion')
      .sort((a, b) => a.clipId.localeCompare(b.clipId));
    const interactionClips = charClips
      .filter((clip): clip is Extract<StageClipLike, { type: 'interaction' }> => clip.type === 'interaction')
      .sort((a, b) => a.clipId.localeCompare(b.clipId));

    const poseClip = poseClips[0] ?? null;
    if (poseClips.length > 1) {
      issues.push({
        code: 'clip_pose_overlap',
        severity: 'error',
        message: `人物「${instance.name}」在帧 ${frame} 同时存在 ${poseClips.length} 个姿态 Clip，已按 clipId 最小者求值。`,
        clipIds: poseClips.map((clip) => clip.clipId),
        clipId: poseClip?.clipId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }
    const sequenceClip = sequenceClips[0] ?? null;
    if (sequenceClips.length > 1) {
      issues.push({
        code: 'clip_pose_overlap',
        severity: 'error',
        message: `人物「${instance.name}」在帧 ${frame} 同时运行 ${sequenceClips.length} 个图片序列，已按 clipId 最小者求值。`,
        clipIds: sequenceClips.map((clip) => clip.clipId),
        clipId: sequenceClip?.clipId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }
    const motionClip = motionClips[0] ?? null;
    if (motionClips.length > 1) {
      issues.push({
        code: 'motion_overlap',
        severity: 'error',
        message: `人物「${instance.name}」在帧 ${frame} 同时运行 ${motionClips.length} 个骨骼动作，已按 clipId 最小者求值。`,
        clipIds: motionClips.map((clip) => clip.clipId),
        clipId: motionClip?.clipId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }
    const interactionClip = interactionClips[0] ?? null;
    if (interactionClips.length > 1) {
      issues.push({
        code: 'interaction_overlap',
        severity: 'error',
        message: `人物「${instance.name}」在帧 ${frame} 同时存在 ${interactionClips.length} 个交互 Clip，一个角色同一时刻只能有一个主交互。`,
        clipIds: interactionClips.map((clip) => clip.clipId),
        clipId: interactionClip?.clipId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }
    let interaction: InteractionInstanceLike | null = null;
    if (interactionClip) {
      const found = scene.interactions.find((item) => item.interactionId === interactionClip.interactionId) ?? null;
      if (!found) {
        issues.push({
          code: 'clip_resource_missing',
          severity: 'error',
          message: `交互 Clip「${interactionClip.clipId}」引用的交互定义不存在：${interactionClip.interactionId}`,
          clipId: interactionClip.clipId,
          characterInstanceId: instance.characterInstanceId,
          frame,
        });
      } else if (found.characterInstanceId !== instance.characterInstanceId) {
        issues.push({
          code: 'clip_mode_mismatch',
          severity: 'error',
          message: `交互 Clip「${interactionClip.clipId}」绑定的人物实例与交互定义「${found.interactionId}」不一致。`,
          clipId: interactionClip.clipId,
          interactionId: found.interactionId,
          characterInstanceId: instance.characterInstanceId,
          frame,
        });
      } else {
        interaction = found;
      }
    }

    // ── 说话状态与嘴型 ──
    const isSpeaking = activeDialogue !== null && activeDialogue.characterInstanceId === instance.characterInstanceId;
    let mouthState: MouthState = 'closed';
    let mouthSource: MouthSource = 'silent';
    if (isSpeaking && activeDialogue) {
      const envelope = activeDialogue.audioAssetId ? options.audioEnvelopes?.[activeDialogue.audioAssetId] : undefined;
      if (envelope && envelope.length > 0) {
        mouthState = mouthStateFromEnvelope(envelope, frame - activeDialogue.startFrame);
        mouthSource = 'audio';
      } else {
        mouthState = mouthStateAtFrame(frame - activeDialogue.startFrame, true, options.mouthCycleFrames);
        mouthSource = 'cycle';
      }
    }

    // ── 模式判定：不做猜测；冲突报错并按图片模式确定性求值 ──
    const poseMode: CharacterModeLike | null = poseClip ? poseClip.mode ?? instance.defaultAnimationMode : null;
    const imageSignals: string[] = [];
    const rigSignals: string[] = [];
    if (poseClip && poseMode) (poseMode === 'image' ? imageSignals : rigSignals).push(poseClip.clipId);
    if (sequenceClip) imageSignals.push(sequenceClip.clipId);
    if (motionClip) rigSignals.push(motionClip.clipId);
    if (interaction) (interaction.mode === 'image' ? imageSignals : rigSignals).push(interactionClip?.clipId ?? interaction.interactionId);
    let mode: CharacterModeLike | 'none';
    if (imageSignals.length > 0 && rigSignals.length > 0) {
      mode = 'image';
      issues.push({
        code: 'clip_mode_mismatch',
        severity: 'error',
        message: `人物「${instance.name}」在帧 ${frame} 同时存在图片模式与骨骼模式的动作/交互，同一人物同一帧只能有一种有效动画模式。`,
        clipIds: [...imageSignals, ...rigSignals],
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    } else if (imageSignals.length > 0) {
      mode = 'image';
    } else if (rigSignals.length > 0) {
      mode = 'rig';
    } else {
      mode = asset.image || asset.rig ? instance.defaultAnimationMode : 'none';
    }
    const activeInteraction = interaction && interaction.mode === mode ? interaction : null;
    if (interaction && interaction.mode !== mode) {
      issues.push({
        code: 'clip_mode_mismatch',
        severity: 'error',
        message: `交互「${interaction.interactionId}」按${MODE_LABELS[interaction.mode]}求值，但人物当前有效模式为${MODE_LABELS[mode as CharacterModeLike] ?? '无'}。`,
        clipId: interactionClip?.clipId,
        interactionId: interaction.interactionId,
        characterInstanceId: instance.characterInstanceId,
        frame,
      });
    }
    const dialoguePoseId = isSpeaking && activeDialogue?.poseId ? activeDialogue.poseId : null;
    const transform = resolveTransformValues('character', instance.characterInstanceId, `人物「${instance.name}」`);
    const baseX = finiteOr(transform.x, instance.x);
    const baseY = finiteOr(transform.y, instance.y);
    const baseScale = positiveOr(transform.scale, instance.scale);
    const baseRotation = finiteOr(transform.rotation, instance.rotation);
    const charDepth = normalizeDepth(transform.depth !== undefined ? transform.depth : instance.depth);
    const charFlipX = instance.flipX === true;
    const charDepthScale = depthScaleFactor(charDepth);
    const charDepthY = depthVerticalOffset(charDepth);
    const depthSort = depthSortBias(charDepth);

    // ── Interaction 上下文（锚点 → 世界坐标、遮挡关系） ──
    let interactionContext: InteractionContext | null = null;
    let charZ = instance.zIndex + depthSort;
    if (activeInteraction && interactionClip) {
      interactionContext = resolveInteractionContext(activeInteraction, scene, assets, issues, frame, objectFrames);
      if (interactionContext.object) {
        let relation = activeInteraction.zRelation;
        if (relation === 'between' && !interactionContext.prop?.occlusion?.front) relation = 'front';
        charZ = interactionCharacterZ(interactionContext.object.zIndex, relation) + depthSort;
      }
    }

    const state: EvaluatedCharacterState = {
      characterInstanceId: instance.characterInstanceId,
      characterId: instance.characterId,
      name: instance.name,
      visible: true,
      mode,
      poseId: null,
      sequenceId: null,
      motionId: null,
      interactionId: activeInteraction?.interactionId ?? null,
      mouthState,
      mouthSource,
      mouthType: 'none',
      isSpeaking,
      activeDialogueId: isSpeaking && activeDialogue ? activeDialogue.clipId : null,
      x: baseX,
      y: baseY,
      scale: baseScale,
      rotation: baseRotation,
      depth: charDepth,
      flipX: charFlipX,
    };

    const placeWithInteraction = (
      canvas: { width: number; height: number; anchorX: number; anchorY: number },
    ): { x: number; y: number; scale: number; rotation: number } => {
      // 2.5D 深度先折算进实例：纵向偏移 + 缩放倍率；交互对齐时再传播到对象锚点与接触向量。
      const depthPlacement = {
        x: baseX,
        y: baseY + charDepthY,
        scale: baseScale * charDepthScale,
        rotation: baseRotation,
      };
      if (!interactionContext || !interactionContext.object || !activeInteraction) {
        return depthPlacement;
      }
      const object = interactionContext.object;
      const objectDepth = normalizeDepth(object.depth);
      const result = computeInteractionPlacement({
        instance: { ...depthPlacement, flipX: charFlipX },
        object: { ...object, y: object.y + depthVerticalOffset(objectDepth) },
        objectAnchor: interactionContext.objectAnchor,
        objectTransform: { scale: interactionContext.objectScale, flipX: object.flipX === true },
        anchor: interactionContext.anchor,
        interaction: {
          contactX: activeInteraction.contactX,
          contactY: activeInteraction.contactY,
          offsetX: activeInteraction.offsetX,
          offsetY: activeInteraction.offsetY,
          rotation: activeInteraction.rotation,
          scaleMultiplier: activeInteraction.scaleMultiplier,
        },
        canvas,
      });
      return result.placement;
    };

    if (mode === 'image') {
      const profile = asset.image;
      if (!profile) {
        issues.push({
          code: 'profile_missing',
          severity: 'error',
          message: `人物「${asset.name}」未配置图片模式，无法按图片模式求值。`,
          assetId: asset.assetId,
          clipId: clipIdForModeIssue(poseClip, poseMode, sequenceClip, interactionClip),
          characterInstanceId: instance.characterInstanceId,
          frame,
        });
      } else {
        state.mouthType = profile.mouthType;
        const findPose = (poseId: string | null | undefined): ImagePoseLike | null =>
          poseId ? profile.poses.find((item) => item.poseId === poseId) ?? null : null;

        // 1) 动作 Clip：序列优先于基础姿态
        let wantedPoseId: string | null = null;
        if (activeInteraction) wantedPoseId = activeInteraction.holdPoseId;
        else if (poseMode === 'image' && poseClip) wantedPoseId = poseClip.poseId;
        else if (dialoguePoseId) wantedPoseId = dialoguePoseId;
        else wantedPoseId = profile.defaultPoseId ?? null;

        let effectiveSequence: { sequence: ImageSequenceLike; startFrame: number; speed: number; clipId?: string } | null = null;
        if (sequenceClip) {
          const sequence = profile.sequences.find((item) => item.sequenceId === sequenceClip.sequenceId) ?? null;
          if (!sequence) {
            issues.push({
              code: 'sequence_missing',
              severity: 'error',
              message: `人物「${asset.name}」不存在图片序列：${sequenceClip.sequenceId}`,
              assetId: asset.assetId,
              clipId: sequenceClip.clipId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          } else if (sequence.enabled === false) {
            issues.push({
              code: 'sequence_missing',
              severity: 'error',
              message: `图片序列「${sequence.name ?? sequence.sequenceId}」已停用。`,
              assetId: asset.assetId,
              clipId: sequenceClip.clipId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          } else {
            effectiveSequence = { sequence, startFrame: sequenceClip.startFrame, speed: sequenceClip.speed ?? 1, clipId: sequenceClip.clipId };
          }
        } else if (activeInteraction && activeInteraction.holdSequenceId) {
          const sequence = profile.sequences.find((item) => item.sequenceId === activeInteraction?.holdSequenceId) ?? null;
          if (!sequence) {
            issues.push({
              code: 'sequence_missing',
              severity: 'error',
              message: `交互保持序列不存在：${activeInteraction.holdSequenceId}`,
              assetId: asset.assetId,
              interactionId: activeInteraction.interactionId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          } else {
            effectiveSequence = { sequence, startFrame: interactionClip?.startFrame ?? frame, speed: 1 };
          }
        }

        let renderPose = true;
        if (effectiveSequence) {
          const { sequence } = effectiveSequence;
          const selection = selectSequenceFrame({
            sequence,
            projectFps: fps,
            clipStartFrame: effectiveSequence.startFrame,
            currentFrame: frame,
            speed: effectiveSequence.speed,
          });
          const finishedHoldPoseId = selection.finished
            ? activeInteraction
              ? activeInteraction.holdPoseId
              : sequence.endPoseId
            : null;
          if (finishedHoldPoseId) {
            // once 播完 → 显式切到结束姿态（交互保持姿态优先于序列的 endPoseId；几何以姿态画布为准）
            wantedPoseId = finishedHoldPoseId;
          } else {
            renderPose = false;
            state.sequenceId = sequence.sequenceId;
            const frameFile = sequence.frames[selection.frameIndex]?.image ?? '';
            if (!frameFile) {
              issues.push({
                code: 'sequence_frame_missing',
                severity: 'error',
                message: `图片序列「${sequence.name ?? sequence.sequenceId}」第 ${selection.frameIndex + 1} 帧为空。`,
                assetId: asset.assetId,
                clipId: effectiveSequence.clipId,
                characterInstanceId: instance.characterInstanceId,
                frame,
              });
            } else {
              pushFileIssue(
                'sequence_frame_missing',
                'error',
                asset.assetId,
                frameFile,
                `图片序列「${sequence.name ?? sequence.sequenceId}」第 ${selection.frameIndex + 1} 帧`,
                { clipId: effectiveSequence.clipId, characterInstanceId: instance.characterInstanceId },
              );
            }
            const placement = placeWithInteraction({
              width: sequence.width,
              height: sequence.height,
              anchorX: sequence.anchorX,
              anchorY: sequence.anchorY,
            });
            state.x = placement.x;
            state.y = placement.y;
            state.scale = placement.scale;
            state.rotation = placement.rotation;
            layers.push({
              kind: 'character',
              assetId: asset.assetId,
              file: frameFile,
              width: sequence.width,
              height: sequence.height,
              matrix: instanceMatrix(placement, sequence.anchorX, sequence.anchorY, charFlipX),
              opacity: 1,
              zIndex: charZ,
              ownerId: instance.characterInstanceId,
              role: 'sequence',
            });
          }
        }

        if (renderPose) {
          let pose = findPose(wantedPoseId);
          if (wantedPoseId && !pose) {
            const dialogueOnly = dialoguePoseId !== null && wantedPoseId === dialoguePoseId && !activeInteraction && !(poseMode === 'image' && poseClip);
            // 对白姿态可能属于骨骼模式：仅在实例默认模式为图片时才视为图片姿态缺失
            if (!dialogueOnly || instance.defaultAnimationMode === 'image') {
              issues.push({
                code: 'pose_missing',
                severity: 'error',
                message: `人物「${asset.name}」的图片模式中不存在姿态：${wantedPoseId}`,
                assetId: asset.assetId,
                clipId: poseMode === 'image' && poseClip ? poseClip.clipId : dialogueOnly ? activeDialogue?.clipId : undefined,
                interactionId: activeInteraction?.interactionId,
                characterInstanceId: instance.characterInstanceId,
                frame,
              });
            }
          } else if (pose && pose.enabled === false) {
            issues.push({
              code: 'pose_disabled',
              severity: 'error',
              message: `图片姿态「${pose.name ?? pose.poseId}」已停用。`,
              assetId: asset.assetId,
              clipId: poseMode === 'image' && poseClip ? poseClip.clipId : undefined,
              interactionId: activeInteraction?.interactionId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
            pose = null;
          }
          if (!pose && (!wantedPoseId || profile.poses.length > 0)) {
            const fallbackById = findPose(profile.defaultPoseId);
            let fallback = fallbackById && fallbackById.enabled !== false ? fallbackById : null;
            if (!fallback) fallback = profile.poses.find((item) => item.enabled !== false) ?? null;
            pose = fallback;
          }
          if (!pose) {
            if (profile.poses.length === 0) {
              issues.push({
                code: 'pose_missing',
                severity: 'error',
                message: `人物「${asset.name}」的图片模式没有任何可用姿态。`,
                assetId: asset.assetId,
                characterInstanceId: instance.characterInstanceId,
                frame,
              });
            }
          } else {
            state.poseId = pose.poseId;
            let file = pose.image;
            let role: 'pose' | 'mouth' = 'pose';
            if (profile.mouthType === 'overlay' && mouthState !== 'closed') {
              const mouthFile = pose.mouthImages?.[mouthState];
              if (mouthFile) {
                file = mouthFile;
                role = 'mouth';
              }
            }
            if (!file) {
              issues.push({
                code: 'image_missing',
                severity: 'error',
                message: `姿态「${pose.name ?? pose.poseId}」缺少整图。`,
                assetId: asset.assetId,
                characterInstanceId: instance.characterInstanceId,
                frame,
              });
            } else {
              pushFileIssue('image_missing', 'error', asset.assetId, file, `图片姿态「${pose.name ?? pose.poseId}」`, {
                characterInstanceId: instance.characterInstanceId,
              });
            }
            const placement = placeWithInteraction({
              width: pose.width,
              height: pose.height,
              anchorX: pose.anchorX,
              anchorY: pose.anchorY,
            });
            state.x = placement.x;
            state.y = placement.y;
            state.scale = placement.scale;
            state.rotation = placement.rotation;
            layers.push({
              kind: 'character',
              assetId: asset.assetId,
              file,
              width: pose.width,
              height: pose.height,
              matrix: instanceMatrix(placement, pose.anchorX, pose.anchorY, charFlipX),
              opacity: 1,
              zIndex: charZ,
              ownerId: instance.characterInstanceId,
              role,
            });
          }
        }
      }
    } else if (mode === 'rig') {
      const rig: RigProfileLike | undefined = asset.rig;
      if (!rig) {
        issues.push({
          code: 'profile_missing',
          severity: 'error',
          message: `人物「${asset.name}」未配置骨骼模式，无法按骨骼模式求值。`,
          assetId: asset.assetId,
          clipId: clipIdForModeIssue(poseClip, poseMode, sequenceClip, interactionClip),
          characterInstanceId: instance.characterInstanceId,
          frame,
        });
      } else {
        let wantedPoseId: string | null = null;
        if (activeInteraction) wantedPoseId = activeInteraction.holdPoseId;
        else if (poseMode === 'rig' && poseClip) wantedPoseId = poseClip.poseId;
        else if (dialoguePoseId) wantedPoseId = dialoguePoseId;
        else wantedPoseId = rig.defaultPoseId ?? null;

        const findRigPose = (poseId: string | null | undefined) =>
          poseId ? rig.poses.find((item) => item.poseId === poseId) ?? null : null;
        let pose = findRigPose(wantedPoseId);
        if (wantedPoseId && !pose) {
          const dialogueOnly = dialoguePoseId !== null && wantedPoseId === dialoguePoseId && !activeInteraction && !(poseMode === 'rig' && poseClip);
          if (!dialogueOnly || instance.defaultAnimationMode === 'rig') {
            issues.push({
              code: 'pose_missing',
              severity: 'error',
              message: `人物「${asset.name}」的骨骼模式中不存在姿态：${wantedPoseId}`,
              assetId: asset.assetId,
              clipId: poseMode === 'rig' && poseClip ? poseClip.clipId : dialogueOnly ? activeDialogue?.clipId : undefined,
              interactionId: activeInteraction?.interactionId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          }
        } else if (pose && pose.enabled === false) {
          issues.push({
            code: 'pose_disabled',
            severity: 'error',
            message: `骨骼姿态「${pose.name ?? pose.poseId}」已停用。`,
            assetId: asset.assetId,
            clipId: poseMode === 'rig' && poseClip ? poseClip.clipId : undefined,
            interactionId: activeInteraction?.interactionId,
            characterInstanceId: instance.characterInstanceId,
            frame,
          });
          pose = null;
        }
        if (!pose) {
          const fallbackById = findRigPose(rig.defaultPoseId);
          pose = fallbackById && fallbackById.enabled !== false ? fallbackById : rig.poses.find((item) => item.enabled !== false) ?? null;
        }
        state.poseId = pose?.poseId ?? null;

        let motionValues: Record<string, number> | null = null;
        if (motionClip) {
          const motion = rig.motions.find((item) => item.motionId === motionClip.motionId) ?? null;
          if (!motion) {
            issues.push({
              code: 'clip_resource_missing',
              severity: 'error',
              message: `人物「${asset.name}」不存在骨骼动作：${motionClip.motionId}`,
              assetId: asset.assetId,
              clipId: motionClip.clipId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          } else if (motion.enabled === false) {
            issues.push({
              code: 'clip_resource_missing',
              severity: 'error',
              message: `骨骼动作「${motion.name ?? motion.motionId}」已停用。`,
              assetId: asset.assetId,
              clipId: motionClip.clipId,
              characterInstanceId: instance.characterInstanceId,
              frame,
            });
          } else {
            const targetIssues = validateMotionTargets({
              motion,
              bones: rig.bones,
              layers: rig.layers,
              clipId: motionClip.clipId,
            });
            for (const item of targetIssues) {
              issues.push({
                code: item.code,
                severity: item.severity,
                message: item.message,
                assetId: asset.assetId,
                clipId: motionClip.clipId,
                characterInstanceId: instance.characterInstanceId,
                frame,
              });
            }
            const sample = sampleMotion(motion, {
              localFrame: frame - motionClip.startFrame,
              speed: motionClip.speed ?? 1,
              loop: motionClip.loop,
            });
            motionValues = sample.values;
            state.motionId = motion.motionId;
          }
        }

        const resolved = resolveRigLayers({
          bones: rig.bones,
          layers: rig.layers,
          pose,
          motionValues,
          mouthState,
        });
        const seenRigIssues = new Set<string>();
        for (const item of resolved.issues) {
          const dedupeKey = `${item.code}:${item.targetId ?? ''}`;
          if (seenRigIssues.has(dedupeKey)) continue;
          seenRigIssues.add(dedupeKey);
          issues.push({
            code: item.code,
            severity: item.severity,
            message: item.message,
            assetId: asset.assetId,
            characterInstanceId: instance.characterInstanceId,
            frame,
          });
        }

        const geometry = {
          width: rig.base.width,
          height: rig.base.height,
          anchorX: rig.base.anchorX,
          anchorY: rig.base.anchorY,
        };
        const placement = placeWithInteraction(geometry);
        state.x = placement.x;
        state.y = placement.y;
        state.scale = placement.scale;
        state.rotation = placement.rotation;
        const baseMatrix = instanceMatrix(placement, geometry.anchorX, geometry.anchorY, charFlipX);
        const visibleLayers = resolved.layers
          .filter((layer) => layer.visible)
          .sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order));
        visibleLayers.forEach((layer, rank) => {
          pushFileIssue('image_missing', 'error', asset.assetId, layer.file, `骨骼图层「${layer.layerId}」`, {
            characterInstanceId: instance.characterInstanceId,
          });
          layers.push({
            kind: 'character',
            assetId: asset.assetId,
            file: layer.file,
            width: layer.width,
            height: layer.height,
            matrix: multiply(baseMatrix, layer.rigMatrix),
            opacity: layer.opacity,
            zIndex: charZ + rank * Z_SORT_OFFSETS.rigLayerStep,
            ownerId: instance.characterInstanceId,
            role: 'rig',
          });
        });
      }
    }

    characters.push(state);
  }

  // 稳定排序：zIndex 升序；相同 zIndex 保持加入顺序（对象先于人物）
  const sortedLayers = layers
    .map((layer, index) => ({ layer, index }))
    .sort((a, b) => (a.layer.zIndex !== b.layer.zIndex ? a.layer.zIndex - b.layer.zIndex : a.index - b.index))
    .map((item) => item.layer);

  return {
    frame,
    fps,
    sceneId: scene.sceneId,
    sceneName: scene.name,
    durationFrames,
    logicalWidth,
    logicalHeight,
    background,
    layers: sortedLayers,
    characters,
    objects,
    subtitle,
    activeDialogue,
    issues,
  };
}

function clipIdForModeIssue(
  poseClip: Extract<StageClipLike, { type: 'pose' }> | null,
  poseMode: CharacterModeLike | null,
  sequenceClip: Extract<StageClipLike, { type: 'sequence' }> | null,
  interactionClip: Extract<StageClipLike, { type: 'interaction' }> | null,
): string | undefined {
  if (poseClip && poseMode) return poseClip.clipId;
  if (sequenceClip) return sequenceClip.clipId;
  if (interactionClip) return interactionClip.clipId;
  return undefined;
}

export { imageSourceKey };
export type { CharacterAssetLike };
