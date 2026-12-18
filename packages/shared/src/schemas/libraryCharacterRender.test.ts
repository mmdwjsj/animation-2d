import { describe, expect, it } from 'vitest';
import { libraryCharacterFrame, libraryPoseOf, type LibraryCharacterRender } from './libraryCharacterRender';

const render: LibraryCharacterRender = {
  assetId: 'char-1',
  name: '老张',
  defaultPoseId: 'standing',
  poses: [
    { poseId: 'standing', file: 'poses/standing/full.png', width: 360, height: 600, anchorX: 0.5, anchorY: 1 },
    { poseId: 'side_lying', file: 'poses/side_lying/full.png', width: 360, height: 600, anchorX: 0.5, anchorY: 0.9 },
  ],
};

describe('素材库人物渲染投影', () => {
  it('按稳定 ID 取姿态，缺省回退默认姿态，未知 ID 也回退默认姿态而非猜测', () => {
    expect(libraryPoseOf(render, 'side_lying')?.file).toBe('poses/side_lying/full.png');
    expect(libraryPoseOf(render)?.poseId).toBe('standing');
    expect(libraryPoseOf(render, null)?.poseId).toBe('standing');
    expect(libraryPoseOf(render, 'unknown')?.poseId).toBe('standing');
  });

  it('无默认姿态时使用第一个可用姿态', () => {
    expect(libraryPoseOf({ ...render, defaultPoseId: null }, undefined)?.poseId).toBe('standing');
  });

  it('帧几何按实例宽度缩放，锚点与 characterFrame 语义一致', () => {
    const frame = libraryCharacterFrame({ x: 540, y: 1600, width: 180 }, render.poses[0]);
    expect(frame.scale).toBe(0.5);
    expect(frame.width).toBe(180);
    expect(frame.height).toBe(300);
    expect(frame.originX).toBe(450);
    expect(frame.originY).toBe(1300);
    expect(frame.anchorX).toBe(0.5);
    expect(frame.anchorY).toBe(1);
  });
});
