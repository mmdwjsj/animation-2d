import type {
  CharacterEditorDescriptor,
  EyeState,
  MouthState,
  Posture,
} from '@animation/shared';
import { characterAssetUrl } from '../../lib/api';

interface CharacterThumbProps {
  assetId: string;
  descriptor: CharacterEditorDescriptor;
  posture?: Posture;
  eyeState?: EyeState;
  mouthState?: MouthState;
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
  eyeState = 'open',
  mouthState = 'closed',
  className = 'w-full',
}: CharacterThumbProps) {
  if (descriptor.mode === 'full_image') {
    const file = descriptor.fullImage[posture]?.file;
    return (
      <div className={`flex items-center justify-center overflow-hidden bg-page ${className}`}>
        {file ? (
          <img
            src={characterAssetUrl(assetId, file)}
            alt={`${descriptor.name} ${posture}`}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        ) : (
          <p className="px-2 text-center text-[11px] leading-5 text-muted">
            {posture === 'standing' ? '站立' : '坐着'}图片未配置
          </p>
        )}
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
