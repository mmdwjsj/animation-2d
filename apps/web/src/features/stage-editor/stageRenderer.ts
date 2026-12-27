import { Application, Assets, Container, Graphics, Sprite, type Texture } from 'pixi.js';
import {
  applyMatrix,
  safeAreaRect,
  type EvaluatedFrameState,
  type EvaluatedLayer,
  type Viewport,
} from '@animation/animation-core';
import { STAGE_VIEWPORT } from '@animation/shared';

/** 把求值结果中的 (assetId, file) 解析成可加载的图片 URL。 */
export type StageLayerResolver = (assetId: string, file: string) => string;

interface TextureEntry {
  status: 'loading' | 'ready' | 'error';
  texture: Texture | null;
}

interface LayerNode {
  container: Container;
  sprite: Sprite;
  placeholder: Graphics;
}

const CANVAS_BG = 0x181b21;
const CANVAS_BORDER = 0x3c4452;
const PLACEHOLDER_FILL = 0x5b8def;
const SAFE_AREA_COLOR = 0x35b779;
const SELECTION_COLOR = 0x5b8def;

/**
 * PixiJS 舞台渲染器：只负责按 EvaluatedFrameState 绘制图层与覆盖层，
 * 不参与命中测试与交互（交互由 StageCanvas 在 DOM 层用逻辑坐标完成）。
 * 生命周期由 StageCanvas 管理：init → 各类 set* → destroy。
 */
export class StageRenderer {
  private app: Application | null = null;
  private host: HTMLElement | null = null;
  private ready = false;
  private destroyed = false;

  private readonly world = new Container();
  private readonly bgLayer = new Container();
  private readonly bgFrame = new Graphics();
  private readonly bgSprite = new Sprite();
  private readonly bgPlaceholder = new Graphics();
  private readonly layerRoot = new Container();
  private readonly overlay = new Graphics();
  private readonly nodes = new Map<string, LayerNode>();
  private readonly textures = new Map<string, TextureEntry>();

  private state: EvaluatedFrameState | null = null;
  private resolver: StageLayerResolver = () => '';
  private viewport: Viewport = { scale: 1, offsetX: 0, offsetY: 0 };
  private selectedOwners: ReadonlySet<string> = new Set();
  private showSafeArea = false;
  private logicalWidth = 1080;
  private logicalHeight = 1920;

  async init(host: HTMLElement, width: number, height: number): Promise<void> {
    this.host = host;
    const app = new Application();
    await app.init({
      width: Math.max(1, Math.floor(width)),
      height: Math.max(1, Math.floor(height)),
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      preference: 'webgl',
    });
    if (this.destroyed) {
      try {
        app.destroy({ removeView: true }, { children: true });
      } catch {
        // 初始化完成前已被卸载，忽略销毁异常
      }
      return;
    }
    this.app = app;
    const canvas = app.canvas;
    canvas.style.display = 'block';
    host.replaceChildren(canvas);

    this.bgSprite.visible = false;
    this.bgPlaceholder.visible = false;
    this.bgLayer.addChild(this.bgFrame, this.bgSprite, this.bgPlaceholder);
    this.layerRoot.sortableChildren = false;
    this.world.addChild(this.bgLayer, this.layerRoot, this.overlay);
    app.stage.addChild(this.world);
    this.ready = true;
    this.redraw();
  }

  destroy(): void {
    this.destroyed = true;
    this.ready = false;
    const app = this.app;
    this.app = null;
    this.nodes.clear();
    this.textures.clear();
    if (app) {
      try {
        app.destroy({ removeView: true }, { children: true });
      } catch {
        // 卸载阶段忽略渲染器销毁异常
      }
    }
    if (this.host) {
      this.host.replaceChildren();
      this.host = null;
    }
  }

  setState(state: EvaluatedFrameState | null, resolver: StageLayerResolver): void {
    this.state = state;
    this.resolver = resolver;
    this.redraw();
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.redraw();
  }

  setLogicalSize(width: number, height: number): void {
    if (width === this.logicalWidth && height === this.logicalHeight) return;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.redraw();
  }

  setSelectedOwners(owners: ReadonlySet<string>): void {
    this.selectedOwners = owners;
    this.redraw();
  }

  setShowSafeArea(show: boolean): void {
    this.showSafeArea = show;
    this.redraw();
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (!this.app) return;
    this.app.renderer.resize(w, h);
  }

  private ensureTexture(url: string): TextureEntry {
    const existing = this.textures.get(url);
    if (existing) return existing;
    const entry: TextureEntry = { status: 'loading', texture: null };
    this.textures.set(url, entry);
    const absolute =
      url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')
        ? url
        : `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`;
    Assets.load<Texture>(absolute)
      .then((texture) => {
        entry.status = 'ready';
        entry.texture = texture;
        if (!this.destroyed) this.redraw();
      })
      .catch(() => {
        entry.status = 'error';
        if (!this.destroyed) this.redraw();
      });
    return entry;
  }

  private createLayerNode(layer: EvaluatedLayer): LayerNode {
    const container = new Container();
    const sprite = new Sprite();
    sprite.visible = false;
    const placeholder = new Graphics();
    placeholder
      .rect(0, 0, layer.width, layer.height)
      .fill({ color: PLACEHOLDER_FILL, alpha: 0.08 })
      .stroke({ color: PLACEHOLDER_FILL, width: 4, alpha: 0.45 });
    container.addChild(sprite, placeholder);
    return { container, sprite, placeholder };
  }

  private redraw(): void {
    if (!this.ready || !this.app) return;
    const w = this.logicalWidth;
    const h = this.logicalHeight;
    const vp = this.viewport;
    const safeScale = Math.max(0.0001, vp.scale);
    const lineScale = 1 / safeScale;

    this.world.position.set(vp.offsetX, vp.offsetY);
    this.world.scale.set(vp.scale);

    // 画布底框（无背景图时作为占位底色）
    this.bgFrame.clear();
    this.bgFrame.rect(0, 0, w, h).fill({ color: CANVAS_BG });
    this.bgFrame.rect(0, 0, w, h).stroke({ color: CANVAS_BORDER, width: 2 * lineScale });

    // 背景图
    const bg = this.state?.background ?? null;
    const bgUrl = bg ? this.resolver(bg.assetId, bg.file) : '';
    this.bgSprite.visible = false;
    if (bgUrl) {
      const entry = this.ensureTexture(bgUrl);
      if (entry.status === 'ready' && entry.texture) {
        this.bgSprite.texture = entry.texture;
        this.bgSprite.width = w;
        this.bgSprite.height = h;
        this.bgSprite.visible = true;
      }
    }
    this.bgPlaceholder.clear();
    if (bgUrl && !this.bgSprite.visible) {
      this.bgPlaceholder.rect(0, 0, w, h).fill({ color: PLACEHOLDER_FILL, alpha: 0.05 });
      this.bgPlaceholder.visible = true;
    } else {
      this.bgPlaceholder.visible = false;
    }

    // 图层节点
    const layers = this.state?.layers ?? [];
    const seen = new Map<string, number>();
    const activeKeys = new Set<string>();
    const ordered: Container[] = [];
    for (const layer of layers) {
      const baseKey = `${layer.ownerId}|${layer.role}|${layer.assetId}|${layer.file}|${layer.zIndex}`;
      const dup = seen.get(baseKey) ?? 0;
      seen.set(baseKey, dup + 1);
      const key = dup === 0 ? baseKey : `${baseKey}#${dup}`;
      activeKeys.add(key);

      let node = this.nodes.get(key);
      if (!node) {
        node = this.createLayerNode(layer);
        this.nodes.set(key, node);
      }
      const m = layer.matrix;
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      // 行列式为负（如 flipX 镜像）时，Pixi 的旋转+缩放分解需保留负缩放符号。
      const mirrored = m.a * m.d - m.b * m.c < 0;
      node.container.position.set(m.tx, m.ty);
      node.container.rotation = mirrored ? Math.atan2(-m.b, -m.a) : Math.atan2(m.b, m.a);
      node.container.scale.set(mirrored ? -scaleX : scaleX, scaleY);
      node.container.alpha = Math.min(1, Math.max(0, layer.opacity));

      const url = this.resolver(layer.assetId, layer.file);
      const entry = url ? this.ensureTexture(url) : null;
      if (entry && entry.status === 'ready' && entry.texture) {
        node.sprite.texture = entry.texture;
        node.sprite.width = layer.width;
        node.sprite.height = layer.height;
        node.sprite.visible = true;
        node.placeholder.visible = false;
      } else {
        node.sprite.visible = false;
        node.placeholder.visible = true;
      }
      ordered.push(node.container);
    }

    for (const container of ordered) {
      if (container.parent !== this.layerRoot) this.layerRoot.addChild(container);
    }
    ordered.forEach((container, index) => {
      this.layerRoot.setChildIndex(container, index);
    });
    for (const [key, node] of this.nodes) {
      if (activeKeys.has(key)) continue;
      this.nodes.delete(key);
      node.container.destroy({ children: true });
    }

    // 覆盖层：安全区 + 选中描边（线宽按缩放反算，屏幕上保持恒定粗细）
    const overlay = this.overlay;
    overlay.clear();
    if (this.showSafeArea) {
      const rect = safeAreaRect({ width: w, height: h }, STAGE_VIEWPORT.safeAreaRatio);
      overlay.rect(rect.x, rect.y, rect.width, rect.height).stroke({
        color: SAFE_AREA_COLOR,
        width: 2 * lineScale,
        alpha: 0.9,
      });
    }
    if (this.selectedOwners.size > 0) {
      for (const layer of layers) {
        if (!this.selectedOwners.has(layer.ownerId)) continue;
        const p0 = applyMatrix(layer.matrix, { x: 0, y: 0 });
        const p1 = applyMatrix(layer.matrix, { x: layer.width, y: 0 });
        const p2 = applyMatrix(layer.matrix, { x: layer.width, y: layer.height });
        const p3 = applyMatrix(layer.matrix, { x: 0, y: layer.height });
        overlay
          .poly([p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y], true)
          .stroke({ color: SELECTION_COLOR, width: 2.5 * lineScale, alpha: 0.95 });
      }
    }
  }
}
