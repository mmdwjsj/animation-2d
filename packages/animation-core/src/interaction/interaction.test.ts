import { describe, expect, it } from 'vitest';
import {
  Z_SORT_OFFSETS,
  computeInteractionPlacement,
  interactionCharacterZ,
  objectAnchorWorld,
} from './interaction';

const object = { x: 500, y: 1000, width: 200, height: 400, rotation: 0 };

describe('objectAnchorWorld 对象锚点世界坐标', () => {
  it('未旋转时按对象锚点归一化位置计算', () => {
    const world = objectAnchorWorld({ x: 0.5, y: 0.25, rotation: 0 }, object, { anchorX: 0.5, anchorY: 1 });
    expect(world.x).toBeCloseTo(500, 6);
    expect(world.y).toBeCloseTo(700, 6); // 1000 + (0.25 − 1) × 400
    expect(world.rotation).toBe(0);
  });

  it('对象旋转会带动锚点世界坐标与朝向', () => {
    const world = objectAnchorWorld({ x: 0.5, y: 0.25, rotation: 10 }, { ...object, rotation: 90 }, { anchorX: 0.5, anchorY: 1 });
    expect(world.x).toBeCloseTo(800, 5); // (0, −300) 顺时针 90° → (300, 0)
    expect(world.y).toBeCloseTo(1000, 5);
    expect(world.rotation).toBe(100);
  });

  it('锚点缺失时退化为对象实例位置', () => {
    const world = objectAnchorWorld(null, { ...object, rotation: 15 });
    expect(world).toEqual({ x: 500, y: 1000, rotation: 15 });
  });
});

describe('computeInteractionPlacement 接触点对齐', () => {
  const canvas = { width: 600, height: 1000, anchorX: 300, anchorY: 1000 };
  const instance = { x: 120, y: 1700, scale: 1, rotation: 0 };

  it('接触点精确落在对象锚点世界坐标上', () => {
    const result = computeInteractionPlacement({
      instance,
      object,
      objectAnchor: { anchorX: 0.5, anchorY: 1 },
      anchor: { x: 0.5, y: 0.25, rotation: 0 },
      interaction: { contactX: 0.5, contactY: 0.9, offsetX: 0, offsetY: 0, rotation: 0, scaleMultiplier: 1 },
      canvas,
    });
    expect(result.anchorMissing).toBe(false);
    // 接触向量 = (300 − 0.5×600, 1000 − 0.9×1000) = (0, 100)
    expect(result.contactVector).toEqual({ x: 0, y: 100 });
    expect(result.placement).toEqual({ x: 500, y: 800, scale: 1, rotation: 0 });
    // 验证：人物画布上的接触点 (0.5×600, 0.9×1000) = (300, 900)
    // 世界位置 = placement + (contact − canvasAnchor) = (500,800) + (0,−100) = (500,700) = anchorWorld
    expect(result.placement.x + 300 - canvas.anchorX).toBeCloseTo(500, 6);
    expect(result.placement.y + 900 - canvas.anchorY).toBeCloseTo(700, 6);
  });

  it('叠加旋转/缩放倍率与按对象旋转的偏移', () => {
    const result = computeInteractionPlacement({
      instance: { x: 0, y: 0, scale: 1, rotation: 0 },
      object: { ...object, rotation: 90 },
      objectAnchor: { anchorX: 0.5, anchorY: 1 },
      anchor: { x: 0.5, y: 0.25, rotation: 0 },
      interaction: { contactX: 0.5, contactY: 0.9, offsetX: 10, offsetY: 0, rotation: 90, scaleMultiplier: 1 },
      canvas,
    });
    // anchorWorld = (800, 1000)，rotation = 90
    // 接触向量 (0,100) 旋转 90° → (−100, 0)
    // 偏移 (10,0) 按对象旋转 90° → (0, 10)
    expect(result.placement.x).toBeCloseTo(700, 5);
    expect(result.placement.y).toBeCloseTo(1010, 5);
    expect(result.placement.rotation).toBe(90);
    expect(result.placement.scale).toBe(1);
  });

  it('scaleMultiplier 同时缩放人物与接触向量', () => {
    const result = computeInteractionPlacement({
      instance: { x: 0, y: 0, scale: 0.5, rotation: 0 },
      object: { ...object, rotation: 0 },
      objectAnchor: { anchorX: 0.5, anchorY: 1 },
      anchor: { x: 0.5, y: 0.25, rotation: 0 },
      interaction: { contactX: 0.5, contactY: 0.9, offsetX: 0, offsetY: 0, rotation: 0, scaleMultiplier: 2 },
      canvas,
    });
    expect(result.placement.scale).toBeCloseTo(1, 6);
    expect(result.placement.y).toBeCloseTo(800, 6);
  });

  it('锚点缺失时仍返回 placement 并标记 anchorMissing', () => {
    const result = computeInteractionPlacement({
      instance,
      object: { ...object, rotation: 0 },
      objectAnchor: { anchorX: 0.5, anchorY: 1 },
      anchor: null,
      interaction: { contactX: 0.5, contactY: 0.9, offsetX: 0, offsetY: 0, rotation: 0, scaleMultiplier: 1 },
      canvas,
    });
    expect(result.anchorMissing).toBe(true);
    expect(result.anchorWorld).toEqual({ x: 500, y: 1000, rotation: 0 });
    expect(result.placement).toEqual({ x: 500, y: 1100, scale: 1, rotation: 0 });
  });
});

describe('遮挡排序键', () => {
  it('对象后层 < 主体 < 夹层 < 前层 < 人物最前；身后低于主体', () => {
    expect(Z_SORT_OFFSETS.propBack).toBeLessThan(Z_SORT_OFFSETS.propMain);
    expect(Z_SORT_OFFSETS.propMain).toBeLessThan(Z_SORT_OFFSETS.charBetween);
    expect(Z_SORT_OFFSETS.charBetween).toBeLessThan(Z_SORT_OFFSETS.propFront);
    expect(Z_SORT_OFFSETS.propFront).toBeLessThan(Z_SORT_OFFSETS.charFront);
    expect(Z_SORT_OFFSETS.charBehind).toBeLessThan(Z_SORT_OFFSETS.propBack);
  });

  it('interactionCharacterZ 按关系映射偏移', () => {
    expect(interactionCharacterZ(10, 'front')).toBe(10 + Z_SORT_OFFSETS.charFront);
    expect(interactionCharacterZ(10, 'behind')).toBe(10 + Z_SORT_OFFSETS.charBehind);
    expect(interactionCharacterZ(10, 'between')).toBe(10 + Z_SORT_OFFSETS.charBetween);
  });
});
