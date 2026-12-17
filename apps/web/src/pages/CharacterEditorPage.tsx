import {
  ASSET_HEALTH_LABELS,
  CHARACTER_LAYER_ROLE_LABELS,
  EYE_LABELS,
  EYE_VALUES,
  MOUTH_LABELS,
  MOUTH_VALUES,
  POSTURE_LABELS,
  POSTURE_VALUES,
  type CharacterEditorDescriptor,
  type CharacterEditorLayer,
  type CharacterEditorMode,
  type CharacterEditorState,
  type EyeState,
  type MouthState,
  type Posture,
} from '@animation/shared';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Button from '../components/Button';
import Modal from '../components/Modal';
import CharacterThumb from '../features/character-library/CharacterThumb';
import { getErrorMessage, libraryApi } from '../lib/api';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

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

function nodeOf(posture: Posture, layer: CharacterEditorLayer): string {
  return `${posture}/${layer.role}${layer.variant ? `:${layer.variant}` : ''}`;
}

/** V1.2 阶段二：人物素材编辑器（PRD 6.3 / 6.4 / 6.6 / 6.7）。 */
export default function CharacterEditorPage() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState<CharacterEditorState | null>(null);
  const [descriptor, setDescriptor] = useState<CharacterEditorDescriptor | null>(null);
  const descriptorRef = useRef<CharacterEditorDescriptor | null>(null);
  const saveTimer = useRef<number | null>(null);
  const uploadNodeRef = useRef<string>('standing');
  const fileInput = useRef<HTMLInputElement>(null);

  const [selectedNode, setSelectedNode] = useState<string>('standing');
  const [posture, setPosture] = useState<Posture>('standing');
  const [eyeState, setEyeState] = useState<EyeState>('open');
  const [mouthState, setMouthState] = useState<MouthState>('closed');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);

  const applyState = useCallback((next: CharacterEditorState, keepLocal = false) => {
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
      .editorState(assetId)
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
    async (value: CharacterEditorDescriptor): Promise<void> => {
      setSaveState('saving');
      try {
        const next = await libraryApi.saveDescriptor(assetId, value);
        applyState(next, descriptorRef.current !== value);
      } catch (cause) {
        setSaveState('error');
        setError(getErrorMessage(cause));
      }
    },
    [assetId, applyState],
  );

  /** 本地编辑：2 秒防抖自动保存；保存失败保留编辑状态并允许重试。 */
  const editDescriptor = (mutator: (draft: CharacterEditorDescriptor) => void): void => {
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

  const runServerAction = async (action: () => Promise<CharacterEditorState>): Promise<void> => {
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

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    const node = uploadNodeRef.current;
    event.target.value = '';
    setBusy(true);
    setError(null);
    try {
      await flush();
      const base64 = await readAsBase64(file);
      applyState(await libraryApi.uploadNode(assetId, node, file.name, base64));
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openUpload = (node: string): void => {
    uploadNodeRef.current = node;
    fileInput.current?.click();
  };

  const handleMode = (mode: CharacterEditorMode): void => {
    if (mode === descriptor?.mode) return;
    setSelectedNode('standing');
    void runServerAction(() => libraryApi.setMode(assetId, mode));
  };

  const handleDeleteNode = (node: string): void => {
    void runServerAction(() => libraryApi.deleteNode(assetId, node));
  };

  const handleBack = (): void => {
    if (saveState === 'dirty' || saveState === 'error') {
      setExitConfirm(true);
      return;
    }
    navigate('/library');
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
        <p className="text-sm text-danger">人物素材加载失败：{error}</p>
        <Button className="mt-4" onClick={() => navigate('/library')}>返回素材库</Button>
      </div>
    );
  }
  if (!state || !descriptor) {
    return <p className="px-8 py-8 text-sm text-muted">正在读取人物素材…</p>;
  }

  const postureLayers = descriptor.layered[posture].layers;
  const selectedStatus = state.nodes.find((node) => node.node === selectedNode);
  const selectedLayer = descriptor.mode === 'layered'
    ? POSTURE_VALUES.flatMap((p) => descriptor.layered[p].layers.map((layer) => ({ layer, node: nodeOf(p, layer) }))).find((item) => item.node === selectedNode)?.layer
    : undefined;
  const fullImage = descriptor.fullImage[selectedNode as Posture];
  const missingCount = state.nodes.filter((node) => !node.configured || !node.exists).length;

  return (
    <div className="flex h-full flex-col">
      <input
        ref={fileInput}
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(event) => void handleUpload(event)}
      />
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-5">
        <div className="flex items-center gap-4">
          <Button variant="ghost" onClick={handleBack}>← 返回素材库</Button>
          <span className="text-sm font-semibold text-ink">{descriptor.name}</span>
          <span className="text-xs text-muted">ID：{descriptor.id}</span>
          <span className="text-xs text-muted">版本 v{state.asset.version}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs ${saveState === 'error' ? 'text-danger' : saveState === 'saved' ? 'text-success' : 'text-warning'}`}>
            {SAVE_LABELS[saveState]}
          </span>
          <Button
            disabled={busy || saveState === 'saving'}
            onClick={() => {
              if (descriptorRef.current) void saveNow(descriptorRef.current);
            }}
          >
            立即保存
          </Button>
        </div>
      </header>

      {error && (
        <div className="border-b border-danger bg-panel px-5 py-2 text-xs text-danger">{error}</div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左侧素材结构树 */}
        <aside className="flex w-[250px] shrink-0 flex-col border-r border-line bg-panel">
          <div className="border-b border-line px-4 py-3">
            <p className="section-title">素材结构树</p>
            <p className="mt-1 text-xs text-muted">
              {descriptor.mode === 'full_image' ? '完整图片模式' : '分层素材模式'} · {state.nodes.length} 个节点
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {descriptor.mode === 'full_image'
              ? POSTURE_VALUES.map((p) => (
                  <NodeRow
                    key={p}
                    node={p}
                    label={`${POSTURE_LABELS[p]}图片`}
                    status={state.nodes.find((item) => item.node === p)}
                    selected={selectedNode === p}
                    onSelect={() => setSelectedNode(p)}
                  />
                ))
              : POSTURE_VALUES.map((p) => (
                  <div key={p} className="mb-3">
                    <p className="px-2 py-1 text-xs text-muted">{POSTURE_LABELS[p]}</p>
                    {descriptor.layered[p].layers.map((layer) => {
                      const node = nodeOf(p, layer);
                      const variantLabel = layer.variant
                        ? (EYE_LABELS[layer.variant as keyof typeof EYE_LABELS] ??
                          MOUTH_LABELS[layer.variant as keyof typeof MOUTH_LABELS] ??
                          layer.variant)
                        : '';
                      return (
                        <NodeRow
                          key={node}
                          node={node}
                          label={`${CHARACTER_LAYER_ROLE_LABELS[layer.role]}${variantLabel ? ` · ${variantLabel}` : ''}`}
                          status={state.nodes.find((item) => item.node === node)}
                          selected={selectedNode === node}
                          onSelect={() => setSelectedNode(node)}
                        />
                      );
                    })}
                  </div>
                ))}
          </div>
          <div className="border-t border-line px-3 py-3 text-xs leading-5 text-muted">
            <p>素材状态：{ASSET_HEALTH_LABELS[state.health]}</p>
            <p>{missingCount > 0 ? `${missingCount} 个节点待配置或文件缺失` : '全部节点已配置'}</p>
          </div>
        </aside>

        {/* 中央实时预览画布 */}
        <section className="flex min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-page p-6">
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>预览组合</span>
            <span className="text-ink">{POSTURE_LABELS[posture]}</span>
            <span className="text-ink">{EYE_LABELS[eyeState]}</span>
            <span className="text-ink">{MOUTH_LABELS[mouthState]}</span>
          </div>
          <div
            className="flex max-h-full items-center justify-center overflow-hidden rounded border border-line bg-subtle p-3"
            style={{ transform: `scale(${descriptor.scale})` }}
          >
            <CharacterThumb
              assetId={descriptor.id}
              descriptor={descriptor}
              posture={posture}
              eyeState={eyeState}
              mouthState={mouthState}
              className="h-[420px] w-[252px]"
            />
          </div>
          <p className="max-w-[420px] text-center text-xs leading-5 text-muted">
            {descriptor.mode === 'full_image'
              ? '完整图片模式不支持独立眼睛和嘴型动画；缺少姿态图片时会如实显示未配置。'
              : '预览由描述符中已配置的真实分层文件按图层顺序组合；缺失节点不会伪装成正常素材。'}
          </p>
        </section>

        {/* 右侧属性面板 */}
        <aside className="w-[290px] shrink-0 overflow-y-auto border-l border-line bg-panel">
          <div className="border-b border-line px-4 py-3">
            <p className="section-title">人物属性</p>
          </div>
          <div className="space-y-4 p-4">
            <Field label="人物名称">
              <input
                className="field-input"
                value={descriptor.name}
                onChange={(event) => editDescriptor((draft) => { draft.name = event.target.value; })}
              />
            </Field>
            <Field label="描述">
              <input
                className="field-input"
                value={descriptor.description}
                onChange={(event) => editDescriptor((draft) => { draft.description = event.target.value; })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="整体缩放">
                <NumberInput
                  value={descriptor.scale}
                  step={0.1}
                  min={0.1}
                  max={10}
                  onChange={(value) => editDescriptor((draft) => { draft.scale = value; })}
                />
              </Field>
              <Field label="素材模式">
                <div className="flex gap-1">
                  {(['full_image', 'layered'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      disabled={busy}
                      onClick={() => handleMode(mode)}
                      className={`h-9 flex-1 rounded border text-xs ${
                        descriptor.mode === mode ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
                      }`}
                    >
                      {mode === 'full_image' ? '整图' : '分层'}
                    </button>
                  ))}
                </div>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="锚点 X（0~1）">
                <NumberInput
                  value={descriptor.anchor.x}
                  step={0.05}
                  min={0}
                  max={1}
                  onChange={(value) => editDescriptor((draft) => { draft.anchor.x = value; })}
                />
              </Field>
              <Field label="锚点 Y（0~1）">
                <NumberInput
                  value={descriptor.anchor.y}
                  step={0.05}
                  min={0}
                  max={1}
                  onChange={(value) => editDescriptor((draft) => { draft.anchor.y = value; })}
                />
              </Field>
            </div>

            <div className="border-t border-line pt-4">
              <p className="section-title">节点属性</p>
              <p className="mt-1.5 truncate text-xs text-muted" title={selectedNode}>
                {selectedStatus?.label ?? selectedNode}
              </p>
              <p className={`mt-1 text-xs ${selectedStatus?.configured && selectedStatus.exists ? 'text-success' : 'text-warning'}`}>
                {!selectedStatus?.configured
                  ? '未配置素材'
                  : !selectedStatus.exists
                    ? '文件缺失'
                    : '已配置'}
              </p>
              <div className="mt-3 flex gap-2">
                <Button className="flex-1" disabled={busy} onClick={() => openUpload(selectedNode)}>
                  {selectedStatus?.configured ? '替换图片' : '上传图片'}
                </Button>
                <Button
                  variant="danger"
                  disabled={busy || !selectedStatus?.configured}
                  onClick={() => handleDeleteNode(selectedNode)}
                >
                  删除
                </Button>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">
                支持 PNG / JPG / JPEG / WebP，单张最大 10 MB；文件名与格式会被校验。
              </p>

              {fullImage && (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <Field label="图片宽度"><StaticValue value={`${fullImage.width} px`} /></Field>
                  <Field label="图片高度"><StaticValue value={`${fullImage.height} px`} /></Field>
                </div>
              )}
              {selectedLayer && (
                <div className="mt-4 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="X"><NumberInput value={selectedLayer.box.x} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.box.x = v; })} /></Field>
                    <Field label="Y"><NumberInput value={selectedLayer.box.y} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.box.y = v; })} /></Field>
                    <Field label="宽度"><NumberInput value={selectedLayer.box.width} min={1} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.box.width = v; })} /></Field>
                    <Field label="高度"><NumberInput value={selectedLayer.box.height} min={1} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.box.height = v; })} /></Field>
                    <Field label="图层"><NumberInput value={selectedLayer.zIndex} min={0} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.zIndex = Math.round(v); })} /></Field>
                    <Field label="缩放"><NumberInput value={selectedLayer.scale} step={0.1} min={0.1} onChange={(v) => editDescriptor((d) => { findLayer(d, selectedNode)!.scale = v; })} /></Field>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      checked={selectedLayer.visible}
                      onChange={(event) => editDescriptor((d) => { findLayer(d, selectedNode)!.visible = event.target.checked; })}
                    />
                    显示该层
                  </label>
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* 底部姿态与组合预览 */}
      <footer className="flex h-[92px] shrink-0 items-center gap-6 overflow-x-auto border-t border-line bg-panel px-5">
        <ComboGroup title="姿态">
          {POSTURE_VALUES.map((value) => (
            <ComboButton key={value} active={posture === value} onClick={() => setPosture(value)}>
              {POSTURE_LABELS[value]}
            </ComboButton>
          ))}
        </ComboGroup>
        <ComboGroup title="眼睛">
          {EYE_VALUES.map((value) => (
            <ComboButton key={value} active={eyeState === value} onClick={() => setEyeState(value)}>
              {EYE_LABELS[value]}
            </ComboButton>
          ))}
        </ComboGroup>
        <ComboGroup title="嘴型">
          {MOUTH_VALUES.map((value) => (
            <ComboButton key={value} active={mouthState === value} onClick={() => setMouthState(value)}>
              {MOUTH_LABELS[value]}
            </ComboButton>
          ))}
        </ComboGroup>
        <div className="ml-auto text-right text-xs leading-5 text-muted">
          <p>当前分层节点 {postureLayers.length} 个</p>
          <p>自动保存（2 秒防抖）</p>
        </div>
      </footer>

      <Modal
        open={exitConfirm}
        title="尚未保存的修改"
        onClose={() => setExitConfirm(false)}
        footer={
          <>
            <Button onClick={() => setExitConfirm(false)}>继续编辑</Button>
            <Button
              onClick={() => {
                if (descriptorRef.current) void saveNow(descriptorRef.current).then(() => navigate('/library'));
              }}
            >
              保存并返回
            </Button>
            <Button variant="danger" onClick={() => navigate('/library')}>放弃修改</Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">当前人物素材有未保存或保存失败的修改，退出后可能丢失。</p>
      </Modal>
    </div>
  );
}

function findLayer(descriptor: CharacterEditorDescriptor, node: string): CharacterEditorLayer | undefined {
  const [posture, rest] = node.split('/');
  if (posture !== 'standing' && posture !== 'sitting') return undefined;
  const [role, variant] = (rest ?? '').split(':');
  return descriptor.layered[posture].layers.find(
    (layer) => layer.role === role && (layer.variant ?? undefined) === variant,
  );
}

function NodeRow({
  label,
  status,
  selected,
  onSelect,
}: {
  node: string;
  label: string;
  status?: { configured: boolean; exists: boolean };
  selected: boolean;
  onSelect: () => void;
}) {
  const dot = !status?.configured
    ? 'bg-muted'
    : status.exists
      ? 'bg-success'
      : 'bg-danger';
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex h-8 w-full items-center gap-2 rounded px-2 text-left text-xs ${
        selected ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
      }`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="truncate">{label}</span>
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="field-label">{label}</p>
      {children}
    </div>
  );
}

function StaticValue({ value }: { value: string }) {
  return <div className="field-input text-muted">{value}</div>;
}

function NumberInput({
  value,
  onChange,
  step = 1,
  min,
  max,
}: {
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
}) {
  return (
    <input
      type="number"
      className="field-input"
      value={value}
      step={step}
      min={min}
      max={max}
      onChange={(event) => {
        const parsed = Number(event.target.value);
        if (Number.isFinite(parsed)) onChange(parsed);
      }}
    />
  );
}

function ComboGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="shrink-0">
      <p className="mb-1.5 text-xs text-muted">{title}</p>
      <div className="flex gap-1">{children}</div>
    </div>
  );
}

function ComboButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-8 rounded border px-3 text-xs ${
        active ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
