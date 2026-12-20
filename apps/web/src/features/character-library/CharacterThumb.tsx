import {
  resolvePoseLayers,
  type CharacterEditorDescriptor,
  type EyeState,
  type MouthState,
  type Posture,
} from '@animation/shared';
import { characterAssetUrl } from '../../lib/api';

interface CharacterThumbProps {
  assetId: string;
  descriptor: CharacterEditorDescriptor;
  posture?: Posture;
  /** 阶段三/四：按姿态 ID 取图；分层模式按「专属 > 共享」解析槽位。 */
  poseId?: string;
  eyeState?: EyeState;
  mouthState?: MouthState;
  /** 完整图片模式下指定要展示的文件（如某个嘴型变体）；不传则按姿态主图。 */
  fileOverride?: string;
  /** 覆盖文件的名称，用于图片 alt 与未配置提示。 */
  overrideLabel?: string;
  className?: string;
}

/**
 * 用人物描述符里的真实文件组合出预览（PRD 6.3 / 6.4 / 6.5）。
 * 完整图片模式显示该姿态整图；分层模式按眼睛/嘴型状态筛选可见层并按 zIndex 叠加。
 * 不使用示例图片或占位人物。
 */
export default function CharacterThumb({
  assetId,
  descriptor,
  posture = 'standing',
  poseId,
  eyeState = 'open',
  mouthState = 'closed',
  fileOverride,
  overrideLabel,
  className = 'w-full',
}: CharacterThumbProps) {
  if (descriptor.mode === 'full_image') {
    // 姿态图片以 poses 为主数据源；未传 poseId 时回退到 V1.2 兼容视图。
    const pose = descriptor.poses.find((item) => item.id === (poseId ?? posture));
    const file = fileOverride ?? (pose?.assets.fullImage || descriptor.fullImage[posture]?.file || '');
    const label = overrideLabel ?? pose?.name ?? (posture === 'standing' ? '站立' : '坐着');
    return (
      <div className={`flex items-center justify-center overflow-hidden bg-page ${className}`}>
        {file ? (
          <img
            src={characterAssetUrl(assetId, file)}
            alt={`${descriptor.name} ${label}`}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        ) : (
          <p className="px-2 text-center text-[11px] leading-5 text-muted">
            {label}图片未配置
          </p>
        )}
      </div>
    );
  }

  // 阶段四：分层模式且指定姿态时，按姿态槽位解析专属覆盖与人物共享素材。
  const pose = descriptor.poses.find((item) => item.id === poseId);
  if (descriptor.mode === 'layered' && pose && poseId) {
    const { width, height } = pose.defaultSize ?? { width: 360, height: 600 };
    const layers = resolvePoseLayers(descriptor, poseId)
      .filter((item) => item.file !== '' && item.geometry.visible)
      .filter((item) => {
        const [role, variant] = item.slot.split(':');
        if (role === 'eyes') return variant === eyeState;
        if (role === 'mouth') return variant === mouthState;
        return true;
      })
      .sort((a, b) => a.geometry.zIndex - b.geometry.zIndex);
    return (
      <div
        className={`relative overflow-hidden bg-page ${className}`}
        style={{ aspectRatio: `${width} / ${height}` }}
        data-testid="character-thumb"
        data-layer-count={String(layers.length)}
        data-pose-id={poseId}
      >
        {layers.map((item) => (
          <img
            key={item.slot}
            src={characterAssetUrl(assetId, item.file)}
            alt=""
            draggable={false}
            className="absolute object-fill"
            style={{
              left: `${(item.geometry.box.x / width) * 100}%`,
              top: `${(item.geometry.box.y / height) * 100}%`,
              width: `${(item.geometry.box.width / width) * 100}%`,
              height: `${(item.geometry.box.height / height) * 100}%`,
              transform: `scale(${item.geometry.scale})`,
              transformOrigin: 'center center',
            }}
          />
        ))}
      </div>
    );
  }

  const definition = descriptor.layered[posture];
  const { width, height } = definition.size;
  const layers = definition.layers
    .filter((layer) => layer.visible && layer.file !== '')
    .filter((layer) => {
      if (layer.role === 'eyes') return layer.variant === eyeState;
      if (layer.role === 'mouth') return layer.variant === mouthState;
      return true;
    })
    .sort((a, b) => a.zIndex - b.zIndex);

  return (
    <div
      className={`relative overflow-hidden bg-page ${className}`}
      style={{ aspectRatio: `${width} / ${height}` }}
      data-testid="character-thumb"
      data-layer-count={String(layers.length)}
    >
      {layers.map((layer) => (
        <img
          key={`${layer.role}-${layer.variant ?? ''}`}
          src={characterAssetUrl(assetId, layer.file)}
          alt=""
          draggable={false}
          className="absolute object-fill"
          style={{
            left: `${(layer.box.x / width) * 100}%`,
            top: `${(layer.box.y / height) * 100}%`,
            width: `${(layer.box.width / width) * 100}%`,
            height: `${(layer.box.height / height) * 100}%`,
            transform: `scale(${layer.scale})`,
            transformOrigin: 'center center',
          }}
        />
      ))}
    </div>
  );
}
