import { hitTest, type Point } from '@animation/animation-core';
import type { CharacterAsset, LibraryCharacterRender, StageData } from '@animation/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { boundsFor, buildHitTargets } from '../features/stage-editor/layerGeometry';
import { selectActiveScene, useStageStore } from './stageStore';

const PROJECT_ID = '00000000-0000-4000-8000-000000000002';

const posture = {
  size: { width: 360, height: 600 },
  anchor: { x: 180, y: 600 },
  anchorLabel: '脚底中心',
  layers: [],
};

/** 只有老王是 V1.0 分层人物；王经理是素材库完整图片人物。 */
const characterAssets: CharacterAsset[] = [
  {
    id: 'char-old-wang',
    name: '老王',
    descriptor: {
      id: 'char-old-wang', name: '老王', version: 1,
      postures: { standing: posture, sitting: { ...posture, anchor: { x: 180, y: 580 } } },
    },
  },
];

const libraryCharacters: LibraryCharacterRender[] = [
  {
    assetId: 'char-manager',
    name: '王经理',
    defaultPoseId: 'standing',
    poses: [
      { poseId: 'standing', file: 'poses/standing/full.png', width: 360, height: 600, anchorX: 0.5, anchorY: 1 },
      { poseId: 'sitting', file: 'poses/sitting/full.png', width: 360, height: 600, anchorX: 0.5, anchorY: 1 },
    ],
  },
];

function makeStage(): StageData {
  return {
    projectId: PROJECT_ID,
    version: 1,
    activeSceneId: 'scene-1',
    language: 'zh',
    scenes: [
      {
        id: 'scene-1',
        name: '公司办公室',
        backgroundAssetId: null,
        objects: [],
        characters: [
          {
            id: 'char-1', assetId: 'char-old-wang', name: '老王',
            x: 180, y: 1650, width: 300,
            posture: 'standing', eyeState: 'open', mouthState: 'closed',
            visible: true, zIndex: 0,
          },
          {
            id: 'char-2', assetId: 'char-manager', name: '王经理',
            x: 600, y: 1650, width: 300, poseId: 'standing',
            posture: 'standing', eyeState: 'open', mouthState: 'closed',
            visible: true, zIndex: 1,
          },
        ],
        dialogueEvents: [],
      },
    ],
  };
}

beforeEach(() => {
  useStageStore.setState({
    stage: makeStage(),
    assets: [],
    characters: characterAssets,
    libraryCharacters,
    historyPast: [],
    historyFuture: [],
    historyBatch: null,
    selectedId: null,
    saveStatus: 'saved',
    saveError: null,
    limitNotice: null,
  });
});

const state = () => useStageStore.getState();
const characters = () => selectActiveScene(state())!.characters;
const manager = () => characters().find((item) => item.id === 'char-2')!;

describe('素材库完整图片人物：命中 / 拖动 / 属性编辑共用同一份几何', () => {
  it('命中测试能选中素材库人物，包围盒与 geometry 一致', () => {
    const scene = selectActiveScene(state())!;
    const targets = buildHitTargets(scene, [], characterAssets, libraryCharacters);
    expect(targets.map((item) => item.id)).toEqual(['char-1', 'char-2']);
    const point: Point = { x: 600, y: 1350 };
    expect(hitTest(point, targets)).toBe('char-2');
    const bounds = boundsFor(scene, 'char-2', [], characterAssets, libraryCharacters);
    expect(bounds).toEqual({ x: 450, y: 1150, width: 300, height: 500 });
  });

  it('moveCharacter 能移动素材库人物并压入一条历史', () => {
    state().moveCharacter('char-2', 700, 1600);
    expect(manager().x).toBe(700);
    expect(manager().y).toBe(1600);
    expect(state().historyPast).toHaveLength(1);
  });

  it('moveCharacter 对素材库人物同样按锚点做画布边界约束', () => {
    state().moveCharacter('char-2', 99999, 99999);
    expect(manager().x).toBe(930); // 1080 - 0.5 * 300
    expect(manager().y).toBe(1920); // 1920 - 0 * 500
  });

  it('updateCharacter 能改素材库人物的尺寸与坐标，不再被 V1.0 校验拒绝', () => {
    state().updateCharacter('char-2', { width: 400 });
    expect(manager().width).toBe(400);
    state().updateCharacter('char-2', { x: 99999, y: 1500 });
    expect(manager().x).toBe(880); // 1080 - 0.5 * 400
    expect(manager().y).toBe(1500);
    expect(state().historyPast).toHaveLength(2);
  });

  it('updateCharacter 改姿态时不改动逻辑锚点，且 poseId 保持不变', () => {
    state().updateCharacter('char-2', { posture: 'sitting' });
    expect(manager().posture).toBe('sitting');
    expect(manager().poseId).toBe('standing');
    expect(manager().x).toBe(600);
    expect(manager().y).toBe(1650);
  });

  it('没有渲染目录条目时不猜测几何，拖动与属性编辑保持原状', () => {
    useStageStore.setState({ libraryCharacters: [] });
    state().moveCharacter('char-2', 700, 1600);
    state().updateCharacter('char-2', { width: 400 });
    expect(manager().x).toBe(600);
    expect(manager().y).toBe(1650);
    expect(manager().width).toBe(300);
    expect(state().historyPast).toHaveLength(0);
  });

  it('V1.0 分层人物行为不受影响', () => {
    state().moveCharacter('char-1', 300, 1600);
    expect(characters().find((item) => item.id === 'char-1')!.x).toBe(300);
    expect(state().historyPast).toHaveLength(1);
  });
});
