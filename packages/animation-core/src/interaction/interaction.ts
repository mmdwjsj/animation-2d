import { rotateVector } from '../math/affine';
import type { ObjectAnchorLike, ObjectInstanceLike, ZRelationLike } from '../timeline/types';

/**
 * 对象锚点与交互对齐（PRD 7）。
 *
 * 对象锚点世界坐标：
 *   anchorWorld = obj.pos + R(obj.rotation) · ((anchor.x − obj.anchorX) · w, (anchor.y − obj.anchorY) · h)
 *   带 2.5D 深度/翻转时：obj.pos.y 先叠加深度纵向偏移，局部向量按深度缩放倍率放大/缩小，
 *   flipX 时局部 x 取反（镜像），使锚点跟随对象的渲染变换。
 * 人物对齐（contact 为人物画布上的归一化接触点，anchorCanvas 为人物锚点）：
 *   contactVec   = (anchorCanvas.x − contact.x · canvasW, anchorCanvas.y − contact.y · canvasH)
 *   rotationEff  = instance.rotation + interaction.rotation
 *   scaleEff     = instance.scale · interaction.scaleMultiplier
 *   posEff       = anchorWorld.pos + R(rotationEff) · (scaleEff · contactVec)
 *                  + R(anchorWorld.rotation) · (interaction.offsetX, interaction.offsetY)
 *   flipX 时人物画布水平镜像，接触向量 x 分量取反，接触点仍落在对象锚点上。
 * 即：接触点精确落在对象锚点上，再叠加项目内偏移/旋转/缩放。
 */

export interface InteractionAnchorWorld {
  x: number;
  y: number;
  /** 对象旋转 + 锚点局部旋转（度）。 */
  rotation: number;
}

/** 对象实例的 2.5D 深度折算结果（scale 为深度缩放倍率，flipX 为水平翻转）。 */
export interface ObjectDepthTransform {
  scale?: number;
  flipX?: boolean;
}

export function objectAnchorWorld(
  anchor: Pick<ObjectAnchorLike, 'x' | 'y' | 'rotation'> | null,
  object: Pick<ObjectInstanceLike, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  objectAnchor: { anchorX: number; anchorY: number } = { anchorX: 0.5, anchorY: 1 },
  objectTransform?: ObjectDepthTransform,
): InteractionAnchorWorld {
  if (!anchor) {
    return { x: object.x, y: object.y, rotation: object.rotation };
  }
  const scale = objectTransform?.scale ?? 1;
  const flipX = objectTransform?.flipX === true;
  const localX = (anchor.x - objectAnchor.anchorX) * object.width * scale * (flipX ? -1 : 1);
  const localY = (anchor.y - objectAnchor.anchorY) * object.height * scale;
  const rotated = rotateVector(localX, localY, object.rotation);
  return {
    x: object.x + rotated.x,
    y: object.y + rotated.y,
    rotation: object.rotation + anchor.rotation,
  };
}

export interface PlacementLike {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  /** 人物实例水平翻转；省略按 false 处理。 */
  flipX?: boolean;
}

export interface InteractionPlacementInput {
  instance: PlacementLike;
  object: Pick<ObjectInstanceLike, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
  objectAnchor?: { anchorX: number; anchorY: number };
  /** 对象实例的 2.5D 深度折算（scale=深度缩放倍率，flipX=水平翻转）；省略时按无深度处理。 */
  objectTransform?: ObjectDepthTransform;
  anchor: Pick<ObjectAnchorLike, 'x' | 'y' | 'rotation'> | null;
  /** 人物侧接触参数（归一化）与项目内调整参数。 */
  interaction: {
    contactX: number;
    contactY: number;
    offsetX: number;
    offsetY: number;
    rotation: number;
    scaleMultiplier: number;
  };
  /** 接触点所在画布尺寸与锚点（图片模式：姿态/序列画布；骨骼模式：rig.base）。 */
  canvas: { width: number; height: number; anchorX: number; anchorY: number };
}

export interface InteractionPlacementResult {
  placement: PlacementLike;
  anchorWorld: InteractionAnchorWorld;
  contactVector: { x: number; y: number };
  anchorMissing: boolean;
}

export function computeInteractionPlacement(input: InteractionPlacementInput): InteractionPlacementResult {
  const { instance, object, interaction, canvas } = input;
  const anchorMissing = input.anchor === null;
  const anchorWorld = objectAnchorWorld(input.anchor, object, input.objectAnchor, input.objectTransform);
  const contactVector = {
    x: instance.flipX === true ? -(canvas.anchorX - interaction.contactX * canvas.width) : canvas.anchorX - interaction.contactX * canvas.width,
    y: canvas.anchorY - interaction.contactY * canvas.height,
  };
  const rotationEff = instance.rotation + interaction.rotation;
  const scaleEff = instance.scale * interaction.scaleMultiplier;
  const rotatedContact = rotateVector(contactVector.x * scaleEff, contactVector.y * scaleEff, rotationEff);
  const offset = rotateVector(interaction.offsetX, interaction.offsetY, anchorWorld.rotation);
  return {
    placement: {
      x: anchorWorld.x + rotatedContact.x + offset.x,
      y: anchorWorld.y + rotatedContact.y + offset.y,
      scale: scaleEff,
      rotation: rotationEff,
      ...(instance.flipX === true ? { flipX: true } : {}),
    },
    anchorWorld,
    contactVector,
    anchorMissing,
  };
}

/**
 * 遮挡排序键（升序）：
 *   对象后层 = z − 0.05 < 对象主体 = z < 人物「between」= z + 0.15
 *   < 对象前层 = z + 0.3 < 人物「front」= z + 0.4
 *   人物「behind」= z − 0.2（在所有对象图层之下）
 */
export const Z_SORT_OFFSETS = {
  propBack: -0.05,
  propMain: 0,
  charBetween: 0.15,
  propFront: 0.3,
  charFront: 0.4,
  charBehind: -0.2,
  /** 同一人物内部 rig 图层顺序的步长（最多 300 层 → 0.03 < 0.05 间距）。 */
  rigLayerStep: 0.0001,
} as const;

/** 人物相对对象的排序键。between 在缺少前景层时退化为 front（由校验给出 warning）。 */
export function interactionCharacterZ(objectZ: number, relation: ZRelationLike): number {
  if (relation === 'behind') return objectZ + Z_SORT_OFFSETS.charBehind;
  if (relation === 'between') return objectZ + Z_SORT_OFFSETS.charBetween;
  return objectZ + Z_SORT_OFFSETS.charFront;
}
