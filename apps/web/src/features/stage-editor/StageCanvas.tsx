import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  applyMatrix,
  invertMatrix,
  panViewport,
  screenToLogical,
  zoomAt,
  type EvaluatedFrameState,
  type EvaluatedLayer,
  type Point,
  type Size,
  type Viewport,
} from '@animation/animation-core';
import { STAGE_VIEWPORT } from '@animation/shared';
import { getErrorMessage } from '../../lib/api';
import { StageRenderer, type StageLayerResolver } from './stageRenderer';

export interface StageOwnerRef {
  kind: 'object' | 'character';
  id: string;
}

export interface StageCanvasProps {
  frameState: EvaluatedFrameState | null;
  logicalWidth: number;
  logicalHeight: number;
  viewport: Viewport;
  selectedOwners: readonly string[];
  showSafeArea: boolean;
  resolver: StageLayerResolver;
  onResize: (size: Size) => void;
  onViewportChange: (viewport: Viewport) => void;
  onSelectOwner: (owner: StageOwnerRef | null) => void;
  /** phase='move' 时 dx/dy 为自上次事件以来的逻辑坐标增量；phase='end' 表示一次拖拽手势结束。 */
  onDragOwner: (owner: StageOwnerRef, dxLogical: number, dyLogical: number, phase: 'move' | 'end') => void;
}

type DragState =
  | { mode: 'pan'; pointerId: number; lastX: number; lastY: number }
  | { mode: 'owner'; pointerId: number; owner: StageOwnerRef; lastX: number; lastY: number };

/** 从最上层（zIndex 最大）开始做图层本地矩形命中测试。 */
function hitOwner(layers: readonly EvaluatedLayer[], logical: Point): StageOwnerRef | null {
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index];
    if (!layer) continue;
    const local = applyMatrix(invertMatrix(layer.matrix), logical);
    if (local.x >= 0 && local.y >= 0 && local.x <= layer.width && local.y <= layer.height) {
      return { kind: layer.kind, id: layer.ownerId };
    }
  }
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * 舞台画布：Pixi 负责绘制，DOM 层负责命中测试、选中、拖拽移动与平移缩放。
 * 视口状态由父组件持有（工作台），这里只上报变更。
 */
export default function StageCanvas({
  frameState,
  logicalWidth,
  logicalHeight,
  viewport,
  selectedOwners,
  showSafeArea,
  resolver,
  onResize,
  onViewportChange,
  onSelectOwner,
  onDragOwner,
}: StageCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<StageRenderer | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<'default' | 'grab' | 'grabbing' | 'move'>('default');

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const frameStateRef = useRef(frameState);
  frameStateRef.current = frameState;
  const handlersRef = useRef({ onViewportChange, onSelectOwner, onDragOwner, onResize });
  handlersRef.current = { onViewportChange, onSelectOwner, onDragOwner, onResize };
  const dragRef = useRef<DragState | null>(null);
  const spaceRef = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new StageRenderer();
    rendererRef.current = renderer;
    let cancelled = false;
    setInitError(null);
    const rect = host.getBoundingClientRect();
    const initialWidth = Math.max(1, Math.floor(rect.width));
    const initialHeight = Math.max(1, Math.floor(rect.height));
    handlersRef.current.onResize({ width: initialWidth, height: initialHeight });
    void renderer
      .init(host, initialWidth, initialHeight)
      .catch((cause: unknown) => {
        if (!cancelled) setInitError(getErrorMessage(cause));
      });

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.max(1, Math.floor(entry.contentRect.width));
      const height = Math.max(1, Math.floor(entry.contentRect.height));
      rendererRef.current?.resize(width, height);
      handlersRef.current.onResize({ width, height });
    });
    observer.observe(host);

    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rectNow = host.getBoundingClientRect();
      const anchor = { x: event.clientX - rectNow.left, y: event.clientY - rectNow.top };
      const factor = event.deltaY < 0 ? STAGE_VIEWPORT.zoomStep : 1 / STAGE_VIEWPORT.zoomStep;
      const next = zoomAt(
        viewportRef.current,
        factor,
        anchor,
        STAGE_VIEWPORT.minScale,
        STAGE_VIEWPORT.maxScale,
      );
      handlersRef.current.onViewportChange(next);
    };
    host.addEventListener('wheel', wheel, { passive: false });

    return () => {
      cancelled = true;
      observer.disconnect();
      host.removeEventListener('wheel', wheel);
      if (rendererRef.current === renderer) rendererRef.current = null;
      renderer.destroy();
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setState(frameState, resolver);
  }, [frameState, resolver]);

  useEffect(() => {
    rendererRef.current?.setViewport(viewport);
  }, [viewport]);

  useEffect(() => {
    rendererRef.current?.setLogicalSize(logicalWidth, logicalHeight);
  }, [logicalWidth, logicalHeight]);

  useEffect(() => {
    rendererRef.current?.setSelectedOwners(new Set(selectedOwners));
  }, [selectedOwners]);

  useEffect(() => {
    rendererRef.current?.setShowSafeArea(showSafeArea);
  }, [showSafeArea]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || isEditableTarget(event.target)) return;
      event.preventDefault();
      spaceRef.current = true;
      setCursor((prev) => (prev === 'grabbing' || prev === 'move' ? prev : 'grab'));
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      spaceRef.current = false;
      setCursor((prev) => (prev === 'grab' ? 'default' : prev));
    };
    const blur = () => {
      spaceRef.current = false;
      setCursor('default');
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const host = hostRef.current;
    if (!host) return;
    if (event.button !== 0 && event.button !== 1) return;
    const rect = host.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const vp = viewportRef.current;
    const wantPan = event.button === 1 || spaceRef.current;
    host.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (!wantPan) {
      const layers = frameStateRef.current?.layers ?? [];
      const hit = hitOwner(layers, screenToLogical(point, vp));
      if (hit) {
        handlersRef.current.onSelectOwner(hit);
        dragRef.current = {
          mode: 'owner',
          pointerId: event.pointerId,
          owner: hit,
          lastX: event.clientX,
          lastY: event.clientY,
        };
        setCursor('move');
        return;
      }
      handlersRef.current.onSelectOwner(null);
    }
    dragRef.current = { mode: 'pan', pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
    setCursor('grabbing');
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    if (dx === 0 && dy === 0) return;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (drag.mode === 'pan') {
      handlersRef.current.onViewportChange(panViewport(viewportRef.current, dx, dy));
      return;
    }
    const scale = Math.max(0.0001, viewportRef.current.scale);
    handlersRef.current.onDragOwner(drag.owner, dx / scale, dy / scale, 'move');
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const host = hostRef.current;
    if (host?.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId);
    if (drag.mode === 'owner') handlersRef.current.onDragOwner(drag.owner, 0, 0, 'end');
    setCursor('default');
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div
        ref={hostRef}
        tabIndex={-1}
        className="absolute inset-0 select-none outline-none"
        style={{ cursor, touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onContextMenu={(event) => event.preventDefault()}
      />
      {initError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <span className="rounded border border-danger/50 bg-danger/10 px-3 py-2 text-xs text-danger">
            舞台渲染初始化失败：{initError}
          </span>
        </div>
      )}
    </div>
  );
}
