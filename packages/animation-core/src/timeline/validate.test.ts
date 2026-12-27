import { describe, expect, it } from 'vitest';
import { validateStage } from './validate';
import type {
  CharacterAssetLike,
  CharacterInstanceLike,
  EvaluatorAssetBundle,
  ImageProfileLike,
  InteractionInstanceLike,
  ObjectInstanceLike,
  ProjectStageLike,
  PropAssetLike,
  RigProfileLike,
  SceneAssetLike,
  StageClipLike,
  StageSceneLike,
} from './types';

const pose = (poseId: string, extra: Partial<ImageProfileLike['poses'][number]> = {}) => ({
  poseId,
  name: poseId,
  categoryId: 'standing',
  enabled: true,
  sortOrder: 0,
  image: `files/${poseId}.png`,
  width: 600,
  height: 1000,
  anchorX: 300,
  anchorY: 1000,
  mouthImages: {},
  semantics: [],
  ...extra,
});

const sequence = (sequenceId: string, extra: Partial<ImageProfileLike['sequences'][number]> = {}) => ({
  sequenceId,
  name: sequenceId,
  enabled: true,
  frames: [{ image: 'files/f0.png' }, { image: 'files/f1.png' }],
  fps: 10,
  loopMode: 'once' as const,
  defaultPoseId: 'sit',
  endPoseId: 'sit',
  width: 600,
  height: 1000,
  anchorX: 300,
  anchorY: 1000,
  semantics: [],
  ...extra,
});

function imageHero(extra: Partial<ImageProfileLike> = {}): CharacterAssetLike {
  return {
    assetId: 'hero',
    name: '主角',
    defaultAnimationMode: 'image',
    image: {
      mouthType: 'baked',
      defaultPoseId: 'stand',
      poses: [pose('stand'), pose('sit'), pose('wave', { semantics: ['wave'] })],
      sequences: [sequence('sitdown'), sequence('walkseq', { defaultPoseId: 'stand', endPoseId: 'stand' })],
      adaptations: [],
      ...extra,
    },
  };
}

function rigHero(extra: Partial<RigProfileLike> = {}): CharacterAssetLike {
  return {
    assetId: 'righero',
    name: '骨骼主角',
    defaultAnimationMode: 'rig',
    rig: {
      base: { width: 600, height: 1000, anchorX: 300, anchorY: 1000 },
      defaultPoseId: 'idle',
      bones: [
        { boneId: 'root', name: '根', parentId: null, x: 300, y: 1000, rotation: 0, scaleX: 1, scaleY: 1 },
        { boneId: 'arm', name: '手臂', parentId: 'root', x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      ],
      layers: [
        { layerId: 'body', name: '身体', file: 'files/body.png', width: 200, height: 400, x: 300, y: 700, rotation: 0, scaleX: 1, scaleY: 1, boneId: 'root', zIndex: 1, visible: true, role: 'body', mouthSlot: null },
      ],
      poses: [
        { poseId: 'idle', name: '待机', categoryId: 'standing', enabled: true, sortOrder: 0, overrides: [], layerVisibility: {}, semantics: [] },
        { poseId: 'hover', name: '举手', categoryId: 'standing', enabled: true, sortOrder: 1, overrides: [{ boneId: 'arm', rotation: 60 }], layerVisibility: {}, semantics: [] },
      ],
      motions: [
        {
          motionId: 'wave', name: '挥手', enabled: true, durationFrames: 10, loop: false, startPoseId: 'idle', endPoseId: 'hover',
          keyframes: [
            { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
            { frame: 10, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 60, easing: 'linear' },
          ],
          semantics: ['wave'],
        },
        {
          motionId: 'nod', name: '点头', enabled: true, durationFrames: 10, loop: true, startPoseId: 'idle', endPoseId: 'idle',
          keyframes: [
            { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
            { frame: 10, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 15, easing: 'linear' },
          ],
          semantics: [],
        },
      ],
      adaptations: [],
      ...extra,
    },
  };
}

const chair: PropAssetLike = {
  assetId: 'chair',
  name: '椅子',
  image: { file: 'files/chair.png', width: 320, height: 180 },
  anchorX: 0.5,
  anchorY: 1,
  anchors: [{ anchorId: 'seat', role: 'seat_center', name: '座面', x: 0.5, y: 0.25, rotation: 0 }],
  occlusion: { back: 'files/chair_back.png', front: 'files/chair_front.png' },
};

const char = (partial: Partial<CharacterInstanceLike> = {}): CharacterInstanceLike => ({
  characterInstanceId: 'c1',
  characterId: 'hero',
  name: '主角实例',
  defaultAnimationMode: 'image',
  x: 540,
  y: 1600,
  scale: 1,
  rotation: 0,
  zIndex: 20,
  visible: true,
  ...partial,
});

const rigChar = (partial: Partial<CharacterInstanceLike> = {}): CharacterInstanceLike => ({
  characterInstanceId: 'r1',
  characterId: 'righero',
  name: '骨骼实例',
  defaultAnimationMode: 'rig',
  x: 540,
  y: 1700,
  scale: 1,
  rotation: 0,
  zIndex: 30,
  visible: true,
  ...partial,
});

const obj = (partial: Partial<ObjectInstanceLike> = {}): ObjectInstanceLike => ({
  objectInstanceId: 'o1',
  assetId: 'chair',
  name: '椅子实例',
  x: 700,
  y: 1200,
  width: 400,
  height: 300,
  rotation: 0,
  zIndex: 10,
  visible: true,
  ...partial,
});

const sitInteraction = (partial: Partial<InteractionInstanceLike> = {}): InteractionInstanceLike => ({
  interactionId: 'sit1',
  characterInstanceId: 'c1',
  objectInstanceId: 'o1',
  mode: 'image',
  objectAnchorId: 'seat',
  anchorRole: 'seat_center',
  holdPoseId: 'sit',
  holdSequenceId: null,
  contactX: 0.5,
  contactY: 0.9,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  scaleMultiplier: 1,
  zRelation: 'front',
  ...partial,
});

function makeClip(type: string, partial: Record<string, unknown>): StageClipLike {
  return { clipId: `${type}-1`, startFrame: 0, durationFrames: 30, type, ...partial } as StageClipLike;
}

function build(options: {
  clips?: StageClipLike[];
  characters?: CharacterInstanceLike[];
  objects?: ObjectInstanceLike[];
  interactions?: InteractionInstanceLike[];
  assets?: Record<string, CharacterAssetLike>;
  props?: Record<string, PropAssetLike>;
  scenes?: Record<string, SceneAssetLike>;
  backgroundAssetId?: string | null;
  files?: Record<string, string[]>;
} = {}): { stage: ProjectStageLike; assets: EvaluatorAssetBundle } {
  const scene: StageSceneLike = {
    sceneId: 's1',
    name: '场景一',
    backgroundAssetId: options.backgroundAssetId ?? null,
    objects: options.objects ?? [],
    characters: options.characters ?? [char()],
    clips: options.clips ?? [],
    interactions: options.interactions ?? [],
    transition: null,
  };
  const files = options.files
    ? Object.fromEntries(Object.entries(options.files).map(([key, list]) => [key, new Set(list)]))
    : undefined;
  return {
    stage: { version: 1, activeSceneId: 's1', scenes: [scene] },
    assets: {
      characters: options.assets ?? { hero: imageHero(), righero: rigHero() },
      scenes: options.scenes ?? {},
      props: options.props ?? { chair },
      ...(files ? { files } : {}),
    },
  };
}

const ALL_FILES: Record<string, string[]> = {
  hero: ['files/stand.png', 'files/sit.png', 'files/wave.png', 'files/f0.png', 'files/f1.png'],
  righero: ['files/body.png'],
  chair: ['files/chair.png', 'files/chair_back.png', 'files/chair_front.png'],
};

describe('validateStage 静态校验', () => {
  it('干净的舞台没有任何问题', () => {
    const { stage, assets } = build({
      files: ALL_FILES,
      objects: [obj()],
      clips: [makeClip('pose', { characterInstanceId: 'c1', poseId: 'stand' })],
    });
    expect(validateStage({ stage, assets })).toEqual([]);
  });

  it('姿态 Clip：缺失 / 停用 / 模式不匹配', () => {
    const { stage, assets } = build({
      clips: [
        makeClip('pose', { clipId: 'pc1', characterInstanceId: 'c1', poseId: 'ghost' }),
        makeClip('pose', { clipId: 'pc2', characterInstanceId: 'c1', poseId: 'wave', startFrame: 40 }),
      ],
      assets: { hero: imageHero({ poses: [pose('stand'), pose('sit'), pose('wave', { enabled: false })] }), righero: rigHero() },
    });
    const issues = validateStage({ stage, assets });
    expect(issues.find((item) => item.code === 'pose_missing')!.clipId).toBe('pc1');
    expect(issues.find((item) => item.code === 'pose_disabled')!.clipId).toBe('pc2');

    const rigOnly = build({
      characters: [char({ characterId: 'righero' })],
      clips: [makeClip('pose', { clipId: 'pc3', characterInstanceId: 'c1', poseId: 'idle' })],
    });
    const modeIssues = validateStage(rigOnly);
    expect(modeIssues.length).toBe(1);
    expect(modeIssues[0].code).toBe('clip_mode_mismatch');
  });

  it('图片序列：缺失 / 帧文件缺失', () => {
    const { stage, assets } = build({
      files: { hero: ['files/stand.png', 'files/sit.png', 'files/wave.png', 'files/f0.png'] },
      clips: [
        makeClip('sequence', { clipId: 'sq1', characterInstanceId: 'c1', sequenceId: 'ghost' }),
        makeClip('sequence', { clipId: 'sq2', characterInstanceId: 'c1', sequenceId: 'sitdown', startFrame: 40 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    expect(issues.some((item) => item.code === 'sequence_missing' && item.clipId === 'sq1')).toBe(true);
    const frameMissing = issues.find((item) => item.code === 'sequence_frame_missing');
    expect(frameMissing).toBeDefined();
    expect(frameMissing!.clipId).toBe('sq2');
    expect(frameMissing!.message).toContain('files/f1.png');
  });

  it('骨骼动作 Clip：缺失 / 停用 / 目标缺失', () => {
    const baseAsset = rigHero();
    const asset: CharacterAssetLike = {
      ...baseAsset,
      rig: {
        ...baseAsset.rig!,
        motions: [
          ...baseAsset.rig!.motions,
          {
            motionId: 'broken', name: '坏动作', enabled: true, durationFrames: 10, loop: false, startPoseId: null, endPoseId: null,
            keyframes: [{ frame: 0, targetType: 'bone', targetId: 'ghostBone', property: 'rotation', value: 1, easing: 'linear' }],
            semantics: [],
          },
        ],
      },
    };
    const { stage, assets } = build({
      assets: { hero: imageHero(), righero: asset },
      characters: [char(), rigChar()],
      clips: [
        makeClip('rig_motion', { clipId: 'm1', characterInstanceId: 'r1', motionId: 'ghost' }),
        makeClip('rig_motion', { clipId: 'm2', characterInstanceId: 'r1', motionId: 'broken', startFrame: 40 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    expect(issues.some((item) => item.code === 'clip_resource_missing' && item.clipId === 'm1')).toBe(true);
    expect(issues.some((item) => item.code === 'rig_motion_target_missing' && item.clipId === 'm2')).toBe(true);
  });

  it('同一人物重叠：姿态重叠、序列重叠、交互重叠、模式冲突', () => {
    const { stage, assets } = build({
      clips: [
        makeClip('pose', { clipId: 'p-a', characterInstanceId: 'c1', poseId: 'stand', startFrame: 0, durationFrames: 30 }),
        makeClip('pose', { clipId: 'p-b', characterInstanceId: 'c1', poseId: 'sit', startFrame: 20, durationFrames: 30 }),
        makeClip('sequence', { clipId: 's-a', characterInstanceId: 'c1', sequenceId: 'sitdown', startFrame: 0, durationFrames: 30 }),
        makeClip('sequence', { clipId: 's-b', characterInstanceId: 'c1', sequenceId: 'walkseq', startFrame: 5, durationFrames: 30 }),
        makeClip('rig_motion', { clipId: 'm-a', characterInstanceId: 'c1', motionId: 'wave', startFrame: 0, durationFrames: 30 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    const overlap = issues.filter((item) => item.code === 'clip_pose_overlap');
    expect(overlap).toHaveLength(2);
    expect(overlap.map((item) => item.clipIds).flat().sort()).toEqual(['p-a', 'p-b', 's-a', 's-b']);
    // 图片序列与骨骼动作同帧重叠 → 模式冲突（2 条序列 × 1 条骨骼动作会分别配对；至少存在 s-a / m-a）
    const modeConflicts = issues.filter((item) => item.code === 'clip_mode_mismatch');
    expect(modeConflicts.some((item) => item.clipIds?.includes('m-a') && item.clipIds?.includes('s-a'))).toBe(true);
  });

  it('骨骼动作重叠：motion_overlap 与共用通道 motion_channel_conflict', () => {
    const { stage, assets } = build({
      characters: [char(), rigChar()],
      clips: [
        makeClip('rig_motion', { clipId: 'm1', characterInstanceId: 'r1', motionId: 'wave', startFrame: 0, durationFrames: 20 }),
        makeClip('rig_motion', { clipId: 'm2', characterInstanceId: 'r1', motionId: 'nod', startFrame: 10, durationFrames: 20 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    const overlap = issues.find((item) => item.code === 'motion_overlap');
    expect(overlap).toBeDefined();
    expect(overlap!.clipIds).toEqual(['m1', 'm2']);
    const channel = issues.find((item) => item.code === 'motion_channel_conflict');
    expect(channel).toBeDefined();
    expect(channel!.message).toContain('bone:arm:rotation');
  });

  it('交互定义：对象/锚点/保持姿态缺失与夹层遮挡警告', () => {
    const { stage, assets } = build({
      objects: [obj()],
      interactions: [
        sitInteraction({ interactionId: 'i-no-obj', objectInstanceId: 'ghost' }),
        sitInteraction({ interactionId: 'i-no-anchor', objectAnchorId: 'ghostAnchor' }),
        sitInteraction({ interactionId: 'i-no-pose', holdPoseId: 'ghostPose' }),
        sitInteraction({ interactionId: 'i-between', zRelation: 'between' }),
      ],
      props: { chair: { ...chair, occlusion: { back: 'files/chair_back.png', front: null } } },
    });
    const issues = validateStage({ stage, assets });
    expect(issues.some((item) => item.code === 'interaction_object_missing' && item.interactionId === 'i-no-obj')).toBe(true);
    expect(issues.some((item) => item.code === 'interaction_anchor_missing' && item.interactionId === 'i-no-anchor')).toBe(true);
    expect(issues.some((item) => item.code === 'interaction_pose_missing' && item.interactionId === 'i-no-pose')).toBe(true);
    const warning = issues.find((item) => item.code === 'occlusion_layer_missing' && item.interactionId === 'i-between');
    expect(warning).toBeDefined();
    expect(warning!.severity).toBe('warning');
  });

  it('交互 Clip 引用的定义不存在或人物实例不一致', () => {
    const { stage, assets } = build({
      objects: [obj()],
      interactions: [sitInteraction()],
      characters: [char(), char({ characterInstanceId: 'c2', name: '第二人' })],
      clips: [
        makeClip('interaction', { clipId: 'ic1', characterInstanceId: 'c1', interactionId: 'ghost' }),
        makeClip('interaction', { clipId: 'ic2', characterInstanceId: 'c2', interactionId: 'sit1', startFrame: 40 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    expect(issues.some((item) => item.code === 'clip_resource_missing' && item.clipId === 'ic1')).toBe(true);
    expect(issues.some((item) => item.code === 'clip_mode_mismatch' && item.clipId === 'ic2')).toBe(true);
  });

  it('交互进入/退出姿态兼容：姿态 Clip 与图片序列', () => {
    const good = build({
      objects: [obj()],
      interactions: [sitInteraction()],
      characters: [char()],
      clips: [
        makeClip('pose', { clipId: 'pre', characterInstanceId: 'c1', poseId: 'sit', startFrame: 0, durationFrames: 30 }),
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'c1', interactionId: 'sit1', startFrame: 30, durationFrames: 30 }),
        makeClip('pose', { clipId: 'post', characterInstanceId: 'c1', poseId: 'sit', startFrame: 60, durationFrames: 30 }),
      ],
    });
    expect(validateStage(good)).toEqual([]);

    const badEnter = build({
      objects: [obj()],
      interactions: [sitInteraction()],
      characters: [char()],
      clips: [
        makeClip('pose', { clipId: 'pre', characterInstanceId: 'c1', poseId: 'stand', startFrame: 0, durationFrames: 30 }),
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'c1', interactionId: 'sit1', startFrame: 30, durationFrames: 30 }),
      ],
    });
    const enterIssues = validateStage(badEnter);
    expect(enterIssues.some((item) => item.code === 'enter_pose_incompatible' && item.clipId === 'ic')).toBe(true);

    const badExit = build({
      objects: [obj()],
      interactions: [sitInteraction()],
      characters: [char()],
      clips: [
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'c1', interactionId: 'sit1', startFrame: 0, durationFrames: 30 }),
        makeClip('pose', { clipId: 'post', characterInstanceId: 'c1', poseId: 'stand', startFrame: 30, durationFrames: 30 }),
      ],
    });
    const exitIssues = validateStage(badExit);
    expect(exitIssues.some((item) => item.code === 'exit_pose_incompatible' && item.clipId === 'ic')).toBe(true);

    // 图片序列进入：默认 endPoseId = 'sit' → 兼容；退出序列 defaultPoseId = 'sit' 才兼容
    const viaSequence = build({
      objects: [obj()],
      interactions: [sitInteraction()],
      characters: [char()],
      clips: [
        makeClip('sequence', { clipId: 'sq-pre', characterInstanceId: 'c1', sequenceId: 'sitdown', startFrame: 0, durationFrames: 30 }),
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'c1', interactionId: 'sit1', startFrame: 30, durationFrames: 30 }),
        makeClip('sequence', { clipId: 'sq-post', characterInstanceId: 'c1', sequenceId: 'walkseq', startFrame: 60, durationFrames: 30 }),
      ],
    });
    const seqIssues = validateStage(viaSequence);
    expect(seqIssues.filter((item) => item.code === 'enter_pose_incompatible')).toEqual([]);
    expect(seqIssues.some((item) => item.code === 'exit_pose_incompatible' && item.clipId === 'ic')).toBe(true);
  });

  it('骨骼模式交互：进入骨骼动作需 endPoseId = holdPoseId', () => {
    const interaction = sitInteraction({ interactionId: 'rigsit', characterInstanceId: 'r1', mode: 'rig', holdPoseId: 'hover' });
    const ok = build({
      objects: [obj()],
      characters: [char(), rigChar()],
      interactions: [interaction],
      clips: [
        makeClip('rig_motion', { clipId: 'm-pre', characterInstanceId: 'r1', motionId: 'wave', startFrame: 0, durationFrames: 10 }),
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'r1', interactionId: 'rigsit', startFrame: 10, durationFrames: 30 }),
        makeClip('rig_motion', { clipId: 'm-post', characterInstanceId: 'r1', motionId: 'nod', startFrame: 40, durationFrames: 10 }),
      ],
    });
    // wave endPoseId = hover（兼容）；nod startPoseId = idle ≠ hover（退出不兼容）
    const issues = validateStage(ok);
    expect(issues.filter((item) => item.code === 'enter_pose_incompatible')).toEqual([]);
    expect(issues.some((item) => item.code === 'exit_pose_incompatible' && item.clipId === 'ic')).toBe(true);

    // 模式不匹配：图片姿态 Clip 紧挨骨骼交互
    const mismatch = build({
      objects: [obj()],
      characters: [char(), rigChar()],
      interactions: [interaction],
      clips: [
        makeClip('pose', { clipId: 'img-pre', characterInstanceId: 'r1', poseId: 'stand', mode: 'image', startFrame: 0, durationFrames: 30 }),
        makeClip('interaction', { clipId: 'ic', characterInstanceId: 'r1', interactionId: 'rigsit', startFrame: 30, durationFrames: 30 }),
      ],
    });
    const mismatchIssues = validateStage(mismatch);
    expect(mismatchIssues.some((item) => item.code === 'clip_mode_mismatch' && item.clipId === 'ic')).toBe(true);
  });

  it('对白姿态校验、对象与背景缺失、素材缺失', () => {
    const { stage, assets } = build({
      backgroundAssetId: 'room',
      scenes: { room: { assetId: 'room', name: '房间', background: null } },
      objects: [obj({ assetId: 'ghostProp' })],
      characters: [char(), char({ characterInstanceId: 'c-missing', characterId: 'ghostChar' })],
      clips: [
        makeClip('dialogue', { clipId: 'd1', characterInstanceId: 'c1', speakerName: '', text: '你好', poseId: 'ghostPose' }),
        makeClip('dialogue', { clipId: 'd2', characterInstanceId: 'nope', speakerName: '', text: '喂', startFrame: 40 }),
      ],
    });
    const issues = validateStage({ stage, assets });
    expect(issues.some((item) => item.code === 'material_missing' && item.assetId === 'ghostProp')).toBe(true);
    expect(issues.some((item) => item.code === 'material_missing' && item.assetId === 'ghostChar')).toBe(true);
    expect(issues.some((item) => item.code === 'image_missing' && item.assetId === 'room')).toBe(true);
    expect(issues.some((item) => item.code === 'pose_missing' && item.clipId === 'd1')).toBe(true);
    expect(issues.some((item) => item.code === 'clip_resource_missing' && item.clipId === 'd2')).toBe(true);
  });

  it('变换 Clip：目标实例缺失 / 空关键帧 / 非法属性 / 缩放 ≤ 0 / 关键帧越界', () => {
    const { stage, assets } = build({
      characters: [char()],
      objects: [obj()],
      clips: [
        makeClip('transform', { clipId: 'tf-no-char', targetId: 'ghost' }),
        makeClip('transform', { clipId: 'tf-no-obj', targetKind: 'object', targetId: 'ghost-obj' }),
        makeClip('transform', { clipId: 'tf-empty', targetId: 'c1', keyframes: [] }),
        makeClip('transform', {
          clipId: 'tf-bad',
          targetId: 'c1',
          durationFrames: 10,
          keyframes: [
            { frame: 0, property: 'scale', value: 0 },
            { frame: 0, property: 'opacity', value: 1 },
            { frame: 10, property: 'depth', value: 100 },
          ],
        }),
        makeClip('transform', {
          clipId: 'tf-obj-bad',
          targetKind: 'object',
          targetId: 'o1',
          durationFrames: 10,
          keyframes: [{ frame: 0, property: 'scale', value: -1 }],
        }),
      ],
    });
    const issues = validateStage({ stage, assets });
    const noChar = issues.find((item) => item.code === 'clip_resource_missing' && item.clipId === 'tf-no-char')!;
    expect(noChar.characterInstanceId).toBe('ghost');
    expect(noChar.severity).toBe('error');
    const noObj = issues.find((item) => item.code === 'clip_resource_missing' && item.clipId === 'tf-no-obj')!;
    expect(noObj.characterInstanceId).toBeUndefined();
    expect(noObj.message).toContain('对象实例不存在');

    const empty = issues.find((item) => item.code === 'clip_transform_empty')!;
    expect(empty.severity).toBe('warning');
    expect(empty.clipId).toBe('tf-empty');
    expect(empty.characterInstanceId).toBe('c1');

    const invalid = issues.filter((item) => item.code === 'clip_transform_invalid');
    expect(invalid).toHaveLength(3);
    expect(invalid.every((item) => item.severity === 'error')).toBe(true);
    expect(invalid.filter((item) => item.clipId === 'tf-bad')).toHaveLength(2);
    expect(invalid.some((item) => item.clipId === 'tf-bad' && item.message.includes('未知属性'))).toBe(true);
    expect(invalid.some((item) => item.clipId === 'tf-bad' && item.message.includes('大于 0'))).toBe(true);
    const objInvalid = invalid.find((item) => item.clipId === 'tf-obj-bad')!;
    expect(objInvalid.characterInstanceId).toBeUndefined();
    expect(objInvalid.message).toContain('大于 0');

    const outOfRange = issues.filter((item) => item.code === 'clip_transform_keyframe_out_of_range');
    expect(outOfRange).toHaveLength(1);
    expect(outOfRange[0].severity).toBe('warning');
    expect(outOfRange[0].clipId).toBe('tf-bad');
    expect(outOfRange[0].characterInstanceId).toBe('c1');
    expect(outOfRange[0].message).toContain('帧 10');
  });

  it('变换 Clip 重叠：同目标重叠报 clip_transform_overlap，不同目标与首尾相接不冲突', () => {
    const keyframes = [{ frame: 0, property: 'x', value: 0 }];
    const { stage, assets } = build({
      characters: [char(), char({ characterInstanceId: 'c2', name: '第二人' })],
      objects: [obj()],
      clips: [
        makeClip('transform', { clipId: 'tf-a', targetId: 'c1', startFrame: 0, durationFrames: 10, keyframes }),
        makeClip('transform', { clipId: 'tf-b', targetId: 'c1', startFrame: 5, durationFrames: 5, keyframes }),
        makeClip('transform', { clipId: 'tf-c', targetId: 'c1', startFrame: 10, durationFrames: 10, keyframes }),
        makeClip('transform', { clipId: 'tf-other', targetId: 'c2', startFrame: 0, durationFrames: 30, keyframes }),
        makeClip('transform', { clipId: 'tf-obj-a', targetKind: 'object', targetId: 'o1', startFrame: 0, durationFrames: 20, keyframes }),
        makeClip('transform', { clipId: 'tf-obj-b', targetKind: 'object', targetId: 'o1', startFrame: 10, durationFrames: 20, keyframes }),
      ],
    });
    const issues = validateStage({ stage, assets });
    const charOverlap = issues.filter((item) => item.code === 'clip_transform_overlap' && item.characterInstanceId === 'c1');
    expect(charOverlap).toHaveLength(1);
    expect(charOverlap[0]).toMatchObject({
      severity: 'error',
      clipId: 'tf-a',
      clipIds: ['tf-a', 'tf-b'],
      frame: 5,
      characterInstanceId: 'c1',
    });
    expect(charOverlap[0].message).toContain('人物「主角实例」');

    const objOverlap = issues.find((item) => item.code === 'clip_transform_overlap' && item.clipIds?.includes('tf-obj-a'))!;
    expect(objOverlap.severity).toBe('error');
    expect(objOverlap.clipId).toBe('tf-obj-a');
    expect(objOverlap.clipIds).toEqual(['tf-obj-a', 'tf-obj-b']);
    expect(objOverlap.characterInstanceId).toBeUndefined();
    expect(objOverlap.frame).toBe(10);
    expect(objOverlap.message).toContain('对象「椅子实例」');
    expect(issues.filter((item) => item.code === 'clip_transform_overlap')).toHaveLength(2);
  });

  it('变换 Clip 不参与姿态 / 骨骼动作的模式冲突与重叠检测', () => {
    const { stage, assets } = build({
      characters: [char(), rigChar()],
      clips: [
        makeClip('pose', { clipId: 'p1', characterInstanceId: 'c1', poseId: 'stand', startFrame: 0, durationFrames: 30 }),
        makeClip('transform', {
          clipId: 'tf-char',
          targetKind: 'character',
          targetId: 'c1',
          startFrame: 0,
          durationFrames: 30,
          keyframes: [{ frame: 0, property: 'depth', value: 0 }],
        }),
        makeClip('rig_motion', { clipId: 'm1', characterInstanceId: 'r1', motionId: 'wave', startFrame: 0, durationFrames: 10 }),
        makeClip('transform', {
          clipId: 'tf-rig',
          targetKind: 'character',
          targetId: 'r1',
          startFrame: 0,
          durationFrames: 30,
          keyframes: [{ frame: 0, property: 'depth', value: 100 }],
        }),
      ],
    });
    expect(validateStage({ stage, assets })).toEqual([]);
  });

  it('sceneIds 过滤只校验指定场景', () => {
    const { stage, assets } = build({
      clips: [makeClip('pose', { clipId: 'pc1', characterInstanceId: 'c1', poseId: 'ghost' })],
    });
    expect(validateStage({ stage, assets, sceneIds: ['s1'] })).toHaveLength(1);
    expect(validateStage({ stage, assets, sceneIds: ['other'] })).toEqual([]);
  });

  it('同一问题在多个场景中各自带上 sceneId', () => {
    const base = build({
      clips: [makeClip('pose', { clipId: 'pc1', characterInstanceId: 'c1', poseId: 'ghost' })],
    });
    const scene2: StageSceneLike = { ...base.stage.scenes[0], sceneId: 's2', name: '场景二' };
    const stage: ProjectStageLike = { ...base.stage, scenes: [...base.stage.scenes, scene2] };
    const issues = validateStage({ stage, assets: base.assets });
    expect(issues.map((item) => item.sceneId)).toEqual(['s1', 's2']);
  });
});
