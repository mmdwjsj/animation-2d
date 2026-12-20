import {
  ASSET_HEALTH_LABELS,
  PROP_FILE_TARGET_LABELS,
  type PropEditorDescriptor,
  type PropEditorState,
  type PropFileTarget,
} from '@animation/shared';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import ActionMenu from '../components/ActionMenu';
import Button from '../components/Button';
import EditorHeader from '../components/EditorHeader';
import InspectorSection from '../components/InspectorSection';
import MediaSlot from '../components/MediaSlot';
import Modal from '../components/Modal';
import { getErrorMessage, libraryApi, propAssetUrl } from '../lib/api';
import { libraryPath } from '../lib/libraryPath';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

const SAVE_LABELS: Record<SaveState, string> = {
  saved: '已保存',
  dirty: '未保存',
  saving: '保存中…',
  error: '保存失败',
};

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'svg'];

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

/** 服务端只接受 ASCII 文件名且与真实格式一致的扩展名，上传前先做等价规范化。 */
function normalizeFilename(file: File): string {
  const dot = file.name.lastIndexOf('.');
  const rawExtension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const fromType: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
  };
  const extension = IMAGE_EXTENSIONS.includes(rawExtension)
    ? rawExtension
    : fromType[file.type] ?? 'png';
  const base = (dot >= 0 ? file.name.slice(0, dot) : file.name)
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'image';
  return `${base}.${extension}`;
}

/** V1.2 阶段四：道具素材编辑器（PRD 8 / 10.1 / 15.2）。 */
export default function PropEditorPage() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const backToLibrary = libraryPath(searchParams.get('groupId'));
  const backLabel = searchParams.get('groupId') ? '返回组内素材' : '返回素材库';
  const groupQuery = searchParams.get('groupId') ? `?groupId=${encodeURIComponent(searchParams.get('groupId') ?? '')}` : '';
  const [state, setState] = useState<PropEditorState | null>(null);
  const [descriptor, setDescriptor] = useState<PropEditorDescriptor | null>(null);
  const descriptorRef = useRef<PropEditorDescriptor | null>(null);
  const saveTimer = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<PropFileTarget>('image');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  /** 中间大图当前展示哪张：主图或封面，点击左侧缩略槽切换。 */
  const [previewTarget, setPreviewTarget] = useState<PropFileTarget>('image');

  const applyState = useCallback((next: PropEditorState, keepLocal = false) => {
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
    void libraryApi
      .propState(assetId)
      .then((next) => {
        if (!cancelled) applyState(next);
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
    async (value: PropEditorDescriptor): Promise<void> => {
      setSaveState('saving');
      try {
        const next = await libraryApi.saveProp(assetId, value);
        applyState(next, descriptorRef.current !== value);
      } catch (cause) {
        setSaveState('error');
        setError(getErrorMessage(cause));
      }
    },
    [assetId, applyState],
  );

  /** 本地编辑：2 秒防抖自动保存；保存失败保留编辑状态并允许重试。 */
  const editDescriptor = (mutator: (draft: PropEditorDescriptor) => void): void => {
    if (!descriptorRef.current) return;
    const next = structuredClone(descriptorRef.current);
    mutator(next);
    descriptorRef.current = next;
    setDescriptor(next);
    setSaveState('dirty');
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void saveNow(next), 2000);
  };

  const flush = async (): Promise<void> => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (saveState === 'dirty' && descriptorRef.current) await saveNow(descriptorRef.current);
  };

  const runServerAction = async (action: () => Promise<PropEditorState>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await flush();
      applyState(await action());
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openUpload = (target: PropFileTarget): void => {
    uploadTarget.current = target;
    fileInput.current?.click();
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    const target = uploadTarget.current;
    event.target.value = '';
    setBusy(true);
    setError(null);
    setSyncMessage(null);
    try {
      await flush();
      const base64 = await readAsBase64(file);
      applyState(await libraryApi.uploadPropFile(assetId, target, normalizeFilename(file), base64));
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (target: PropFileTarget): void => {
    if (previewTarget === target) setPreviewTarget('image');
    void runServerAction(() => libraryApi.deletePropFile(assetId, target));
  };

  const handleSync = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await flush();
      const result = await libraryApi.syncProp(assetId);
      setSyncMessage(
        result.syncedScenes.length > 0
          ? `已将 v${result.version} 同步到 ${result.syncedScenes.length} 个场景，跳过 ${result.skippedScenes.length} 个。`
          : '没有需要同步的过时场景。',
      );
      applyState(await libraryApi.propState(assetId));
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

  if (error && !state) {
    return (
      <div className="px-8 py-8">
        <p className="text-sm text-danger">道具素材加载失败：{error}</p>
        <Button className="mt-4" onClick={() => navigate(backToLibrary)}>{backLabel}</Button>
      </div>
    );
  }
  if (!state || !descriptor) {
    return <p className="px-8 py-8 text-sm text-muted">正在读取道具素材…</p>;
  }

  const imageUrl = descriptor.image.file ? propAssetUrl(assetId, descriptor.image.file) : null;
  const coverUrl = descriptor.cover.file ? propAssetUrl(assetId, descriptor.cover.file) : null;
  const previewUrl = previewTarget === 'image' ? imageUrl : coverUrl;
  const previewLabel = PROP_FILE_TARGET_LABELS[previewTarget];
  const outdated = state.usages.filter((usage) => usage.outdated);
  const previewStyle: CSSProperties = {
    backgroundImage:
      'linear-gradient(45deg, #e8e8e8 25%, transparent 25%, transparent 75%, #e8e8e8 75%), linear-gradient(45deg, #e8e8e8 25%, transparent 25%, transparent 75%, #e8e8e8 75%)',
    backgroundSize: '20px 20px',
    backgroundPosition: '0 0, 10px 10px',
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
        meta={<><span>ID：{descriptor.id}</span><span>版本 v{state.asset.version}</span></>}
        saveLabel={SAVE_LABELS[saveState]}
        saveTone={saveState === 'error' ? 'danger' : 'normal'}
        helpSection="library"
        helpLabel="素材库说明"
        onSave={() => void flush()}
        busy={busy}
      />

      {error && (
        <div className="border-b border-danger bg-panel px-5 py-2 text-xs text-danger">{error}</div>
      )}
      {syncMessage && (
        <div className="border-b border-line bg-panel px-5 py-2 text-xs text-success">{syncMessage}</div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左：图片文件 */}
        <aside className="w-[250px] shrink-0 overflow-y-auto border-r border-line bg-panel">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-sm font-medium text-ink">图片文件</h2>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              完整图片模式，支持 PNG / JPG / JPEG / WebP / SVG，单张最大 10 MB。
            </p>
          </div>
          <div className="space-y-3 px-3 py-3">
            <MediaSlot
              title={PROP_FILE_TARGET_LABELS.image}
              src={imageUrl}
              hint={`原始尺寸：${descriptor.image.naturalWidth || '—'} × ${descriptor.image.naturalHeight || '—'}`}
              badge={
                <span className={`shrink-0 text-[10px] ${imageUrl ? 'text-success' : 'text-warning'}`}>
                  {imageUrl ? '已配置' : '待上传'}
                </span>
              }
              size="lg"
              actionLabel={descriptor.image.file ? '替换主图' : '上传主图'}
              onAction={() => openUpload('image')}
              selected={previewTarget === 'image'}
              onClick={() => setPreviewTarget('image')}
              disabled={busy}
              testId="prop-image-slot"
              extra={descriptor.image.file ? (
                <ActionMenu
                  label="⋯"
                  disabled={busy}
                  testId="prop-image-more"
                  items={[{
                    key: 'delete',
                    label: '删除主图',
                    danger: true,
                    onClick: () => handleDelete('image'),
                  }]}
                />
              ) : undefined}
            />
            <MediaSlot
              title={PROP_FILE_TARGET_LABELS.cover}
              src={coverUrl}
              hint="可选；未设置封面时列表使用主图缩略。"
              badge={
                <span className={`shrink-0 text-[10px] ${coverUrl ? 'text-success' : 'text-muted'}`}>
                  {coverUrl ? '已配置' : '可选'}
                </span>
              }
              size="md"
              actionLabel={descriptor.cover.file ? '替换封面' : '上传封面'}
              onAction={() => openUpload('cover')}
              selected={previewTarget === 'cover'}
              onClick={() => setPreviewTarget('cover')}
              disabled={busy}
              testId="prop-cover-slot"
              extra={descriptor.cover.file ? (
                <ActionMenu
                  label="⋯"
                  disabled={busy}
                  testId="prop-cover-more"
                  items={[{
                    key: 'delete',
                    label: '删除封面',
                    danger: true,
                    onClick: () => handleDelete('cover'),
                  }]}
                />
              ) : undefined}
            />
          </div>

          <div className="border-t border-line px-4 py-3 text-xs leading-5 text-muted">
            <p>素材状态：<span className={state.health === 'complete' ? 'text-success' : 'text-warning'}>{ASSET_HEALTH_LABELS[state.health]}</span></p>
            {state.missingFiles.length > 0 && (
              <p className="mt-1 text-danger">缺失：{state.missingFiles.join('、')}</p>
            )}
            <p className="mt-1">更新时间：{new Date(descriptor.updatedAt).toLocaleString('zh-CN')}</p>
          </div>
        </aside>

        {/* 中：预览 */}
        <main className="flex min-w-0 flex-1 flex-col bg-page">
          <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-xs text-muted">
            <span data-testid="prop-preview-label">图片预览 · {previewLabel}</span>
            <span className="text-[11px] text-muted">点击左侧缩略图可切换大图</span>
            <span className="ml-auto">默认摆放尺寸 {descriptor.defaultWidth}×{descriptor.defaultHeight}</span>
            <span>锚点 ({descriptor.anchorX.toFixed(2)}, {descriptor.anchorY.toFixed(2)})</span>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
            <div className="relative flex max-h-full max-w-full items-center justify-center rounded border border-line" style={previewStyle}>
              {previewUrl ? (
                <img src={previewUrl} alt={`道具${previewLabel}大图预览`} className="max-h-[520px] max-w-[520px] object-contain" />
              ) : (
                <div className="flex h-[320px] w-[420px] items-center justify-center text-sm text-muted">
                  上传{previewLabel}后在这里实时预览
                </div>
              )}
              {previewTarget === 'image' && previewUrl && (
                <div
                  className="pointer-events-none absolute h-3 w-3 rounded-full border-2 border-accent bg-panel"
                  style={{
                    left: `${descriptor.anchorX * 100}%`,
                    top: `${descriptor.anchorY * 100}%`,
                    transform: 'translate(-50%, -50%)',
                  }}
                  title="锚点位置"
                />
              )}
            </div>
          </div>
        </main>

        {/* 右：属性与跨场景复用 */}
        <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-line bg-panel">
          <InspectorSection title="基本属性" description="数值修改后自动保存（2 秒防抖）。">
            <div className="space-y-3">
            <div>
              <label className="field-label" htmlFor="prop-name">名称</label>
              <input id="prop-name" className="field-input" value={descriptor.name}
                onChange={(event) => editDescriptor((draft) => { draft.name = event.target.value; })} />
            </div>
            <div>
              <label className="field-label" htmlFor="prop-category">分类</label>
              <input id="prop-category" className="field-input" value={descriptor.category}
                onChange={(event) => editDescriptor((draft) => { draft.category = event.target.value; })} />
            </div>
            <div>
              <label className="field-label" htmlFor="prop-description">描述</label>
              <input id="prop-description" className="field-input" value={descriptor.description}
                onChange={(event) => editDescriptor((draft) => { draft.description = event.target.value; })} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="field-label" htmlFor="prop-width">默认宽（px）</label>
                <input id="prop-width" className="field-input" type="number" value={descriptor.defaultWidth}
                  onChange={(event) => editDescriptor((draft) => { draft.defaultWidth = clampInt(event.target.value, 1, 10000, draft.defaultWidth); })} />
              </div>
              <div>
                <label className="field-label" htmlFor="prop-height">默认高（px）</label>
                <input id="prop-height" className="field-input" type="number" value={descriptor.defaultHeight}
                  onChange={(event) => editDescriptor((draft) => { draft.defaultHeight = clampInt(event.target.value, 1, 10000, draft.defaultHeight); })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="field-label" htmlFor="prop-anchor-x">锚点 X（0-1）</label>
                <input id="prop-anchor-x" className="field-input" type="number" step="0.05" value={descriptor.anchorX}
                  onChange={(event) => editDescriptor((draft) => { draft.anchorX = clampFloat(event.target.value, 0, 1, draft.anchorX); })} />
              </div>
              <div>
                <label className="field-label" htmlFor="prop-anchor-y">锚点 Y（0-1）</label>
                <input id="prop-anchor-y" className="field-input" type="number" step="0.05" value={descriptor.anchorY}
                  onChange={(event) => editDescriptor((draft) => { draft.anchorY = clampFloat(event.target.value, 0, 1, draft.anchorY); })} />
              </div>
            </div>
            <div>
              <label className="field-label" htmlFor="prop-zindex">默认图层</label>
              <input id="prop-zindex" className="field-input" type="number" value={descriptor.defaultZIndex}
                onChange={(event) => editDescriptor((draft) => { draft.defaultZIndex = clampInt(event.target.value, 0, 1000, draft.defaultZIndex); })} />
            </div>
            </div>
          </InspectorSection>

          <InspectorSection
            title="跨场景复用"
            description={`该道具已被 ${state.usages.length} 个场景使用。添加到场景时固定当前版本，编辑道具不会自动覆盖已有场景。`}
          >
            {state.usages.length === 0 ? (
              <p className="mt-3 rounded border border-dashed border-line px-3 py-4 text-center text-xs text-muted">
                还没有场景使用此道具，可在场景编辑器左侧「从素材组添加」。
              </p>
            ) : (
              <div className="mt-2 space-y-2">
                {state.usages.map((usage) => (
                  <div key={usage.sceneId} className="rounded border border-line px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-ink" title={usage.sceneName}>{usage.sceneName}</span>
                      <button
                        type="button"
                        className="shrink-0 text-accent hover:underline"
                        onClick={() => void flush().then(() => navigate(`/library/scenes/${usage.sceneId}${groupQuery}`))}
                      >
                        打开场景
                      </button>
                    </div>
                    <p className="mt-1 text-muted">
                      {usage.instances.length} 个实例 · 固定 v{usage.version}
                      {usage.outdated && <span className="ml-1 text-warning">（有新版本）</span>}
                    </p>
                  </div>
                ))}
              </div>
            )}
            <Button className="mt-3 w-full" disabled={busy || outdated.length === 0} onClick={() => void handleSync()}>
              同步新版本到过时场景{outdated.length > 0 ? `（${outdated.length}）` : ''}
            </Button>
          </InspectorSection>
        </aside>
      </div>

      <Modal
        open={exitConfirm}
        title="还有未保存的修改"
        onClose={() => setExitConfirm(false)}
        footer={
          <>
            <Button onClick={() => setExitConfirm(false)}>继续编辑</Button>
            <Button variant="danger" onClick={() => navigate(backToLibrary)}>放弃并离开</Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">当前属性尚未保存，离开会丢失这部分修改。</p>
      </Modal>
    </div>
  );
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

function clampFloat(raw: string, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return value;
}
