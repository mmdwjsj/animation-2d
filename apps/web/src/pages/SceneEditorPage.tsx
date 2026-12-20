import {
  ASSET_HEALTH_LABELS,
  SCENE_FIT_HINTS,
  SCENE_FIT_LABELS,
  SCENE_FIT_MODES,
  type AssetRecord,
  type SceneEditorDescriptor,
  type SceneEditorState,
  type SceneFitMode,
} from '@animation/shared';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import ActionMenu from '../components/ActionMenu';
import Button from '../components/Button';
import EditorHeader from '../components/EditorHeader';
import MediaSlot from '../components/MediaSlot';
import Modal from '../components/Modal';
import { getErrorMessage, libraryApi, propAssetUrl, sceneAssetUrl } from '../lib/api';
import { libraryPath } from '../lib/libraryPath';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
type Selection = { type: 'canvas' | 'background' | 'prop' | 'anchor'; id?: string };
type SceneFocus = { kind: 'canvas' } | { kind: 'background' } | { kind: 'prop'; id: string };

const SAVE_LABELS: Record<SaveState, string> = {
  saved: '已保存',
  dirty: '未保存',
  saving: '保存中…',
  error: '保存失败',
};

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') return reject(new Error('读取文件失败。'));
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = () => reject(new Error('读取文件失败。'));
    reader.readAsDataURL(file);
  });
}

/** 服务端文件名白名单只允许字母数字下划线连字符，上传前做等价规范化。 */
function normalizeFilename(name: string): string {
  const dot = name.lastIndexOf('.');
  const extension = (dot >= 0 ? name.slice(dot + 1) : '').toLowerCase();
  const base = (dot >= 0 ? name.slice(0, dot) : name)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'image';
  const allowed = ['png', 'jpg', 'jpeg', 'webp', 'svg'];
  return `${base}.${allowed.includes(extension) ? extension : 'png'}`;
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <input
        type="number"
        className="field-input"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
    </label>
  );
}

/** V1.2 阶段三：场景编辑器（PRD 7.1 - 7.4）。左资源面板 / 中画布 / 右属性面板。 */
export default function SceneEditorPage() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const backToLibrary = libraryPath(searchParams.get('groupId'));
  const backLabel = searchParams.get('groupId') ? '返回组内素材' : '返回素材库';
  const [state, setState] = useState<SceneEditorState | null>(null);
  const [descriptor, setDescriptor] = useState<SceneEditorDescriptor | null>(null);
  const descriptorRef = useRef<SceneEditorDescriptor | null>(null);
  const dirtyRef = useRef(false);
  const saveTimer = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ target: 'background' | 'prop'; propId?: string }>({ target: 'background' });
  const canvasViewport = useRef<HTMLDivElement>(null);

  const [selection, setSelection] = useState<Selection>({ type: 'canvas' });
  /** 中间区域当前视图：画布，或某张图片的原始大图（点缩略图 / 「查看原图」进入）。 */
  const [focus, setFocus] = useState<SceneFocus>({ kind: 'canvas' });
  const [zoom, setZoom] = useState(0.35);
  const [propAssets, setPropAssets] = useState<AssetRecord[]>([]);
  const [propThumbs, setPropThumbs] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);
  const [stretchConfirm, setStretchConfirm] = useState(false);

  const applyState = useCallback((next: SceneEditorState, keepLocal = false) => {
    setState(next);
    if (!keepLocal) {
      descriptorRef.current = next.descriptor;
      setDescriptor(next.descriptor);
    }
    setSaveState(keepLocal ? 'dirty' : 'saved');
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (assetId === '') return;
    setError(null);
    void Promise.all([libraryApi.sceneState(assetId), libraryApi.listGlobal('prop')])
      .then(async ([next, props]) => {
        if (cancelled) return;
        applyState(next);
        setPropAssets(props);
        const thumbs = await Promise.all(
          props.map(async (asset) => {
            try {
              const state = await libraryApi.propState(asset.id);
              const file = state.descriptor.cover.file || state.descriptor.image.file;
              return file ? ([asset.id, file] as const) : null;
            } catch {
              return null;
            }
          }),
        );
        if (!cancelled) {
          setPropThumbs(Object.fromEntries(thumbs.filter((item): item is readonly [string, string] => item !== null)));
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(getErrorMessage(cause));
      });
    return () => {
      cancelled = true;
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    };
  }, [assetId, applyState]);

  const saveNow = useCallback(
    async (value: SceneEditorDescriptor): Promise<void> => {
      setSaveState('saving');
      try {
        const next = await libraryApi.saveScene(assetId, value);
        if (descriptorRef.current === value) {
          dirtyRef.current = false;
          applyState(next);
        } else {
          applyState(next, true);
        }
      } catch (cause) {
        setSaveState('error');
        setError(getErrorMessage(cause));
      }
    },
    [assetId, applyState],
  );

  /** 本地编辑：2 秒防抖自动保存，拖动结束立即落盘。 */
  const editDescriptor = (mutator: (draft: SceneEditorDescriptor) => void): void => {
    if (!descriptorRef.current) return;
    const next = structuredClone(descriptorRef.current);
    mutator(next);
    descriptorRef.current = next;
    dirtyRef.current = true;
    setDescriptor(next);
    setSaveState('dirty');
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void saveNow(next), 2000);
  };

  const flushNow = async (): Promise<void> => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (dirtyRef.current && descriptorRef.current) await saveNow(descriptorRef.current);
  };

  const runServerAction = async (action: () => Promise<SceneEditorState>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await flushNow();
      applyState(await action());
      dirtyRef.current = false;
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openUpload = (target: 'background' | 'prop', propId?: string): void => {
    uploadTarget.current = { target, ...(propId ? { propId } : {}) };
    fileInput.current?.click();
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    const { target, propId } = uploadTarget.current;
    setBusy(true);
    setError(null);
    try {
      await flushNow();
      const base64 = await readAsBase64(file);
      applyState(await libraryApi.uploadSceneFile(assetId, target, normalizeFilename(file.name), base64, propId));
      dirtyRef.current = false;
      if (target === 'background') setSelection({ type: 'background' });
      else setSelection({ type: 'prop', id: propId });
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleBack = (): void => {
    if (saveState === 'dirty' || saveState === 'error') {
      setExitConfirm(true);
      return;
    }
    navigate(backToLibrary);
  };

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (saveState === 'dirty' || saveState === 'error') event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState]);

  const fitWindow = (): void => {
    const viewport = canvasViewport.current;
    if (!viewport || !descriptor) return;
    const next = Math.min(
      (viewport.clientWidth - 32) / descriptor.canvas.width,
      (viewport.clientHeight - 32) / descriptor.canvas.height,
    );
    setZoom(Math.max(0.05, Math.min(2, next)));
  };

  const setFit = (fit: SceneFitMode): void => {
    if (fit === 'stretch') {
      setStretchConfirm(true);
      return;
    }
    editDescriptor((draft) => {
      draft.background.fit = fit;
      draft.background.stretchConfirmed = false;
    });
    setSelection({ type: 'background' });
  };

  const confirmStretch = (): void => {
    editDescriptor((draft) => {
      draft.background.fit = 'stretch';
      draft.background.stretchConfirmed = true;
    });
    setSelection({ type: 'background' });
    setStretchConfirm(false);
    void flushNow();
  };

  const startDrag = (
    event: ReactPointerEvent,
    apply: (draft: SceneEditorDescriptor, dx: number, dy: number) => void,
  ): void => {
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const move = (pointer: PointerEvent): void => {
      editDescriptor((draft) => apply(draft, (pointer.clientX - startX) / zoom, (pointer.clientY - startY) / zoom));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      void flushNow();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (error && !state) {
    return (
      <div className="px-8 py-8">
        <p className="text-sm text-danger">场景素材加载失败：{error}</p>
        <Button className="mt-4" onClick={() => navigate(backToLibrary)}>{backLabel}</Button>
      </div>
    );
  }
  if (!state || !descriptor) {
    return <p className="px-8 py-8 text-sm text-muted">正在读取场景素材…</p>;
  }

  const { background, canvas, props, anchors } = descriptor;
  const selectedProp = selection.type === 'prop' ? props.find((item) => item.id === selection.id) : undefined;
  const selectedAnchor = selection.type === 'anchor' ? anchors.find((item) => item.id === selection.id) : undefined;
  const focusProp = focus.kind === 'prop' ? props.find((item) => item.id === focus.id) : undefined;
  /** 原图视图展示上传文件本身，不受画布缩放 / 适配方式影响。 */
  const focusImage = focus.kind === 'background'
    ? (background.file
        ? {
            url: sceneAssetUrl(assetId, background.file),
            label: '背景原图',
            file: background.file,
            size: `${background.naturalWidth}×${background.naturalHeight}`,
          }
        : null)
    : focusProp?.file
      ? {
          url: sceneAssetUrl(assetId, focusProp.file),
          label: `道具原图 · ${focusProp.name}`,
          file: focusProp.file,
          size: '',
        }
      : null;
  const backgroundStyle: CSSProperties = {
    left: background.x,
    top: background.y,
    width: background.width,
    height: background.height,
    transform: `scale(${background.scale})`,
    transformOrigin: 'top left',
    objectFit: background.fit === 'stretch' ? 'fill' : background.fit,
  };

  return (
    <div className="flex h-full flex-col">
      <input
        ref={fileInput}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.svg,image/svg+xml"
        className="hidden"
        onChange={(event) => void handleUpload(event)}
      />

      <EditorHeader
        backLabel={backLabel}
        onBack={handleBack}
        title={descriptor.name}
        meta={<>
          <span>场景编辑器 · {descriptor.id}</span>
          <span>版本 v{state.asset.version}</span>
          <span className={state.health === 'complete' ? 'text-success' : state.health === 'unconfigured' ? 'text-muted' : 'text-warning'}>
            {ASSET_HEALTH_LABELS[state.health]}
          </span>
        </>}
        saveLabel={SAVE_LABELS[saveState]}
        saveTone={saveState === 'error' ? 'danger' : 'normal'}
        helpSection="library"
        helpLabel="素材库说明"
        onSave={() => void flushNow()}
        busy={busy || saveState === 'saving'}
      />

      {error && (
        <div className="mx-6 mt-3 rounded border border-danger bg-panel px-4 py-2 text-xs text-danger">{error}</div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左：资源面板 */}
        <aside className="w-[240px] shrink-0 overflow-y-auto border-r border-line bg-panel px-4 py-4">
          <section>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">资源</h2>
              <span className="text-[11px] text-muted">选中后在右侧编辑</span>
            </div>
            <MediaSlot
              title="背景"
              src={background.file ? sceneAssetUrl(assetId, background.file) : null}
              hint={background.file || '尚未上传背景'}
              badge={
                <span className={`shrink-0 text-[10px] ${background.file ? 'text-success' : 'text-warning'}`}>
                  {background.file ? '已配置' : '待上传'}
                </span>
              }
              selected={selection.type === 'background'}
              onClick={() => {
                setSelection({ type: 'background' });
                setFocus({ kind: 'background' });
              }}
              testId="scene-background-slot"
              objectFit="cover"
            />
            <p className="mt-2 text-[11px] leading-4 text-muted">
              点击背景缩略图可在中间查看上传的原图；点击画布中的对象，右侧会切换成对应的编辑内容。
            </p>
          </section>

          <section className="mt-5 border-t border-line pt-4">
            <h2 className="text-sm font-medium text-ink">道具</h2>
            <Button className="mt-2 w-full text-xs" disabled={busy} onClick={() => openUpload('prop')}>
              + 上传图片添加道具
            </Button>
            <p className="mt-3 text-xs text-muted">从素材组添加（点击即加入场景）</p>
            <div className="mt-1 max-h-[190px] space-y-1 overflow-y-auto">
              {propAssets.length === 0 && <p className="text-xs text-muted">暂无可用道具素材</p>}
              {propAssets.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void runServerAction(() => libraryApi.addSceneProp(assetId, asset.id))}
                  className="flex w-full items-center justify-between rounded border border-line px-2 py-1.5 text-left text-xs text-muted hover:border-accent hover:text-ink"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {propThumbs[asset.id] ? (
                      <img
                        src={propAssetUrl(asset.id, propThumbs[asset.id])}
                        alt=""
                        className="h-6 w-6 shrink-0 rounded bg-page object-contain"
                      />
                    ) : (
                      <span className="h-6 w-6 shrink-0 rounded bg-page" />
                    )}
                    <span className="truncate">{asset.name}</span>
                  </span>
                  <span className="ml-2 text-accent">＋</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">场景内道具（点击选中）：{props.length} 个</p>
            <div className="mt-1 space-y-1">
              {props.map((prop) => (
                <button
                  key={prop.id}
                  type="button"
                  onClick={() => setSelection({ type: 'prop', id: prop.id })}
                  className={`w-full truncate rounded border px-2 py-1 text-left text-xs ${
                    selection.type === 'prop' && selection.id === prop.id
                      ? 'border-accent bg-subtle text-ink'
                      : 'border-line text-muted hover:text-ink'
                  }`}
                >
                  {prop.name}
                </button>
              ))}
            </div>
          </section>

          <section className="mt-5 border-t border-line pt-4">
            <h2 className="text-sm font-medium text-ink">人物摆放辅助锚点</h2>
            <Button
              className="mt-2 w-full"
              onClick={() =>
                editDescriptor((draft) => {
                  draft.anchors.push({
                    id: `anchor-${Date.now().toString(36)}`,
                    name: `锚点 ${draft.anchors.length + 1}`,
                    x: Math.round(draft.canvas.width / 2),
                    y: Math.round(draft.canvas.height * 0.75),
                  });
                })
              }
            >
              添加锚点
            </Button>
            <div className="mt-2 space-y-1">
              {anchors.map((anchor) => (
                <button
                  key={anchor.id}
                  type="button"
                  onClick={() => setSelection({ type: 'anchor', id: anchor.id })}
                  className={`w-full truncate rounded border px-2 py-1 text-left text-xs ${
                    selection.type === 'anchor' && selection.id === anchor.id
                      ? 'border-accent bg-subtle text-ink'
                      : 'border-line text-muted hover:text-ink'
                  }`}
                >
                  {anchor.name}
                </button>
              ))}
            </div>
          </section>
        </aside>

        {/* 中：画布 */}
        <main className="flex min-w-0 flex-1 flex-col bg-page">
          <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted">
            <span>画布 {canvas.width}×{canvas.height} · 比例 {descriptor.aspectRatio}</span>
            {focus.kind !== 'canvas' && (
              <span className="text-accent" data-testid="scene-focus-label">
                原图查看{focusImage ? ` · ${focusImage.label}` : ''}
              </span>
            )}
            {focus.kind === 'canvas' ? (
              <>
                <span className="ml-auto">缩放 {(zoom * 100).toFixed(0)}%</span>
                <Button onClick={() => setZoom((value) => Math.max(0.05, value - 0.05))}>－</Button>
                <Button onClick={() => setZoom((value) => Math.min(2, value + 0.05))}>＋</Button>
                <Button onClick={fitWindow}>适应窗口</Button>
              </>
            ) : (
              <Button className="ml-auto" variant="primary" onClick={() => setFocus({ kind: 'canvas' })}>返回画布</Button>
            )}
          </div>
          {focus.kind === 'canvas' ? (
          <div ref={canvasViewport} className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
            <div
              className="relative shrink-0 overflow-hidden border border-line bg-black"
              style={{ width: canvas.width * zoom, height: canvas.height * zoom }}
              onPointerDown={() => setSelection({ type: 'canvas' })}
            >
              <div
                className="absolute left-0 top-0"
                style={{ width: canvas.width, height: canvas.height, transform: `scale(${zoom})`, transformOrigin: 'top left' }}
              >
                {background.file && (
                  <img
                    src={sceneAssetUrl(assetId, background.file)}
                    alt="场景背景"
                    draggable={false}
                    className={`absolute select-none ${selection.type === 'background' ? 'outline outline-2 outline-accent' : ''}`}
                    style={backgroundStyle}
                    onPointerDown={(event) => {
                      setSelection({ type: 'background' });
                      const originX = background.x;
                      const originY = background.y;
                      startDrag(event, (draft, dx, dy) => {
                        draft.background.x = Math.round(originX + dx);
                        draft.background.y = Math.round(originY + dy);
                      });
                    }}
                  />
                )}

                {props.filter((prop) => prop.visible).map((prop) => (
                  <div
                    key={prop.id}
                    className={`absolute select-none ${selection.type === 'prop' && selection.id === prop.id ? 'outline outline-2 outline-accent' : ''}`}
                    style={{
                      left: prop.x,
                      top: prop.y,
                      width: prop.width,
                      height: prop.height,
                      zIndex: prop.zIndex + 1,
                      transform: `rotate(${prop.rotation}deg)`,
                    }}
                    onPointerDown={(event) => {
                      setSelection({ type: 'prop', id: prop.id });
                      const originX = prop.x;
                      const originY = prop.y;
                      startDrag(event, (draft, dx, dy) => {
                        const target = draft.props.find((item) => item.id === prop.id);
                        if (target) {
                          target.x = Math.round(originX + dx);
                          target.y = Math.round(originY + dy);
                        }
                      });
                    }}
                  >
                    {prop.file && (
                      <img src={sceneAssetUrl(assetId, prop.file)} alt={prop.name} draggable={false} className="h-full w-full select-none" style={{ objectFit: 'fill' }} />
                    )}
                    {selection.type === 'prop' && selection.id === prop.id && (
                      <div
                        className="absolute -bottom-1 -right-1 h-3 w-3 cursor-nwse-resize rounded-sm bg-accent"
                        onPointerDown={(event) => {
                          const originW = prop.width;
                          const originH = prop.height;
                          startDrag(event, (draft, dx, dy) => {
                            const target = draft.props.find((item) => item.id === prop.id);
                            if (target) {
                              target.width = Math.max(10, Math.round(originW + dx));
                              target.height = Math.max(10, Math.round(originH + dy));
                            }
                          });
                        }}
                      />
                    )}
                  </div>
                ))}

                {anchors.map((anchor) => (
                  <div
                    key={anchor.id}
                    className="absolute flex -translate-x-1/2 -translate-y-1/2 cursor-move items-center gap-1"
                    style={{ left: anchor.x, top: anchor.y, zIndex: 900 }}
                    onPointerDown={(event) => {
                      setSelection({ type: 'anchor', id: anchor.id });
                      const originX = anchor.x;
                      const originY = anchor.y;
                      startDrag(event, (draft, dx, dy) => {
                        const target = draft.anchors.find((item) => item.id === anchor.id);
                        if (target) {
                          target.x = Math.round(originX + dx);
                          target.y = Math.round(originY + dy);
                        }
                      });
                    }}
                  >
                    <span className={`h-3 w-3 rounded-full border-2 border-white ${selection.type === 'anchor' && selection.id === anchor.id ? 'bg-accent' : 'bg-warning'}`} />
                    <span className="whitespace-nowrap rounded bg-black/60 px-1 text-[10px] text-white">{anchor.name}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6">
            {focusImage ? (
              <>
                <p className="text-xs text-muted">
                  {focusImage.label} · {focusImage.file}{focusImage.size ? ` · 原始尺寸 ${focusImage.size}` : ''}
                </p>
                <img
                  src={focusImage.url}
                  alt={focusImage.label}
                  className="max-h-full max-w-full rounded border border-line object-contain"
                  draggable={false}
                />
                <p className="text-[11px] leading-4 text-muted">
                  这里显示上传的原始图片，不受画布缩放 / 适配方式影响。
                </p>
              </>
            ) : (
              <p className="text-sm text-muted">该资源还没有上传图片</p>
            )}
            <Button onClick={() => setFocus({ kind: 'canvas' })}>返回画布</Button>
          </div>
          )}
        </main>

        {/* 右：属性面板 */}
        <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-line bg-panel px-4 py-4">
          <h2 className="text-sm font-medium text-ink">属性</h2>
          <p className="mt-1 text-[11px] leading-4 text-muted">左侧选中什么，这里就编辑什么；删除类操作在「更多操作」里。</p>

          {selection.type === 'canvas' && (
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="field-label">场景名称</span>
                <input
                  className="field-input"
                  value={descriptor.name}
                  onChange={(event) => editDescriptor((draft) => { draft.name = event.target.value; })}
                />
              </label>
              <label className="block">
                <span className="field-label">描述</span>
                <input
                  className="field-input"
                  value={descriptor.description}
                  onChange={(event) => editDescriptor((draft) => { draft.description = event.target.value; })}
                />
              </label>
              <label className="block">
                <span className="field-label">画面比例</span>
                <input
                  className="field-input"
                  value={descriptor.aspectRatio}
                  onChange={(event) => editDescriptor((draft) => { draft.aspectRatio = event.target.value; })}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="画布宽" value={canvas.width} min={1} max={10000} onChange={(value) => editDescriptor((draft) => { draft.canvas.width = value; })} />
                <NumberField label="画布高" value={canvas.height} min={1} max={10000} onChange={(value) => editDescriptor((draft) => { draft.canvas.height = value; })} />
              </div>
              <p className="text-xs leading-5 text-muted">点击画布中的背景或道具可编辑其属性；拖动可移动，选中道具后拖右下角方块可缩放。</p>
            </div>
          )}

          {selection.type === 'background' && (
            <div className="mt-3 space-y-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-medium text-ink">背景</span>
                <ActionMenu
                  testId="scene-background-more"
                  disabled={busy || background.file === ''}
                  items={[{
                    key: 'remove',
                    label: '删除背景',
                    danger: true,
                    hint: '画布将只剩纯色底',
                    onClick: () => {
                      setFocus({ kind: 'canvas' });
                      void runServerAction(() => libraryApi.deleteSceneFile(assetId, 'background'));
                    },
                  }]}
                />
              </div>
              <Button className="w-full" disabled={busy} onClick={() => openUpload('background')}>
                {background.file ? '更换背景' : '上传背景'}
              </Button>
              <Button
                className="w-full"
                disabled={background.file === ''}
                onClick={() => setFocus({ kind: 'background' })}
              >
                在中间查看背景原图
              </Button>
              <p className="text-xs text-muted">背景文件：{background.file || '未配置'}</p>
              <p className="text-xs text-muted">原始尺寸：{background.naturalWidth}×{background.naturalHeight}</p>
              <div>
                <p className="field-label">适配方式（实时预览）</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {SCENE_FIT_MODES.map((fit) => (
                    <button
                      key={fit}
                      type="button"
                      onClick={() => setFit(fit)}
                      className={`h-8 rounded border px-2 text-xs ${
                        background.fit === fit ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
                      }`}
                    >
                      {SCENE_FIT_LABELS[fit]}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] leading-4 text-muted">{SCENE_FIT_HINTS[background.fit]}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="X" value={background.x} onChange={(value) => editDescriptor((draft) => { draft.background.x = value; })} />
                <NumberField label="Y" value={background.y} onChange={(value) => editDescriptor((draft) => { draft.background.y = value; })} />
                <NumberField label="宽" value={background.width} min={1} onChange={(value) => editDescriptor((draft) => { draft.background.width = value; })} />
                <NumberField label="高" value={background.height} min={1} onChange={(value) => editDescriptor((draft) => { draft.background.height = value; })} />
              </div>
              <NumberField label="缩放" value={background.scale} min={0.01} max={10} step={0.05} onChange={(value) => editDescriptor((draft) => { draft.background.scale = value; })} />
              <Button className="w-full" onClick={() => editDescriptor((draft) => {
                draft.background.x = 0;
                draft.background.y = 0;
                draft.background.width = draft.canvas.width;
                draft.background.height = draft.canvas.height;
                draft.background.scale = 1;
              })}>
                重置为背景铺满画布
              </Button>
            </div>
          )}

          {selection.type === 'prop' && selectedProp && (
            <div className="mt-3 space-y-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-medium text-ink">道具</span>
                <ActionMenu
                  testId="scene-prop-more"
                  disabled={busy}
                  items={[{
                    key: 'remove',
                    label: '删除道具',
                    danger: true,
                    hint: '仅从当前场景移除，不影响素材组里的道具',
                    onClick: () => {
                      setSelection({ type: 'canvas' });
                      setFocus({ kind: 'canvas' });
                      void runServerAction(() => libraryApi.deleteSceneFile(assetId, 'prop', selectedProp.id));
                    },
                  }]}
                />
              </div>
              <label className="block">
                <span className="field-label">名称</span>
                <input
                  className="field-input"
                  value={selectedProp.name}
                  onChange={(event) => editDescriptor((draft) => {
                    const target = draft.props.find((item) => item.id === selectedProp.id);
                    if (target) target.name = event.target.value;
                  })}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="X" value={selectedProp.x} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.x = value; })} />
                <NumberField label="Y" value={selectedProp.y} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.y = value; })} />
                <NumberField label="宽" value={selectedProp.width} min={1} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.width = value; })} />
                <NumberField label="高" value={selectedProp.height} min={1} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.height = value; })} />
                <NumberField label="旋转" value={selectedProp.rotation} min={-360} max={360} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.rotation = value; })} />
                <NumberField label="图层" value={selectedProp.zIndex} min={0} max={1000} onChange={(value) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.zIndex = value; })} />
              </div>
              <label className="flex items-center gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  checked={selectedProp.visible}
                  onChange={(event) => editDescriptor((draft) => { const t = draft.props.find((i) => i.id === selectedProp.id); if (t) t.visible = event.target.checked; })}
                />
                显示
              </label>
              <Button className="w-full" disabled={busy} onClick={() => openUpload('prop', selectedProp.id)}>替换图片</Button>
              <Button
                className="w-full"
                disabled={!selectedProp.file}
                onClick={() => setFocus({ kind: 'prop', id: selectedProp.id })}
              >
                在中间查看道具原图
              </Button>
              <p className="text-xs text-muted">来源：{selectedProp.assetId || '直接上传'}</p>
            </div>
          )}

          {selection.type === 'anchor' && selectedAnchor && (
            <div className="mt-3 space-y-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-medium text-ink">摆放锚点</span>
                <ActionMenu
                  testId="scene-anchor-more"
                  items={[{
                    key: 'remove',
                    label: '删除锚点',
                    danger: true,
                    onClick: () => {
                      setSelection({ type: 'canvas' });
                      editDescriptor((draft) => { draft.anchors = draft.anchors.filter((item) => item.id !== selectedAnchor.id); });
                    },
                  }]}
                />
              </div>
              <label className="block">
                <span className="field-label">锚点名称</span>
                <input
                  className="field-input"
                  value={selectedAnchor.name}
                  onChange={(event) => editDescriptor((draft) => { const t = draft.anchors.find((i) => i.id === selectedAnchor.id); if (t) t.name = event.target.value; })}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="X" value={selectedAnchor.x} onChange={(value) => editDescriptor((draft) => { const t = draft.anchors.find((i) => i.id === selectedAnchor.id); if (t) t.x = value; })} />
                <NumberField label="Y" value={selectedAnchor.y} onChange={(value) => editDescriptor((draft) => { const t = draft.anchors.find((i) => i.id === selectedAnchor.id); if (t) t.y = value; })} />
              </div>
              <p className="text-[11px] leading-4 text-muted">锚点只用于辅助人物摆放，不会出现在最终视频里。</p>
            </div>
          )}
        </aside>
      </div>

      <Modal
        open={stretchConfirm}
        title="确认拉伸背景"
        onClose={() => setStretchConfirm(false)}
        footer={
          <>
            <Button onClick={() => setStretchConfirm(false)}>取消</Button>
            <Button variant="danger" onClick={confirmStretch}>确认使用拉伸</Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">
          拉伸填满会强制背景变形以铺满画布，可能造成明显拉伸或压扁。
        </p>
        <p className="mt-2 text-xs leading-5 text-muted">
          界面会在画布中实时显示拉伸效果；确认后该设置会随场景一起保存。
        </p>
      </Modal>

      <Modal
        open={exitConfirm}
        title="还有未保存的修改"
        onClose={() => setExitConfirm(false)}
        footer={
          <>
            <Button onClick={() => setExitConfirm(false)}>继续编辑</Button>
            <Button variant="primary" onClick={() => { void flushNow().then(() => navigate(backToLibrary)); }}>
              保存并返回
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">当前场景还有未保存到磁盘的修改，是否保存后{backLabel}？</p>
      </Modal>
    </div>
  );
}
