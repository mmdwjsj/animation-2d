import { describe, expect, it } from 'vitest';
import { mouthStateAtFrame } from '../character/transform';
import { applyMatrix } from '../math/affine';
import {
  activeDialogueAtFrame,
  evaluateStageFrame,
  formatTimecode,
  frameToSeconds,
  isClipActive,
  normalizeFrame,
  projectDurationFrames,
  sceneDurationFrames,
  secondsToFrame,
  type EvaluateOptions,
} from './evaluate';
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

// ───────────────────────── 测试夹具 ─────────────────────────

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

function imageCharacter(extra: Partial<ImageProfileLike> = {}, asset: Partial<CharacterAssetLike> = {}): CharacterAssetLike {
  return {
    assetId: 'hero',
    name: '主角',
    defaultAnimationMode: 'image',
    image: {
      mouthType: 'baked',
      defaultPoseId: 'p1',
      poses: [pose('p1'), pose('p2'), pose('p3')],
      sequences: [],
      adaptations: [],
      ...extra,
    },
    ...asset,
  };
}

function rigCharacter(extra: Partial<RigProfileLike> = {}): CharacterAssetLike {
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
        { layerId: 'arm', name: '手臂', file: 'files/arm.png', width: 100, height: 50, x: 400, y: 600, rotation: 0, scaleX: 1, scaleY: 1, boneId: 'arm', zIndex: 2, visible: true, role: 'arm', mouthSlot: null },
        { layerId: 'mouth', name: '嘴', file: 'files/mouth.png', width: 60, height: 30, x: 300, y: 420, rotation: 0, scaleX: 1, scaleY: 1, boneId: null, zIndex: 3, visible: true, role: 'mouth', mouthSlot: 'open_small' },
      ],
      poses: [{ poseId: 'idle', name: '待机', categoryId: 'standing', enabled: true, sortOrder: 0, overrides: [], layerVisibility: {}, semantics: [] }],
      motions: [
        {
          motionId: 'wave',
          name: '挥手',
          enabled: true,
          durationFrames: 10,
          loop: false,
          startPoseId: 'idle',
          endPoseId: null,
          keyframes: [
            { frame: 0, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 0, easing: 'linear' },
            { frame: 10, targetType: 'bone', targetId: 'arm', property: 'rotation', value: 90, easing: 'linear' },
          ],
          semantics: [],
        },
      ],
      adaptations: [],
      ...extra,
    },
  };
}

function charInstance(extra: Partial<CharacterInstanceLike> = {}): CharacterInstanceLike {
  return {
    characterInstanceId: 'c1',
    characterId: 'hero',
    name: '主角实例',
    defaultAnimationMode: 'image',
    x: 540,
    y: 1600,
    scale: 0.5,
    rotation: 0,
    zIndex: 20,
    visible: true,
    ...extra,
  };
}

function clip<T extends StageClipLike['type']>(type: T, partial: Record<string, unknown>): Extract<StageClipLike, { type: T }> {
  return {
    clipId: `${type}-1`,
    startFrame: 0,
    durationFrames: 60,
    type,
    ...partial,
  } as Extract<StageClipLike, { type: T }>;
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

function objectInstance(partial: Partial<ObjectInstanceLike> = {}): ObjectInstanceLike {
  return {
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
  };
}

interface SceneOptions {
  assets?: Record<string, CharacterAssetLike>;
  scenes?: Record<string, SceneAssetLike>;
  props?: Record<string, PropAssetLike>;
  files?: Record<string, string[]>;
  objects?: ObjectInstanceLike[];
  characters?: CharacterInstanceLike[];
  clips?: StageClipLike[];
  interactions?: InteractionInstanceLike[];
  backgroundAssetId?: string | null;
}

function makeStage(options: SceneOptions = {}): { stage: ProjectStageLike; assets: EvaluatorAssetBundle } {
  const scene: StageSceneLike = {
    sceneId: 's1',
    name: '场景一',
    backgroundAssetId: options.backgroundAssetId ?? null,
    objects: options.objects ?? [],
    characters: options.characters ?? [charInstance()],
    clips: options.clips ?? [],
    interactions: options.interactions ?? [],
    transition: null,
  };
  const stage: ProjectStageLike = { version: 1, activeSceneId: 's1', scenes: [scene] };
  const files: Record<string, ReadonlySet<string>> | undefined = options.files
    ? Object.fromEntries(Object.entries(options.files).map(([key, list]) => [key, new Set(list)]))
    : undefined;
  const assets: EvaluatorAssetBundle = {
    characters: options.assets ?? { hero: imageCharacter() },
    scenes: options.scenes ?? {},
    props: options.props ?? {},
    ...(files ? { files } : {}),
  };
  return { stage, assets };
}

function evaluate(options: Partial<EvaluateOptions> & { stage: ProjectStageLike; assets: EvaluatorAssetBundle }): NonNullable<ReturnType<typeof evaluateStageFrame>> {
  const state = evaluateStageFrame({ sceneId: 's1', frame: 0, fps: 30, ...options });
  if (!state) throw new Error('scene not found');
  return state;
}

const ALL_FILES: Record<string, string[]> = {
  hero: ['files/p1.png', 'files/p2.png', 'files/p3.png', 'files/mouth_s.png'],
  righero: ['files/body.png', 'files/arm.png', 'files/mouth.png'],
  chair: ['files/chair.png', 'files/chair_back.png', 'files/chair_front.png'],
};

// ───────────────────────── 工具函数 ─────────────────────────

describe('时间工具与时长', () => {
  it('normalizeFrame / 帧秒换算 / 时间码', () => {
    expect(normalizeFrame(-5)).toBe(0);
    expect(normalizeFrame(12.9)).toBe(12);
    expect(normalizeFrame(Number.NaN)).toBe(0);
    expect(frameToSeconds(60, 30)).toBe(2);
    expect(secondsToFrame(1.5, 30)).toBe(45);
    expect(formatTimecode(0, 30)).toBe('00:00:00');
    expect(formatTimecode(95, 30)).toBe('00:03:05');
  });

  it('isClipActive 使用半开区间', () => {
    expect(isClipActive({ startFrame: 10, durationFrames: 5 }, 9)).toBe(false);
    expect(isClipActive({ startFrame: 10, durationFrames: 5 }, 10)).toBe(true);
    expect(isClipActive({ startFrame: 10, durationFrames: 5 }, 14)).toBe(true);
    expect(isClipActive({ startFrame: 10, durationFrames: 5 }, 15)).toBe(false);
  });

  it('场景/项目时长：至少 60 帧，末 Clip + 尾部留白', () => {
    expect(sceneDurationFrames({ clips: [] })).toBe(60);
    expect(sceneDurationFrames({ clips: [{ startFrame: 0, durationFrames: 100 }] })).toBe(130);
    expect(sceneDurationFrames({ clips: [{ startFrame: 0, durationFrames: 100 }] }, 0)).toBe(100);
    expect(
      projectDurationFrames({
        scenes: [
          { clips: [{ startFrame: 0, durationFrames: 90 }] },
          { clips: [] },
        ],
      }),
    ).toBe(120 + 60);
  });

  it('activeDialogueAtFrame：后开始者优先，同起点 clipId 最小者优先', () => {
    const scene = {
      clips: [
        clip('dialogue', { clipId: 'b', startFrame: 0, durationFrames: 90, characterInstanceId: 'c1', speakerName: '', text: '后' }),
        clip('dialogue', { clipId: 'a', startFrame: 30, durationFrames: 60, characterInstanceId: 'c1', speakerName: '', text: '同起点a' }),
        clip('dialogue', { clipId: 'c', startFrame: 30, durationFrames: 30, characterInstanceId: 'c1', speakerName: '', text: '同起点c' }),
      ],
    };
    expect(activeDialogueAtFrame(scene, 10)!.clipId).toBe('b');
    expect(activeDialogueAtFrame(scene, 40)!.clipId).toBe('a');
    expect(activeDialogueAtFrame(scene, 200)).toBeNull();
  });
});

// ───────────────────────── 图片模式 ─────────────────────────

describe('图片模式求值', () => {
  it('无 Clips 时按默认姿态渲染，实例矩阵围绕锚点摆放', () => {
    const { stage, assets } = makeStage();
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.issues).toEqual([]);
    expect(state.layers).toHaveLength(1);
    const layer = state.layers[0];
    expect(layer.role).toBe('pose');
    expect(layer.file).toBe('files/p1.png');
    expect(layer.width).toBe(600);
    expect(layer.height).toBe(1000);
    // 实例 (540,1600) scale 0.5，锚点 (300,1000)：左上角 = (540,1600) + 0.5 × (−300,−1000) = (390,1100)
    const topLeft = applyMatrix(layer.matrix, { x: 0, y: 0 });
    expect(topLeft.x).toBeCloseTo(390, 6);
    expect(topLeft.y).toBeCloseTo(1100, 6);
    // 锚点位置映射到实例 (x,y)
    const anchor = applyMatrix(layer.matrix, { x: 300, y: 1000 });
    expect(anchor.x).toBeCloseTo(540, 6);
    expect(anchor.y).toBeCloseTo(1600, 6);
    expect(state.characters[0].poseId).toBe('p1');
    expect(state.characters[0].mode).toBe('image');
    expect(state.characters[0].mouthSource).toBe('silent');
    expect(state.subtitle).toBeNull();
  });

  it('姿态 Clip 覆盖基础姿态，非激活帧恢复默认', () => {
    const { stage, assets } = makeStage({ clips: [clip('pose', { startFrame: 30, durationFrames: 30, characterInstanceId: 'c1', poseId: 'p2' })] });
    expect(evaluate({ stage, assets, frame: 20 }).characters[0].poseId).toBe('p1');
    expect(evaluate({ stage, assets, frame: 30 }).characters[0].poseId).toBe('p2');
    expect(evaluate({ stage, assets, frame: 59 }).characters[0].poseId).toBe('p2');
    expect(evaluate({ stage, assets, frame: 60 }).characters[0].poseId).toBe('p1');
  });

  it('对白驱动字幕、说话状态与循环嘴型；overlay 嘴型切换独立图层', () => {
    const overlayAsset = imageCharacter({
      mouthType: 'overlay',
      poses: [pose('p1', { mouthImages: { open_small: 'files/mouth_s.png' } }), pose('p2'), pose('p3', { mouthImages: { open_small: 'files/mouth_s.png' } })],
    });
    const { stage, assets } = makeStage({
      assets: { hero: overlayAsset },
      files: ALL_FILES,
      clips: [
        clip('dialogue', { clipId: 'd1', startFrame: 30, durationFrames: 30, characterInstanceId: 'c1', speakerName: '', text: '你好', poseId: 'p3' }),
      ],
    });
    const speaking = evaluate({ stage, assets, frame: 35 });
    expect(speaking.subtitle).toEqual({ source: 'dialogue', id: 'd1', text: '你好', speakerName: '主角实例' });
    expect(speaking.characters[0].isSpeaking).toBe(true);
    expect(speaking.characters[0].mouthSource).toBe('cycle');
    expect(speaking.characters[0].mouthState).toBe(mouthStateAtFrame(5, true));
    expect(speaking.characters[0].mouthState).toBe('open_small');
    expect(speaking.characters[0].poseId).toBe('p3'); // 对白 poseId 覆盖基础姿态
    expect(speaking.layers[0].role).toBe('mouth');
    expect(speaking.layers[0].file).toBe('files/mouth_s.png');
    expect(speaking.characters[0].activeDialogueId).toBe('d1');
    // 对白内第 0 帧（局部 0 → 闭嘴）使用整图
    const closed = evaluate({ stage, assets, frame: 30 });
    expect(closed.characters[0].mouthState).toBe('closed');
    expect(closed.layers[0].role).toBe('pose');
    // 对白结束后不再说话、回到默认姿态
    const after = evaluate({ stage, assets, frame: 61 });
    expect(after.characters[0].isSpeaking).toBe(false);
    expect(after.characters[0].mouthState).toBe('closed');
    expect(after.characters[0].poseId).toBe('p1');
    expect(after.subtitle).toBeNull();
  });

  it('音频包络驱动嘴型，优先于循环嘴型', () => {
    const { stage, assets } = makeStage({
      clips: [clip('dialogue', { clipId: 'd1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', speakerName: '画外音', text: '喂', audioAssetId: 'aud1' })],
    });
    const envelopes = { aud1: [0, 0.2, 0.5, 0.8] };
    const at = (frame: number) => evaluate({ stage, assets, frame, audioEnvelopes: envelopes }).characters[0];
    expect(at(0)).toMatchObject({ mouthState: 'closed', mouthSource: 'audio', isSpeaking: true });
    expect(at(1)).toMatchObject({ mouthState: 'open_small', mouthSource: 'audio' });
    expect(at(2)).toMatchObject({ mouthState: 'open_large', mouthSource: 'audio' });
    expect(at(3)).toMatchObject({ mouthState: 'open_large', mouthSource: 'audio' });
    // 包络越界 → 闭嘴，但仍是音频来源
    expect(at(4)).toMatchObject({ mouthState: 'closed', mouthSource: 'audio' });
    // 独立字幕 Clip 在对白结束后接管
    expect(at(40).mouthSource).toBe('silent');
  });

  it('独立 subtitle Clip 仅在没有激活对白时生效', () => {
    const { stage, assets } = makeStage({
      clips: [
        clip('dialogue', { clipId: 'd1', startFrame: 0, durationFrames: 20, characterInstanceId: 'c1', speakerName: '', text: '对白' }),
        clip('subtitle', { clipId: 'st1', startFrame: 0, durationFrames: 60, text: '纯字幕' }),
      ],
    });
    expect(evaluate({ stage, assets, frame: 10 }).subtitle).toEqual({ source: 'dialogue', id: 'd1', text: '对白', speakerName: '主角实例' });
    expect(evaluate({ stage, assets, frame: 25 }).subtitle).toEqual({ source: 'subtitle', id: 'st1', text: '纯字幕', speakerName: '' });
  });

  it('图片序列按绝对时间选帧，once 播完切到 endPoseId', () => {
    const asset = imageCharacter({
      sequences: [
        {
          sequenceId: 'walk',
          name: '走',
          enabled: true,
          frames: [{ image: 'files/f0.png' }, { image: 'files/f1.png' }, { image: 'files/f2.png' }],
          fps: 10,
          loopMode: 'once',
          defaultPoseId: 'p1',
          endPoseId: 'p2',
          width: 200,
          height: 400,
          anchorX: 100,
          anchorY: 400,
          semantics: [],
        },
        {
          sequenceId: 'spin',
          name: '转圈',
          enabled: true,
          frames: [{ image: 'files/f0.png' }, { image: 'files/f1.png' }, { image: 'files/f2.png' }],
          fps: 10,
          loopMode: 'loop',
          defaultPoseId: null,
          endPoseId: null,
          width: 200,
          height: 400,
          anchorX: 100,
          anchorY: 400,
          semantics: [],
        },
      ],
    });
    const { stage, assets } = makeStage({
      assets: { hero: asset },
      clips: [clip('sequence', { clipId: 'sq1', startFrame: 15, durationFrames: 60, characterInstanceId: 'c1', sequenceId: 'walk', speed: 1 })],
    });
    // clipStart 15：局部帧 0/3/6 → 0ms/100ms/200ms → 帧 0/1/2（序列 fps 10 → 每帧 100ms）
    const f15 = evaluate({ stage, assets, frame: 15 });
    expect(f15.characters[0].sequenceId).toBe('walk');
    expect(f15.characters[0].poseId).toBeNull();
    expect(f15.layers[0]).toMatchObject({ role: 'sequence', file: 'files/f0.png', width: 200, height: 400 });
    expect(evaluate({ stage, assets, frame: 18 }).layers[0].file).toBe('files/f1.png');
    expect(evaluate({ stage, assets, frame: 21 }).layers[0].file).toBe('files/f2.png');
    // 帧 24：局部 9 → 300ms ≥ 总时长 300ms → once 播完 → endPoseId p2
    const done = evaluate({ stage, assets, frame: 24 });
    expect(done.characters[0].sequenceId).toBeNull();
    expect(done.characters[0].poseId).toBe('p2');
    expect(done.layers[0].role).toBe('pose');
    expect(done.layers[0].file).toBe('files/p2.png');
    // 跳帧到同一帧结果完全一致（不依赖逐帧累加）
    expect(evaluate({ stage, assets, frame: 18 })).toEqual(evaluate({ stage, assets, frame: 18 }));
    // loop 序列：帧 24 → 回到第 0 帧
    const looping = makeStage({
      assets: { hero: asset },
      clips: [clip('sequence', { clipId: 'sq2', startFrame: 15, durationFrames: 60, characterInstanceId: 'c1', sequenceId: 'spin', speed: 1 })],
    });
    const loopState = evaluate({ stage: looping.stage, assets: looping.assets, frame: 24 });
    expect(loopState.characters[0].sequenceId).toBe('spin');
    expect(loopState.layers[0].file).toBe('files/f0.png');
  });

  it('资源缺失/停用逐条上报并确定性回退，不崩溃', () => {
    const asset = imageCharacter({
      poses: [pose('p1', { enabled: false }), pose('p2'), pose('p3', { enabled: false })],
    });
    const { stage, assets } = makeStage({
      assets: { hero: asset },
      clips: [
        clip('pose', { clipId: 'pc1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', poseId: 'ghost' }),
        clip('sequence', { clipId: 'sq1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', sequenceId: 'ghostSeq' }),
      ],
    });
    // 序列缺失报错，但姿态仍按 clip 求值
    const missing = evaluate({ stage, assets, frame: 0 });
    expect(missing.issues.map((item) => item.code)).toContain('sequence_missing');
    // 画面确定性回退：ghost 姿态缺失 → defaultPoseId p1 已停用 → 第一个启用姿态 p2
    expect(missing.layers[0].file).toBe('files/p2.png');
  });

  it('停用姿态与文件缺失分别上报 pose_disabled / image_missing', () => {
    const asset = imageCharacter({ poses: [pose('p1'), pose('p2', { enabled: false }), pose('p3')] });
    const { stage, assets } = makeStage({
      assets: { hero: asset },
      files: { hero: ['files/p1.png'] },
      clips: [clip('pose', { clipId: 'pc1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', poseId: 'p2' })],
    });
    const disabled = evaluate({ stage, assets, frame: 0 });
    expect(disabled.issues.some((item) => item.code === 'pose_disabled' && item.clipId === 'pc1')).toBe(true);
    expect(disabled.characters[0].poseId).toBe('p1'); // 回退默认姿态

    const missingFile = makeStage({
      assets: { hero: imageCharacter() },
      files: { hero: ['files/other.png'] },
    });
    const state = evaluate({ stage: missingFile.stage, assets: missingFile.assets, frame: 0 });
    expect(state.issues.some((item) => item.code === 'image_missing' && item.assetId === 'hero')).toBe(true);
  });

  it('素材缺失：material_missing / profile_missing', () => {
    const missingAsset = makeStage({ assets: {} });
    const state = evaluate({ stage: missingAsset.stage, assets: missingAsset.assets, frame: 0 });
    expect(state.issues[0].code).toBe('material_missing');
    expect(state.characters[0].mode).toBe('none');
    expect(state.layers).toHaveLength(0);

    const noProfile = makeStage({ assets: { hero: { assetId: 'hero', name: '空', defaultAnimationMode: 'image' } } });
    const state2 = evaluate({ stage: noProfile.stage, assets: noProfile.assets, frame: 0 });
    expect(state2.issues.map((item) => item.code)).toContain('profile_missing');
    expect(state2.characters[0].mode).toBe('none');
  });

  it('人物不可见时不产出图层，也不报资源问题', () => {
    const { stage, assets } = makeStage({
      assets: {},
      characters: [charInstance({ visible: false })],
    });
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.layers).toEqual([]);
    expect(state.issues).toEqual([]);
    expect(state.characters[0].visible).toBe(false);
  });
});

// ───────────────────────── 骨骼模式 ─────────────────────────

describe('骨骼模式求值', () => {
  const rigInstance = charInstance({
    characterInstanceId: 'r1',
    characterId: 'righero',
    defaultAnimationMode: 'rig',
    x: 540,
    y: 1700,
    scale: 1,
  });

  it('基础姿态渲染：静态根骨下图层与 rest 摆放一致，嘴型槽位与图层顺序生效', () => {
    const { stage, assets } = makeStage({ assets: { righero: rigCharacter() }, characters: [rigInstance] });
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.issues).toEqual([]);
    expect(state.characters[0].mode).toBe('rig');
    expect(state.characters[0].poseId).toBe('idle');
    // 嘴型层 mouthSlot=open_small，未说话（closed）→ 隐藏
    const rigLayers = state.layers.filter((layer) => layer.role === 'rig');
    expect(rigLayers.map((layer) => layer.file)).toEqual(['files/body.png', 'files/arm.png']);
    // 人物实例 zIndex 20，图层内按 zIndex 升序 + rigLayerStep
    expect(rigLayers[0].zIndex).toBeCloseTo(20, 9);
    expect(rigLayers[1].zIndex).toBeCloseTo(20.0001, 9);
    // body：rig 空间左上角 (300−100, 700−200) = (200,500)；实例矩阵 T(540,1700)·T(−300,−1000) = T(240,700)
    expect(rigLayers[0].matrix.tx).toBeCloseTo(440, 5);
    expect(rigLayers[0].matrix.ty).toBeCloseTo(1200, 5);
  });

  it('骨骼动作按绝对时间采样并驱动绑定图层，帧间确定性一致', () => {
    const { stage, assets } = makeStage({
      assets: { righero: rigCharacter() },
      characters: [rigInstance],
      clips: [clip('rig_motion', { clipId: 'm1', startFrame: 0, durationFrames: 15, characterInstanceId: 'r1', motionId: 'wave', speed: 1 })],
    });
    const mid = evaluate({ stage, assets, frame: 5 });
    expect(mid.issues).toEqual([]);
    expect(mid.characters[0].motionId).toBe('wave');
    const armLayer = mid.layers.find((layer) => layer.file === 'files/arm.png')!;
    // 帧 5：arm 骨骼 rotation = 45°（线性插值）
    // rest：arm 骨骼世界 = T(400,1000)；当前 = T(400,1000)·R45 → delta = T(400,1000)·R45·T(−400,−1000)
    // 图层中心 (400,600) → delta → (400,1000) + R45·(0,−400) = (400+282.8427, 1000−282.8427)
    // 实例矩阵（scale 1, rot 0）= T(240,700) → 世界中心 (922.8427, 1417.1573)
    const center = applyMatrix(armLayer.matrix, { x: 50, y: 25 });
    expect(center.x).toBeCloseTo(922.8427, 3);
    expect(center.y).toBeCloseTo(1417.1573, 3);
    // 末帧后（once）停在 90°：R90·(0,−400) = (400, 0) → 中心 rig 空间 (800,1000) → 世界 (1040,1700)
    const ended = evaluate({ stage, assets, frame: 12 });
    const armEnd = ended.layers.find((layer) => layer.file === 'files/arm.png')!;
    const centerEnd = applyMatrix(armEnd.matrix, { x: 50, y: 25 });
    expect(centerEnd.x).toBeCloseTo(1040, 5);
    expect(centerEnd.y).toBeCloseTo(1700, 5);
    // 任意跳帧求值一致
    expect(evaluate({ stage, assets, frame: 5 })).toEqual(evaluate({ stage, assets, frame: 5 }));
    // 动作结束后回到 rest（无姿态覆盖）
    const after = evaluate({ stage, assets, frame: 40 });
    expect(after.characters[0].motionId).toBeNull();
    const armRest = after.layers.find((layer) => layer.file === 'files/arm.png')!;
    const centerRest = applyMatrix(armRest.matrix, { x: 50, y: 25 });
    expect(centerRest.x).toBeCloseTo(640, 5); // rig 空间中心 (400,600) + 实例平移 (240,700)
    expect(centerRest.y).toBeCloseTo(1300, 5);
  });

  it('骨骼姿态 Clip 覆盖覆盖项（overrides）', () => {
    const asset = rigCharacter({
      poses: [
        { poseId: 'idle', name: '待机', categoryId: 'standing', enabled: true, sortOrder: 0, overrides: [], layerVisibility: {}, semantics: [] },
        { poseId: 'wavepose', name: '举手', categoryId: 'standing', enabled: true, sortOrder: 1, overrides: [{ boneId: 'arm', rotation: 90 }], layerVisibility: {}, semantics: [] },
      ],
      motions: [],
      layers: [
        { layerId: 'body', name: '身体', file: 'files/body.png', width: 200, height: 400, x: 300, y: 700, rotation: 0, scaleX: 1, scaleY: 1, boneId: 'root', zIndex: 1, visible: true, role: 'body', mouthSlot: null },
        { layerId: 'arm', name: '手臂', file: 'files/arm.png', width: 100, height: 50, x: 400, y: 600, rotation: 0, scaleX: 1, scaleY: 1, boneId: 'arm', zIndex: 2, visible: true, role: 'arm', mouthSlot: null },
      ],
    });
    const { stage, assets } = makeStage({
      assets: { righero: asset },
      characters: [rigInstance],
      clips: [clip('pose', { clipId: 'pc1', startFrame: 0, durationFrames: 30, characterInstanceId: 'r1', poseId: 'wavepose', mode: 'rig' })],
    });
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.issues).toEqual([]);
    expect(state.characters[0].poseId).toBe('wavepose');
    const armLayer = state.layers.find((layer) => layer.file === 'files/arm.png')!;
    const center = applyMatrix(armLayer.matrix, { x: 50, y: 25 });
    expect(center.x).toBeCloseTo(1040, 5);
    expect(center.y).toBeCloseTo(1700, 5);
  });

  it('骨骼动作驱动不存在的目标 → rig_motion_target_missing（带 clipId）', () => {
    const asset = rigCharacter({
      motions: [
        {
          motionId: 'ghost', name: '坏动作', enabled: true, durationFrames: 10, loop: false, startPoseId: null, endPoseId: null,
          keyframes: [{ frame: 0, targetType: 'bone', targetId: 'missingBone', property: 'rotation', value: 10, easing: 'linear' }],
          semantics: [],
        },
      ],
    });
    const { stage, assets } = makeStage({
      assets: { righero: asset },
      characters: [rigInstance],
      clips: [clip('rig_motion', { clipId: 'm1', startFrame: 0, durationFrames: 15, characterInstanceId: 'r1', motionId: 'ghost' })],
    });
    const state = evaluate({ stage, assets, frame: 2 });
    const issue = state.issues.find((item) => item.code === 'rig_motion_target_missing');
    expect(issue).toBeDefined();
    expect(issue!.clipId).toBe('m1');
    expect(issue!.characterInstanceId).toBe('r1');
  });

  it('骨骼说话时 mouthSlot 图层可见', () => {
    const { stage, assets } = makeStage({
      assets: { righero: rigCharacter() },
      characters: [rigInstance],
      clips: [clip('dialogue', { clipId: 'd1', startFrame: 0, durationFrames: 30, characterInstanceId: 'r1', speakerName: '', text: '嗨' })],
    });
    // 帧 5：局部 5 → 循环嘴型 open_small → mouthSlot 图层可见
    const state = evaluate({ stage, assets, frame: 5 });
    expect(state.characters[0].mouthState).toBe('open_small');
    expect(state.layers.some((layer) => layer.file === 'files/mouth.png')).toBe(true);
    // 帧 0：闭嘴 → 隐藏
    expect(evaluate({ stage, assets, frame: 0 }).layers.some((layer) => layer.file === 'files/mouth.png')).toBe(false);
  });
});

// ───────────────────────── 模式冲突 ─────────────────────────

describe('模式冲突与重叠', () => {
  it('同一人物同帧混用图片序列与骨骼动作 → clip_mode_mismatch，并确定性按图片模式求值', () => {
    const seqAsset = imageCharacter({
      sequences: [
        {
          sequenceId: 'walk', name: '走', enabled: true,
          frames: [{ image: 'files/f0.png' }], fps: 10, loopMode: 'loop', defaultPoseId: null, endPoseId: null,
          width: 200, height: 400, anchorX: 100, anchorY: 400, semantics: [],
        },
      ],
    });
    const hero: CharacterAssetLike = { ...seqAsset, rig: rigCharacter().rig };
    const { stage, assets } = makeStage({
      assets: { hero },
      characters: [charInstance()], // 默认图片模式
      clips: [
        clip('sequence', { clipId: 'sq1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', sequenceId: 'walk', speed: 1 }),
        clip('rig_motion', { clipId: 'm1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', motionId: 'wave' }),
      ],
    });
    const state = evaluate({ stage, assets, frame: 5 });
    const issue = state.issues.find((item) => item.code === 'clip_mode_mismatch');
    expect(issue).toBeDefined();
    expect(issue!.clipIds).toEqual(expect.arrayContaining(['sq1', 'm1']));
    expect(state.characters[0].mode).toBe('image');
    expect(state.layers[0].role).toBe('sequence');
  });

  it('同类型重叠：姿态/交互/骨骼动作重叠逐条上报，并按 clipId 最小者求值', () => {
    const { stage, assets } = makeStage({
      assets: { hero: imageCharacter() },
      clips: [
        clip('pose', { clipId: 'pc-b', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', poseId: 'p2' }),
        clip('pose', { clipId: 'pc-a', startFrame: 10, durationFrames: 30, characterInstanceId: 'c1', poseId: 'p3' }),
      ],
    });
    const state = evaluate({ stage, assets, frame: 15 });
    const overlap = state.issues.find((item) => item.code === 'clip_pose_overlap');
    expect(overlap!.clipIds).toEqual(['pc-a', 'pc-b']);
    expect(state.characters[0].poseId).toBe('p3'); // clipId 最小者 pc-a
  });
});

// ───────────────────────── 对象与交互 ─────────────────────────

describe('对象层与交互对齐', () => {
  const sitInteraction = (extra: Partial<InteractionInstanceLike> = {}): InteractionInstanceLike => ({
    interactionId: 'sit1',
    characterInstanceId: 'c1',
    objectInstanceId: 'o1',
    mode: 'image',
    objectAnchorId: 'seat',
    anchorRole: 'seat_center',
    holdPoseId: 'p2',
    holdSequenceId: null,
    contactX: 0.5,
    contactY: 0.9,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    scaleMultiplier: 1,
    zRelation: 'front',
    ...extra,
  });

  it('对象按锚点摆放并输出后/主/前三层，z 升序排列', () => {
    const { stage, assets } = makeStage({
      assets: { hero: imageCharacter() },
      props: { chair },
      objects: [objectInstance()],
      characters: [charInstance({ defaultAnimationMode: 'image' })],
    });
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.issues).toEqual([]);
    expect(state.layers.map((layer) => layer.role)).toEqual(['back', 'main', 'front', 'pose']);
    expect(state.layers.map((layer) => layer.kind)).toEqual(['object', 'object', 'object', 'character']);
    // 对象锚点 (0.5,1) 在 (700,1200)，w=400,h=300 → 左上角 = (700−200, 1200−300) = (500, 900)
    const topLeft = applyMatrix(state.layers[1].matrix, { x: 0, y: 0 });
    expect(topLeft.x).toBeCloseTo(500, 5);
    expect(topLeft.y).toBeCloseTo(900, 5);
    expect(state.layers[1].width).toBe(400);
    expect(state.layers[1].height).toBe(300);
    expect(state.layers.map((layer) => layer.zIndex)).toEqual([9.95, 10, 10.3, 20]);
  });

  it('交互按锚点对齐人物：接触点落在锚点世界坐标，遮挡关系决定 z', () => {
    const base = { assets: { hero: imageCharacter() }, props: { chair }, objects: [objectInstance()] };
    const frontStage = makeStage({
      ...base,
      interactions: [sitInteraction()],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const state = evaluate({ stage: frontStage.stage, assets: frontStage.assets, frame: 10 });
    expect(state.issues).toEqual([]);
    const char = state.characters[0];
    expect(char.poseId).toBe('p2'); // holdPoseId 覆盖基础姿态
    expect(char.interactionId).toBe('sit1');
    // 锚点世界坐标 = 对象 (700,1200) + (0, (0.25−1)×300) = (700, 975)
    // 接触向量 = (300−0.5×600, 1000−0.9×1000) = (0,100)；实例 scale 0.5 × scaleMultiplier 1 = 0.5
    // → 实例位置 = (700, 975) + 0.5 × (0,100) = (700, 1025)；世界接触点 = (700,1025) + 0.5×(0,−100) = (700,975)
    expect(char.x).toBeCloseTo(700, 5);
    expect(char.y).toBeCloseTo(1025, 5);
    const poseLayer = state.layers.find((layer) => layer.role === 'pose')!;
    const anchorPoint = applyMatrix(poseLayer.matrix, { x: 300, y: 1000 });
    expect(anchorPoint.x).toBeCloseTo(char.x, 5);
    expect(anchorPoint.y).toBeCloseTo(char.y, 5);
    // front：人物在对象最前层之上（z = 10 + 0.4 = 10.4）
    expect(poseLayer.zIndex).toBeCloseTo(10.4, 6);
    expect(state.layers.map((layer) => layer.role)).toEqual(['back', 'main', 'front', 'pose']);

    // between：人物夹在对象主体与前遮挡层之间
    const betweenStage = makeStage({
      ...base,
      interactions: [sitInteraction({ zRelation: 'between' })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const between = evaluate({ stage: betweenStage.stage, assets: betweenStage.assets, frame: 10 });
    expect(between.issues).toEqual([]);
    expect(between.layers.map((layer) => layer.role)).toEqual(['back', 'main', 'pose', 'front']);
    expect(between.layers[2].zIndex).toBeCloseTo(10.15, 6);

    // behind：人物在对象所有层之下
    const behindStage = makeStage({
      ...base,
      interactions: [sitInteraction({ zRelation: 'behind' })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const behind = evaluate({ stage: behindStage.stage, assets: behindStage.assets, frame: 10 });
    expect(behind.layers.map((layer) => layer.role)).toEqual(['pose', 'back', 'main', 'front']);
  });

  it('between 缺少前景遮挡层时报 occlusion_layer_missing 警告并退化为 front', () => {
    const { stage, assets } = makeStage({
      assets: { hero: imageCharacter() },
      props: { chair: { ...chair, occlusion: { back: 'files/chair_back.png', front: null } } },
      objects: [objectInstance()],
      interactions: [sitInteraction({ zRelation: 'between' })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const state = evaluate({ stage, assets, frame: 10 });
    const warning = state.issues.find((item) => item.code === 'occlusion_layer_missing');
    expect(warning).toBeDefined();
    expect(warning!.severity).toBe('warning');
    const poseLayer = state.layers.find((layer) => layer.role === 'pose')!;
    expect(poseLayer.zIndex).toBeCloseTo(10.4, 6);
  });

  it('交互叠加偏移/旋转/缩放倍率；锚点缺失报 interaction_anchor_missing', () => {
    const rotated = objectInstance({ rotation: 90 });
    const { stage, assets } = makeStage({
      assets: { hero: imageCharacter() },
      props: { chair },
      objects: [rotated],
      interactions: [sitInteraction({ offsetX: 10, rotation: 90, scaleMultiplier: 2 })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const state = evaluate({ stage, assets, frame: 5 });
    // 对象绕中心 (700,1200) 顺时针 90°：锚点局部 (0,−225) → (225, 0) → 世界 (925, 1200)
    // rotationEff = 0 + 90 = 90；scaleEff = 0.5 × 2 = 1
    // 接触向量 (0,100) × 1 → R90 → (−100, 0)
    // 偏移 (10,0) 按对象旋转 90° → (0, 10)；anchorWorld.rotation = 90 + 0 = 90
    // placement = (925,1200) + (−100,0) + (0,10) = (825, 1210)
    const char = state.characters[0];
    expect(char.x).toBeCloseTo(825, 5);
    expect(char.y).toBeCloseTo(1210, 5);
    expect(char.rotation).toBe(90);
    expect(char.scale).toBe(1);
    const poseLayer = state.layers.find((layer) => layer.role === 'pose')!;
    // 人物旋转 90°：局部锚点 (300,1000) 仍映射到实例位置
    const anchorPoint = applyMatrix(poseLayer.matrix, { x: 300, y: 1000 });
    expect(anchorPoint.x).toBeCloseTo(char.x, 5);
    expect(anchorPoint.y).toBeCloseTo(char.y, 5);

    const broken = makeStage({
      assets: { hero: imageCharacter() },
      props: { chair },
      objects: [objectInstance()],
      interactions: [sitInteraction({ objectAnchorId: 'ghostAnchor' })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const brokenState = evaluate({ stage: broken.stage, assets: broken.assets, frame: 5 });
    expect(brokenState.issues.some((item) => item.code === 'interaction_anchor_missing')).toBe(true);
  });

  it('交互绑定缺失对象或缺失交互定义逐条上报', () => {
    const missingDef = makeStage({
      assets: { hero: imageCharacter() },
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'nope' })],
    });
    const state = evaluate({ stage: missingDef.stage, assets: missingDef.assets, frame: 5 });
    expect(state.issues.some((item) => item.code === 'clip_resource_missing' && item.clipId === 'ic1')).toBe(true);

    const missingObject = makeStage({
      assets: { hero: imageCharacter() },
      props: { chair },
      objects: [],
      interactions: [sitInteraction()],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    const state2 = evaluate({ stage: missingObject.stage, assets: missingObject.assets, frame: 5 });
    expect(state2.issues.some((item) => item.code === 'interaction_object_missing')).toBe(true);
  });

  it('交互保持图片序列：播放完成后停在 holdPoseId', () => {
    const asset = imageCharacter({
      sequences: [
        {
          sequenceId: 'sitdown', name: '坐下', enabled: true,
          frames: [{ image: 'files/f0.png' }, { image: 'files/f1.png' }], fps: 10, loopMode: 'once',
          defaultPoseId: 'p1', endPoseId: null, width: 200, height: 400, anchorX: 100, anchorY: 400, semantics: [],
        },
      ],
    });
    const { stage, assets } = makeStage({
      assets: { hero: asset },
      props: { chair },
      objects: [objectInstance()],
      interactions: [sitInteraction({ holdPoseId: 'p3', holdSequenceId: 'sitdown', zRelation: 'between' })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 60, characterInstanceId: 'c1', interactionId: 'sit1' })],
    });
    // 帧 3：局部 3 → 100ms → 序列第 2 帧（fps 10 → 每帧 100ms）
    const playing = evaluate({ stage, assets, frame: 3 });
    expect(playing.issues).toEqual([]);
    expect(playing.characters[0].sequenceId).toBe('sitdown');
    expect(playing.layers.find((layer) => layer.role === 'sequence')!.file).toBe('files/f1.png');
    // 帧 6 起：序列 once 播完（200ms）→ 停在交互保持姿态 p3
    const settled = evaluate({ stage, assets, frame: 9 });
    expect(settled.characters[0].sequenceId).toBeNull();
    expect(settled.characters[0].poseId).toBe('p3');
    expect(settled.layers.find((layer) => layer.role === 'pose')!.file).toBe('files/p3.png');
  });

  it('骨骼模式交互以 rig.base 为画布对齐', () => {
    const rigInstance = charInstance({
      characterInstanceId: 'r1',
      characterId: 'righero',
      defaultAnimationMode: 'rig',
      x: 100,
      y: 1700,
      scale: 1,
    });
    const rigAsset = rigCharacter({
      poses: [
        { poseId: 'idle', name: '待机', categoryId: 'standing', enabled: true, sortOrder: 0, overrides: [], layerVisibility: {}, semantics: [] },
        { poseId: 'sitpose', name: '坐姿', categoryId: 'sitting', enabled: true, sortOrder: 1, overrides: [{ boneId: 'root', x: 300, y: 900 }], layerVisibility: {}, semantics: [] },
      ],
    });
    const { stage, assets } = makeStage({
      assets: { righero: rigAsset },
      characters: [rigInstance],
      props: { chair },
      objects: [objectInstance()],
      interactions: [sitInteraction({ characterInstanceId: 'r1', mode: 'rig', holdPoseId: 'sitpose', contactX: 0.5, contactY: 0.9 })],
      clips: [clip('interaction', { clipId: 'ic1', startFrame: 0, durationFrames: 30, characterInstanceId: 'r1', interactionId: 'sit1' })],
    });
    const state = evaluate({ stage, assets, frame: 5 });
    expect(state.issues).toEqual([]);
    expect(state.characters[0].mode).toBe('rig');
    expect(state.characters[0].poseId).toBe('sitpose');
    expect(state.characters[0].x).toBeCloseTo(700, 5);
    expect(state.characters[0].y).toBeCloseTo(1075, 5);
    // 骨骼根骨在姿态中移动 (0,−100) → body 图层左上角随之下移/上移 100
    const body = state.layers.find((layer) => layer.file === 'files/body.png')!;
    // rig 空间 body 左上角 = (200, 500) + delta(0,−100) = (200, 400)（root 从 (300,1000) → (300,900)）
    // 实例矩阵 = T(700,1075)·T(−300,−1000) = T(400, 75) → 世界 (600, 475)
    const topLeft = applyMatrix(body.matrix, { x: 0, y: 0 });
    expect(topLeft.x).toBeCloseTo(600, 5);
    expect(topLeft.y).toBeCloseTo(475, 5);
  });
});

// ───────────────────────── 背景与场景 ─────────────────────────

describe('背景与场景', () => {
  it('场景背景独立输出，文件缺失报 image_missing', () => {
    const { stage, assets } = makeStage({
      backgroundAssetId: 'room',
      scenes: { room: { assetId: 'room', name: '房间', background: { file: 'files/room.png', width: 1080, height: 1920 } } },
      files: { room: ['files/other.png'] },
    });
    const state = evaluate({ stage, assets, frame: 0 });
    expect(state.background).toEqual({ assetId: 'room', file: 'files/room.png' });
    expect(state.issues.some((item) => item.code === 'image_missing' && item.assetId === 'room')).toBe(true);
  });

  it('未知场景返回 null', () => {
    const { stage, assets } = makeStage();
    expect(evaluateStageFrame({ stage, assets, sceneId: 'ghost', frame: 0 })).toBeNull();
  });

  it('输出包含帧、fps、场景时长与逻辑尺寸', () => {
    const { stage, assets } = makeStage({ clips: [clip('pose', { startFrame: 0, durationFrames: 90, characterInstanceId: 'c1', poseId: 'p1' })] });
    const state = evaluate({ stage, assets, frame: 3 });
    expect(state.frame).toBe(3);
    expect(state.fps).toBe(30);
    expect(state.durationFrames).toBe(120);
    expect(state.logicalWidth).toBe(1080);
    expect(state.logicalHeight).toBe(1920);
    expect(state.sceneId).toBe('s1');
    expect(state.sceneName).toBe('场景一');
  });
});
