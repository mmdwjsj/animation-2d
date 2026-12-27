import type { MouthState } from '../character/transform';
import type { AffineMatrix } from '../math/affine';

/**
 * 结构化输入/输出类型（animation-core 零依赖：不 import shared，
 * shared 的 Zod 推断类型在结构上天然满足这些接口）。
 */

export type CharacterModeLike = 'image' | 'rig';
export type EasingLike = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
export type ZRelationLike = 'front' | 'behind' | 'between';

export interface ImagePoseLike {
  poseId: string;
  name?: string;
  categoryId?: string;
  enabled?: boolean;
  sortOrder?: number;
  image: string;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  mouthImages?: Partial<Record<MouthState, string>>;
  semantics?: readonly string[];
}

export interface ImageSequenceLike {
  sequenceId: string;
  name?: string;
  enabled?: boolean;
  frames: ReadonlyArray<{ image: string; duration?: number }>;
  fps?: number;
  loopMode: 'once' | 'loop';
  trimStartFrame?: number;
  trimEndFrame?: number | null;
  defaultPoseId?: string | null;
  endPoseId?: string | null;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  semantics?: readonly string[];
}

export interface InteractionAdaptationLike {
  adaptationId: string;
  name?: string;
  anchorRole?: string;
  mode: CharacterModeLike;
  poseId: string;
  sequenceId?: string | null;
  contactX: number;
  contactY: number;
  offsetX?: number;
  offsetY?: number;
  rotation?: number;
  scaleMultiplier?: number;
  zRelation?: ZRelationLike;
  semantics?: readonly string[];
}

export interface ImageProfileLike {
  mouthType: 'overlay' | 'baked' | 'none';
  defaultPoseId?: string | null;
  poses: readonly ImagePoseLike[];
  sequences: readonly ImageSequenceLike[];
  adaptations: readonly InteractionAdaptationLike[];
}

export interface RigBoneLike {
  boneId: string;
  name?: string;
  parentId: string | null;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export interface RigLayerLike {
  layerId: string;
  name?: string;
  file: string;
  width: number;
  height: number;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  boneId: string | null;
  zIndex: number;
  visible?: boolean;
  role?: string;
  mouthSlot?: MouthState | null;
}

export interface RigPoseOverrideLike {
  boneId: string;
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
}

export interface RigPoseLike {
  poseId: string;
  name?: string;
  categoryId?: string;
  enabled?: boolean;
  sortOrder?: number;
  overrides: readonly RigPoseOverrideLike[];
  layerVisibility?: Readonly<Record<string, boolean>>;
  semantics?: readonly string[];
}

export interface RigMotionKeyframeLike {
  frame: number;
  targetType: 'bone' | 'layer';
  targetId: string;
  property: string;
  value: number;
  easing: EasingLike;
}

export interface RigMotionLike {
  motionId: string;
  name?: string;
  enabled?: boolean;
  durationFrames: number;
  loop: boolean;
  startPoseId?: string | null;
  endPoseId?: string | null;
  keyframes: readonly RigMotionKeyframeLike[];
  semantics?: readonly string[];
}

export interface RigProfileLike {
  base: { width: number; height: number; anchorX: number; anchorY: number };
  defaultPoseId?: string | null;
  bones: readonly RigBoneLike[];
  layers: readonly RigLayerLike[];
  poses: readonly RigPoseLike[];
  motions: readonly RigMotionLike[];
  adaptations: readonly InteractionAdaptationLike[];
}

export interface CharacterAssetLike {
  assetId: string;
  name: string;
  defaultAnimationMode?: CharacterModeLike;
  image?: ImageProfileLike;
  rig?: RigProfileLike;
}

export interface SceneAssetLike {
  assetId: string;
  name?: string;
  background?: { file: string; width?: number; height?: number } | null;
}

export interface ObjectAnchorLike {
  anchorId: string;
  role: string;
  name?: string;
  x: number;
  y: number;
  rotation: number;
}

export interface PropAssetLike {
  assetId: string;
  name?: string;
  image?: { file: string; width: number; height: number } | null;
  anchorX?: number;
  anchorY?: number;
  anchors: readonly ObjectAnchorLike[];
  occlusion?: { back?: string | null; front?: string | null } | null;
}

/** 一次求值所需的全部素材（已按项目策略解析到确定版本）。 */
export interface EvaluatorAssetBundle {
  characters: Readonly<Record<string, CharacterAssetLike>>;
  scenes: Readonly<Record<string, SceneAssetLike>>;
  props: Readonly<Record<string, PropAssetLike>>;
  /** 已解析版本中实际存在的相对文件路径集合（缺省时不校验文件存在性）。 */
  files?: Readonly<Record<string, ReadonlySet<string>>>;
}

// ───────────────────────────── 舞台（结构化） ─────────────────────────────

export interface ObjectInstanceLike {
  objectInstanceId: string;
  assetId: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** 2.5D 伪深度（逻辑像素，正=靠近镜头）；省略按 0 处理。 */
  depth?: number;
  /** 水平翻转（围绕锚点镜像）；省略按 false 处理。 */
  flipX?: boolean;
  zIndex: number;
  visible: boolean;
}

export interface CharacterInstanceLike {
  characterInstanceId: string;
  characterId: string;
  name: string;
  defaultAnimationMode: CharacterModeLike;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  /** 2.5D 伪深度（逻辑像素，正=靠近镜头）；省略按 0 处理。 */
  depth?: number;
  /** 水平翻转（围绕锚点镜像）；省略按 false 处理。 */
  flipX?: boolean;
  zIndex: number;
  visible: boolean;
}

export interface ClipBaseLike {
  clipId: string;
  startFrame: number;
  durationFrames: number;
}

export interface PoseClipLike extends ClipBaseLike {
  type: 'pose';
  characterInstanceId: string;
  poseId: string;
  mode?: CharacterModeLike;
}

export interface SequenceClipLike extends ClipBaseLike {
  type: 'sequence';
  characterInstanceId: string;
  sequenceId: string;
  speed?: number;
}

export interface RigMotionClipLike extends ClipBaseLike {
  type: 'rig_motion';
  characterInstanceId: string;
  motionId: string;
  speed?: number;
  loop?: boolean;
}

export interface TransformKeyframeLike {
  frame: number;
  property: string;
  value: number;
  easing?: EasingLike | string;
}

export interface TransformClipLike extends ClipBaseLike {
  type: 'transform';
  /** 变换目标类型；省略按 'character' 处理。 */
  targetKind?: 'character' | 'object';
  targetId: string;
  keyframes: readonly TransformKeyframeLike[];
}

export interface InteractionClipLike extends ClipBaseLike {
  type: 'interaction';
  characterInstanceId: string;
  interactionId: string;
}

export interface DialogueClipLike extends ClipBaseLike {
  type: 'dialogue';
  characterInstanceId: string | null;
  speakerName?: string;
  text: string;
  language?: string;
  audioAssetId?: string;
  poseId?: string | null;
  providerId?: string;
  voiceId?: string;
  manuallyTimed?: boolean;
}

export interface SubtitleClipLike extends ClipBaseLike {
  type: 'subtitle';
  text: string;
}

export interface AudioClipLike extends ClipBaseLike {
  type: 'audio';
  audioAssetId: string;
  name?: string;
  volume?: number;
}

export type StageClipLike =
  | PoseClipLike
  | SequenceClipLike
  | RigMotionClipLike
  | TransformClipLike
  | InteractionClipLike
  | DialogueClipLike
  | SubtitleClipLike
  | AudioClipLike;

export interface InteractionInstanceLike {
  interactionId: string;
  characterInstanceId: string;
  objectInstanceId: string;
  mode: CharacterModeLike;
  objectAnchorId: string | null;
  anchorRole?: string;
  holdPoseId: string;
  holdSequenceId?: string | null;
  contactX: number;
  contactY: number;
  offsetX: number;
  offsetY: number;
  rotation: number;
  scaleMultiplier: number;
  zRelation: ZRelationLike;
}

export interface SceneTransitionLike {
  type: 'fade';
  durationFrames: number;
}

export interface StageSceneLike {
  sceneId: string;
  name: string;
  backgroundAssetId: string | null;
  objects: readonly ObjectInstanceLike[];
  characters: readonly CharacterInstanceLike[];
  clips: readonly StageClipLike[];
  interactions: readonly InteractionInstanceLike[];
  transition?: SceneTransitionLike | null;
}

export interface ProjectStageLike {
  version: number;
  activeSceneId?: string | null;
  scenes: readonly StageSceneLike[];
}

// ───────────────────────────── 求值输出 ─────────────────────────────

export interface FrameIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  clipId?: string;
  clipIds?: string[];
  characterInstanceId?: string;
  interactionId?: string;
  assetId?: string;
  frame?: number;
}

export interface EvaluatedLayer {
  kind: 'object' | 'character';
  /** 所属素材 ID（图片源键为 `${assetId}:${file}`）。 */
  assetId: string;
  file: string;
  /** 图像在其局部坐标下的逻辑尺寸（CSS/Pixi 中即元素宽高）。 */
  width: number;
  height: number;
  /** 图层左上角到画布的仿射变换（逻辑坐标 1080×1920）。 */
  matrix: AffineMatrix;
  opacity: number;
  /** 排序键（升序绘制）：对象/人物整数 zIndex + 遮挡/图层内小偏移。 */
  zIndex: number;
  /** 所属对象实例或人物实例 ID。 */
  ownerId: string;
  role: 'main' | 'back' | 'front' | 'pose' | 'mouth' | 'sequence' | 'rig';
}

export interface EvaluatedCharacterState {
  characterInstanceId: string;
  characterId: string;
  name: string;
  visible: boolean;
  mode: CharacterModeLike | 'none';
  poseId: string | null;
  sequenceId: string | null;
  motionId: string | null;
  interactionId: string | null;
  mouthState: MouthState;
  mouthSource: 'audio' | 'cycle' | 'silent';
  mouthType: 'overlay' | 'baked' | 'none';
  isSpeaking: boolean;
  activeDialogueId: string | null;
  /** 实际生效的位置/缩放/旋转（已包含 Interaction 对齐与深度折算结果）。 */
  x: number;
  y: number;
  scale: number;
  rotation: number;
  /** 生效的深度值（已截断到合法范围）。 */
  depth: number;
  flipX: boolean;
}

export interface EvaluatedObjectState {
  objectInstanceId: string;
  assetId: string;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** 生效的深度值（已截断到合法范围）。 */
  depth: number;
  flipX: boolean;
  /** 排序键（未含遮挡层偏移）。 */
  zIndex: number;
}

export interface EvaluatedSubtitle {
  source: 'dialogue' | 'subtitle';
  id: string;
  text: string;
  speakerName: string;
}

export interface EvaluatedFrameState {
  frame: number;
  fps: number;
  sceneId: string;
  sceneName: string;
  durationFrames: number;
  logicalWidth: number;
  logicalHeight: number;
  background: { assetId: string; file: string } | null;
  /** 已按 zIndex 升序排列。 */
  layers: EvaluatedLayer[];
  characters: EvaluatedCharacterState[];
  objects: EvaluatedObjectState[];
  subtitle: EvaluatedSubtitle | null;
  activeDialogue: DialogueClipLike | null;
  issues: FrameIssue[];
}

export function imageSourceKey(assetId: string, file: string): string {
  return `${assetId}:${file}`;
}
