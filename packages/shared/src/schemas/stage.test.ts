import { describe, expect, it } from 'vitest';
import { characterInstanceSchema, clipSchema, objectInstanceSchema, transformClipSchema, transformKeyframeSchema } from './stage';

const baseObject = {
  objectInstanceId: 'obj_1',
  assetId: 'chair',
  name: '椅子',
  x: 700,
  y: 1200,
  width: 400,
  height: 300,
};

const baseCharacter = {
  characterInstanceId: 'char_1',
  characterId: 'hero',
  name: '主角',
  defaultAnimationMode: 'image' as const,
  x: 540,
  y: 1600,
};

describe('舞台实例的 2.5D 深度与翻转字段', () => {
  it('旧数据缺少 depth/flipX 时解析为默认值 0 / false', () => {
    const object = objectInstanceSchema.parse(baseObject);
    expect(object.depth).toBe(0);
    expect(object.flipX).toBe(false);
    const character = characterInstanceSchema.parse(baseCharacter);
    expect(character.depth).toBe(0);
    expect(character.flipX).toBe(false);
  });

  it('显式 depth/flipX 解析并保留', () => {
    const object = objectInstanceSchema.parse({ ...baseObject, depth: -600, flipX: true });
    expect(object.depth).toBe(-600);
    expect(object.flipX).toBe(true);
    const character = characterInstanceSchema.parse({ ...baseCharacter, depth: 1200, flipX: true });
    expect(character.depth).toBe(1200);
    expect(character.flipX).toBe(true);
  });

  it('拒绝非有限 depth 与非布尔 flipX', () => {
    expect(objectInstanceSchema.safeParse({ ...baseObject, depth: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(characterInstanceSchema.safeParse({ ...baseCharacter, flipX: 'yes' }).success).toBe(false);
  });
});

describe('变换 Clip 的 schema', () => {
  const baseClip = {
    clipId: 'clip-transform-1',
    startFrame: 10,
    durationFrames: 60,
    type: 'transform' as const,
    targetId: 'obj_1',
  };

  it('缺省 targetKind 为 character、缺省 keyframes 为空数组', () => {
    const clip = transformClipSchema.parse({ ...baseClip, targetId: 'char_1' });
    expect(clip.targetKind).toBe('character');
    expect(clip.keyframes).toEqual([]);
  });

  it('对象目标与完整关键帧解析并补全默认缓动', () => {
    const clip = clipSchema.parse({
      ...baseClip,
      targetKind: 'object',
      keyframes: [
        { frame: 0, property: 'depth', value: -600, easing: 'easeIn' },
        { frame: 59, property: 'depth', value: 600 },
        { frame: 30, property: 'scale', value: 1.2 },
      ],
    });
    expect(clip.type).toBe('transform');
    if (clip.type !== 'transform') return;
    expect(clip.targetKind).toBe('object');
    expect(clip.targetId).toBe('obj_1');
    expect(clip.keyframes[0]).toEqual({ frame: 0, property: 'depth', value: -600, easing: 'easeIn' });
    expect(clip.keyframes[1]?.easing).toBe('linear');
    expect(clip.keyframes[2]).toEqual({ frame: 30, property: 'scale', value: 1.2, easing: 'linear' });
  });

  it('缩放关键帧必须大于 0，其余属性允许负值', () => {
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'scale', value: 0 }).success).toBe(false);
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'scale', value: -1 }).success).toBe(false);
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'scale', value: 0.5 }).success).toBe(true);
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'rotation', value: -45 }).success).toBe(true);
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'depth', value: -1200 }).success).toBe(true);
  });

  it('拒绝未知属性、负帧号与非整数帧号', () => {
    expect(transformKeyframeSchema.safeParse({ frame: 0, property: 'opacity', value: 1 }).success).toBe(false);
    expect(transformKeyframeSchema.safeParse({ frame: -1, property: 'depth', value: 0 }).success).toBe(false);
    expect(transformKeyframeSchema.safeParse({ frame: 1.5, property: 'depth', value: 0 }).success).toBe(false);
  });
});
