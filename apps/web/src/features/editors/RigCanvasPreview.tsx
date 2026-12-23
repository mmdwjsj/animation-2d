import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import {
  IDENTITY_MATRIX,
  applyMatrix,
  applyVector,
  computeRestBoneWorldMatrices,
  invertMatrix,
  multiply,
  resolveRigLayers,
  type AffineMatrix,
  type Point2D,
} from '@animation/animation-core';
import type { RigBone, RigPose, RigProfile } from '@animation/shared';

interface RigCanvasPreviewProps {
  profile: RigProfile;
  fileUrl: (file: string) => string;
  pose?: RigPose | null;
  motionValues?: Readonly<Record<string, number>> | null;
  selectedBoneId?: string | null;
  selectedLayerId?: string | null;
  onSelectBone?: (boneId: string) => void;
  onSelectLayer?: (layerId: string) => void;
  /** 拖动骨骼：dx/dy 为父骨骼局部空间增量（无父骨骼时为 rig 空间）。 */
  onDragBone?: (boneId: string, dx: number, dy: number) => void;
  /** 拖动图层：dx/dy 为图层中心坐标（rig 空间或骨骼局部空间）增量。 */
  onDragLayer?: (layerId: string, dx: number, dy: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
  className?: string;
}

type DragSession =
  | { kind: 'bone'; boneId: string; last: Point2D; linearInv: AffineMatrix }
  | { kind: 'layer'; layerId: string; last: Point2D; linearInv: AffineMatrix };

function matrixAttr(m: AffineMatrix): string {
  return `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.tx} ${m.ty})`;
}

function toSvgPoint(svg: SVGSVGElement, clientX: number, clientY: number): Point2D | null {
  if (typeof svg.getScreenCTM !== 'function' || typeof svg.createSVGPoint !== 'function') return null;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const mapped = point.matrixTransform(ctm.inverse());
  return { x: mapped.x, y: mapped.y };
}

/**
 * 骨骼模式画布预览（PRD 5.3 / 5.4）：使用 animation-core 的 resolveRigLayers 渲染图层合成、
 * 骨骼 / 关节点 / 旋转中心与父子关系；支持点击选择、拖动骨骼/图层调整位置。
 * 仅做显示与指针交互，所有求值复用运行时同一套核心计算。
 */
export default function RigCanvasPreview({
  profile,
  fileUrl,
  pose = null,
  motionValues = null,
  selectedBoneId = null,
  selectedLayerId = null,
  onSelectBone,
  onSelectLayer,
  onDragBone,
  onDragLayer,
  onDragStateChange,
  className = '',
}: RigCanvasPreviewProps) {
  const base = profile.base;
  const safeWidth = base.width > 0 ? base.width : 1;
  const safeHeight = base.height > 0 ? base.height : 1;
  const unit = Math.max(1, Math.max(safeWidth, safeHeight) / 600);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const teardownRef = useRef<(() => void) | null>(null);
  const handlersRef = useRef({ onDragBone, onDragLayer, onDragStateChange });
  handlersRef.current = { onDragBone, onDragLayer, onDragStateChange };

  useEffect(
    () => () => {
      teardownRef.current?.();
      teardownRef.current = null;
      dragRef.current = null;
    },
    [],
  );

  const resolved = useMemo(
    () =>
      resolveRigLayers({
        bones: profile.bones,
        layers: profile.layers,
        pose: pose ?? null,
        motionValues: motionValues ?? null,
        mouthState: 'closed',
      }),
    [profile.bones, profile.layers, pose, motionValues],
  );

  const visibleLayers = useMemo(
    () =>
      resolved.layers
        .filter((layer) => layer.visible)
        .sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order)),
    [resolved.layers],
  );

  const restWorld = useMemo(() => computeRestBoneWorldMatrices(profile.bones), [profile.bones]);

  const gridLines = useMemo(() => {
    const span = Math.max(safeWidth, safeHeight);
    const step = Math.max(50, Math.round(span / 12 / 50) * 50);
    const lines: Array<{ key: string; x1: number; y1: number; x2: number; y2: number }> = [];
    for (let x = step; x < safeWidth; x += step) {
      lines.push({ key: `v${x}`, x1: x, y1: 0, x2: x, y2: safeHeight });
    }
    for (let y = step; y < safeHeight; y += step) {
      lines.push({ key: `h${y}`, x1: 0, y1: y, x2: safeWidth, y2: y });
    }
    return lines;
  }, [safeWidth, safeHeight]);

  const boneNodes = useMemo(() => {
    const tick = 34 * unit;
    return profile.bones.map((bone: RigBone) => {
      const world = resolved.boneWorld.get(bone.boneId) ?? IDENTITY_MATRIX;
      const origin = applyMatrix(world, { x: 0, y: 0 });
      const tip = applyMatrix(world, { x: tick, y: 0 });
      const parentWorld = bone.parentId ? resolved.boneWorld.get(bone.parentId) : undefined;
      const parentOrigin = parentWorld ? applyMatrix(parentWorld, { x: 0, y: 0 }) : null;
      return { bone, origin, tip, parentOrigin };
    });
  }, [profile.bones, resolved.boneWorld, unit]);

  const beginDrag = (session: DragSession, event: ReactPointerEvent<Element>): void => {
    event.preventDefault();
    teardownRef.current?.();
    dragRef.current = session;
    handlersRef.current.onDragStateChange?.(true);

    const removeListeners = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      teardownRef.current = null;
    };
    const move = (ev: PointerEvent): void => {
      const current = dragRef.current;
      const svg = svgRef.current;
      if (!current || !svg) return;
      const next = toSvgPoint(svg, ev.clientX, ev.clientY);
      if (!next) return;
      const dxRig = next.x - current.last.x;
      const dyRig = next.y - current.last.y;
      if (dxRig === 0 && dyRig === 0) return;
      current.last = next;
      const local = applyVector(current.linearInv, dxRig, dyRig);
      if (current.kind === 'bone') {
        handlersRef.current.onDragBone?.(current.boneId, local.x, local.y);
      } else {
        handlersRef.current.onDragLayer?.(current.layerId, local.x, local.y);
      }
    };
    const end = (): void => {
      removeListeners();
      if (dragRef.current === session) {
        dragRef.current = null;
        handlersRef.current.onDragStateChange?.(false);
      }
    };
    teardownRef.current = () => {
      removeListeners();
      dragRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const handleBonePointerDown = (event: ReactPointerEvent<SVGGElement>, boneId: string): void => {
    event.stopPropagation();
    onSelectBone?.(boneId);
    if (!onDragBone || event.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    const start = toSvgPoint(svg, event.clientX, event.clientY);
    if (!start) return;
    const bone = profile.bones.find((item) => item.boneId === boneId);
    const parentWorld = bone?.parentId ? resolved.boneWorld.get(bone.parentId) ?? IDENTITY_MATRIX : IDENTITY_MATRIX;
    beginDrag({ kind: 'bone', boneId, last: start, linearInv: invertMatrix(parentWorld) }, event);
  };

  const handleLayerPointerDown = (event: ReactPointerEvent<SVGImageElement>, layerId: string): void => {
    event.stopPropagation();
    onSelectLayer?.(layerId);
    if (!onDragLayer || event.button !== 0) return;
    const layer = profile.layers.find((item) => item.layerId === layerId);
    const svg = svgRef.current;
    if (!layer || !svg) return;
    const start = toSvgPoint(svg, event.clientX, event.clientY);
    if (!start) return;
    let linearInv = IDENTITY_MATRIX;
    if (layer.boneId) {
      const currentWorld = resolved.boneWorld.get(layer.boneId) ?? IDENTITY_MATRIX;
      const rest = restWorld.get(layer.boneId) ?? IDENTITY_MATRIX;
      const delta = multiply(currentWorld, invertMatrix(rest));
      linearInv = invertMatrix(delta);
    }
    beginDrag({ kind: 'layer', layerId, last: start, linearInv }, event);
  };

  const jointRadius = 6 * unit;
  const selectedRadius = 9 * unit;
  const crossLength = 13 * unit;
  const labelSize = 15 * unit;
  const strokeUnit = Math.max(1, 1.4 * unit);
  const isEmpty = profile.bones.length === 0 && profile.layers.length === 0;
  const selectedLayerResolved = selectedLayerId
    ? resolved.layers.find((layer) => layer.layerId === selectedLayerId && layer.visible) ?? null
    : null;

  return (
    <div className={className}>
      <div className="relative h-[360px] overflow-hidden rounded border border-line bg-page">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${safeWidth} ${safeHeight}`}
          preserveAspectRatio="xMidYMid meet"
          className="h-full w-full touch-none select-none"
          role="img"
          aria-label="骨骼模式画布预览"
        >
          <rect x={0} y={0} width={safeWidth} height={safeHeight} fill="var(--color-page)" />
          {gridLines.map((line) => (
            <line
              key={line.key}
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke="var(--color-line)"
              strokeWidth={unit}
              opacity={0.45}
              pointerEvents="none"
            />
          ))}
          <rect
            x={0}
            y={0}
            width={safeWidth}
            height={safeHeight}
            fill="none"
            stroke="var(--color-line)"
            strokeWidth={strokeUnit}
            pointerEvents="none"
          />

          {/* 图层合成（按 zIndex → order 排序） */}
          <g>
            {visibleLayers.map((layer) => (
              <image
                key={layer.layerId}
                href={fileUrl(layer.file)}
                x={0}
                y={0}
                width={layer.width}
                height={layer.height}
                transform={matrixAttr(layer.rigMatrix)}
                opacity={layer.opacity}
                preserveAspectRatio="none"
                onPointerDown={(event) => handleLayerPointerDown(event, layer.layerId)}
                style={{ cursor: onDragLayer ? 'grab' : 'pointer' }}
              />
            ))}
            {selectedLayerResolved && (
              <rect
                x={0}
                y={0}
                width={selectedLayerResolved.width}
                height={selectedLayerResolved.height}
                transform={matrixAttr(selectedLayerResolved.rigMatrix)}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth={strokeUnit}
                strokeDasharray={`${6 * unit} ${4 * unit}`}
                pointerEvents="none"
              />
            )}
          </g>

          {/* 人物锚点 */}
          <g pointerEvents="none" stroke="var(--color-warning)" strokeWidth={strokeUnit}>
            <line
              x1={base.anchorX - crossLength}
              y1={base.anchorY}
              x2={base.anchorX + crossLength}
              y2={base.anchorY}
            />
            <line
              x1={base.anchorX}
              y1={base.anchorY - crossLength}
              x2={base.anchorX}
              y2={base.anchorY + crossLength}
            />
            <circle cx={base.anchorX} cy={base.anchorY} r={4 * unit} fill="none" />
            <text
              x={base.anchorX + crossLength + 4 * unit}
              y={base.anchorY - 6 * unit}
              fontSize={labelSize * 0.8}
              fill="var(--color-warning)"
              stroke="none"
            >
              锚点
            </text>
          </g>

          {/* 骨骼父子连线 */}
          <g pointerEvents="none">
            {boneNodes.map(({ bone, origin, parentOrigin }) =>
              parentOrigin ? (
                <line
                  key={`link-${bone.boneId}`}
                  x1={parentOrigin.x}
                  y1={parentOrigin.y}
                  x2={origin.x}
                  y2={origin.y}
                  stroke="var(--color-muted)"
                  strokeWidth={strokeUnit}
                  strokeDasharray={`${5 * unit} ${4 * unit}`}
                  opacity={0.7}
                />
              ) : null,
            )}
          </g>

          {/* 骨骼 / 关节点 / 旋转中心 */}
          <g>
            {boneNodes.map(({ bone, origin, tip }) => {
              const selected = bone.boneId === (selectedBoneId ?? null);
              const color = selected ? 'var(--color-accent)' : 'var(--color-ink)';
              const showLabel = selected || profile.bones.length <= 8;
              return (
                <g key={bone.boneId}>
                  <g
                    onPointerDown={(event) => handleBonePointerDown(event, bone.boneId)}
                    style={{ cursor: onDragBone ? 'grab' : 'pointer' }}
                  >
                    {/* 加宽的透明命中区域 */}
                    <line
                      x1={origin.x}
                      y1={origin.y}
                      x2={origin.x + (tip.x - origin.x) * 0.6}
                      y2={origin.y + (tip.y - origin.y) * 0.6}
                      stroke="transparent"
                      strokeWidth={16 * unit}
                      strokeLinecap="round"
                      pointerEvents="stroke"
                    />
                    <circle cx={origin.x} cy={origin.y} r={Math.max(jointRadius * 2, 12 * unit)} fill="transparent" />
                    <line
                      x1={origin.x}
                      y1={origin.y}
                      x2={origin.x + (tip.x - origin.x) * 0.6}
                      y2={origin.y + (tip.y - origin.y) * 0.6}
                      stroke={color}
                      strokeWidth={strokeUnit * (selected ? 2 : 1.2)}
                      strokeLinecap="round"
                      opacity={selected ? 1 : 0.7}
                      pointerEvents="none"
                    />
                    <circle
                      cx={origin.x}
                      cy={origin.y}
                      r={selected ? selectedRadius : jointRadius}
                      fill={selected ? 'var(--color-accent)' : 'var(--color-page)'}
                      stroke={color}
                      strokeWidth={strokeUnit}
                      pointerEvents="none"
                    />
                    {selected && (
                      <g pointerEvents="none" stroke="var(--color-warning)" strokeWidth={strokeUnit * 1.4}>
                        <line
                          x1={origin.x - crossLength}
                          y1={origin.y}
                          x2={origin.x + crossLength}
                          y2={origin.y}
                        />
                        <line
                          x1={origin.x}
                          y1={origin.y - crossLength}
                          x2={origin.x}
                          y2={origin.y + crossLength}
                        />
                      </g>
                    )}
                    {showLabel && (
                      <text
                        x={origin.x + 10 * unit}
                        y={origin.y - 10 * unit}
                        fontSize={labelSize}
                        fill={color}
                        stroke="var(--color-page)"
                        strokeWidth={4 * unit}
                        paintOrder="stroke"
                        pointerEvents="none"
                      >
                        {bone.name || bone.boneId}
                      </text>
                    )}
                  </g>
                </g>
              );
            })}
          </g>
        </svg>
        {isEmpty && (
          <span className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-[11px] text-muted">
            还没有骨骼与图层：可先添加图层，或在「骨骼」中点击「+ 常用模板」。
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
        <span>○ 关节点</span>
        <span>✛ 选中骨骼旋转中心</span>
        <span>┼ 人物锚点</span>
        <span>虚线 = 父子骨骼</span>
        {resolved.issues.length > 0 ? (
          <span className="text-danger">画布校验发现 {resolved.issues.length} 项问题</span>
        ) : (
          <span className="text-success">画布实时校验通过</span>
        )}
      </div>
    </div>
  );
}
