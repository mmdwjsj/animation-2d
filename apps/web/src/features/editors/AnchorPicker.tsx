interface AnchorPickerProps {
  src: string | null | undefined;
  /** 画布逻辑宽高（锚点坐标单位与画布像素一致）。 */
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  /** 点击图片后返回落点坐标（已按画布像素取整）。 */
  onPick: (x: number, y: number) => void;
}

/** 图片锚点可视化校准：展示当前锚点十字，点击图片任意位置即可重新落点。 */
export default function AnchorPicker({ src, width, height, anchorX, anchorY, onPick }: AnchorPickerProps) {
  if (!src) {
    return (
      <div className="flex h-[200px] w-[180px] items-center justify-center rounded border border-line bg-page text-[11px] text-muted">
        暂无图片，无法校准锚点
      </div>
    );
  }
  const safeWidth = width > 0 ? width : 1;
  const safeHeight = height > 0 ? height : 1;
  return (
    <div className="inline-block max-w-full overflow-hidden rounded border border-line bg-page">
      <div className="relative inline-block align-top">
        <img
          src={src}
          alt="锚点校准图"
          draggable={false}
          className="block max-h-[260px] w-auto max-w-[320px] cursor-crosshair select-none object-contain"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const ratioX = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
            const ratioY = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
            onPick(Math.round(ratioX * safeWidth), Math.round(ratioY * safeHeight));
          }}
        />
        <span
          className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-accent/20 shadow"
          style={{
            left: `${Math.min(120, Math.max(-20, (anchorX / safeWidth) * 100))}%`,
            top: `${Math.min(120, Math.max(-20, (anchorY / safeHeight) * 100))}%`,
          }}
        />
      </div>
    </div>
  );
}
