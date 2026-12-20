import {
  ASSET_HEALTH_LABELS,
  EYE_LABELS,
  EYE_VALUES,
  MOUTH_LABELS,
  MOUTH_VALUES,
  POSE_ANCHOR_AWAITING_CALIBRATION,
  POSE_LAYER_SCOPE_LABELS,
  POSE_MOUTH_VARIANT_LABELS,
  POSTURE_VALUES,
  SHARED_CAPABLE_SLOTS,
  anchorFromCanvasPoint,
  layerSlotLabel,
  poseAnchorState,
  posePlacementOf,
  poseSwitchPlacement,
  type CharacterEditorDescriptor,
  type CharacterEditorMode,
  type CharacterEditorState,
  type CharacterPose,
  type EyeState,
  type MouthState,
  type PoseLayerScope,
  type PoseManagerState,
  type PoseMouthVariant,
  type Posture,
} from '@animation/shared';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Button from '../components/Button';
import EditorHeader from '../components/EditorHeader';
import InspectorSection from '../components/InspectorSection';
import Modal from '../components/Modal';
import PoseDetailPanel from '../features/character-editor/PoseDetailPanel';
import PoseManagerPanel from '../features/character-editor/PoseManagerPanel';
import { resolveNodeViewVisibility } from '../features/character-editor/nodeViewVisibility';
import CharacterThumb from '../features/character-library/CharacterThumb';
import { getErrorMessage, libraryApi } from '../lib/api';
import { libraryPath } from '../lib/libraryPath';
import { useUiPreferencesStore } from '../stores/uiPreferences';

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

/** V1.2 阶段二 + V1.2.1 阶段三/四：人物素材编辑器（PRD 6.3 / 6.4 / 6.6 / 6.7）。 */
export default function CharacterEditorPage() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /** 旧版素材节点视图只由设置页开关控制，默认完全隐藏，不受历史节点数据影响。 */
  const showLegacyAssets = useUiPreferencesStore((state) => state.showLegacyAssets);
  const backToLibrary = libraryPath(searchParams.get('groupId'));
  const backLabel = searchParams.get('groupId') ? '返回组内素材' : '返回素材库';
  const [state, setState] = useState<CharacterEditorState | null>(null);
  const [descriptor, setDescriptor] = useState<CharacterEditorDescriptor | null>(null);
  const descriptorRef = useRef<CharacterEditorDescriptor | null>(null);
  const saveTimer = useRef<number | null>(null);
  /** 上传目标：完整图片按姿态、分层素材按姿态+槽位+范围。 */
  const uploadTargetRef = useRef<{
    kind: 'full' | 'layer';
    poseId: string;
    slot: string;
    scope: PoseLayerScope;
  }>({ kind: 'full', poseId: 'standing', slot: '', scope: 'pose' });
  const fileInput = useRef<HTMLInputElement>(null);

  const [selectedNode, setSelectedNode] = useState<string>('standing');
  const [eyeState, setEyeState] = useState<EyeState>('open');
  const [mouthState, setMouthState] = useState<MouthState>('closed');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);
  /** 阶段二：姿态管理状态与左侧面板 Tab。 */
  const [manager, setManager] = useState<PoseManagerState | null>(null);
  const [leftTab, setLeftTab] = useState<'nodes' | 'poses'>('nodes');
  /** 阶段三/四：按姿态预览与素材操作弹窗。 */
  const [previewPoseId, setPreviewPoseId] = useState<string>('standing');
  /** 中间大图当前展示哪张：null = 姿态主图，否则为某个嘴型变体。 */
  const [previewVariant, setPreviewVariant] = useState<PoseMouthVariant | null>(null);
  const [uploadScope, setUploadScope] = useState<PoseLayerScope>('pose');
  const [copyImageOpen, setCopyImageOpen] = useState(false);
  const [copyFromPoseId, setCopyFromPoseId] = useState('');
  const [copyOverwrite, setCopyOverwrite] = useState(false);
  const [copyLayerOpen, setCopyLayerOpen] = useState(false);
  const [copyLayerFromPose, setCopyLayerFromPose] = useState('');
  const [copyLayerFromSlot, setCopyLayerFromSlot] = useState('');
  const [copyLayerOverwrite, setCopyLayerOverwrite] = useState(false);
  const [deleteSharedOpen, setDeleteSharedOpen] = useState(false);
  /** 阶段五：锚点可视化校准模式、切换对比来源与预览舞台引用。 */
  const [anchorCalibrating, setAnchorCalibrating] = useState(false);
  const [switchFromPoseId, setSwitchFromPoseId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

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
    void Promise.all([libraryApi.editorState(assetId), libraryApi.poseManager(assetId)])
      .then(([next, poseManager]) => {
        if (cancelled) return;
        applyState(next);
        setManager(poseManager);
        const firstPose =
          poseManager.config.defaultPoseId
          ?? [...poseManager.config.poses].sort((a, b) => a.sortOrder - b.sortOrder)[0]?.id
          ?? 'standing';
        setPreviewPoseId(firstPose);
        setSelectedNode(next.descriptor.mode === 'layered' ? `${firstPose}/body` : firstPose);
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

  /** 姿态素材操作成功后统一刷新编辑器状态与姿态管理状态。 */
  const applyPoseResult = (result: { editor: CharacterEditorState; manager: PoseManagerState }): void => {
    applyState(result.editor);
    setManager(result.manager);
    if (!result.manager.config.poses.some((pose) => pose.id === previewPoseId)) {
      setPreviewPoseId(
        result.manager.config.defaultPoseId
        ?? [...result.manager.config.poses].sort((a, b) => a.sortOrder - b.sortOrder)[0]?.id
        ?? 'standing',
      );
    }
    if (!result.editor.nodes.some((node) => node.node === selectedNode)) {
      const first = result.editor.nodes[0]?.node;
      if (first) setSelectedNode(first);
    }
  };

  /**
   * 姿态管理操作统一入口：先刷掉编辑器防抖保存，避免旧描述符覆盖姿态变更；
   * 成功后用服务端返回的编辑器状态与姿态管理状态一次刷新。
   */
  const executePoseAction = async (
    action: () => Promise<{ editor: CharacterEditorState; manager: PoseManagerState }>,
  ): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await flush();
      applyPoseResult(await action());
      return true;
    } catch (cause) {
      setError(getErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    const target = uploadTargetRef.current;
    event.target.value = '';
    setBusy(true);
    setError(null);
    try {
      await flush();
      const base64 = await readAsBase64(file);
      if (target.kind === 'layer') {
        applyPoseResult(
          await libraryApi.uploadPoseLayer(assetId, target.poseId, {
            slot: target.slot,
            scope: target.scope,
            filename: file.name,
            base64,
          }),
        );
      } else {
        applyPoseResult(
          await libraryApi.uploadPoseFullImage(assetId, target.poseId, {
            filename: file.name,
            base64,
          }),
        );
      }
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openUpload = (poseId: string, slot: string, scope: PoseLayerScope): void => {
    uploadTargetRef.current = { kind: slot ? 'layer' : 'full', poseId, slot, scope };
    fileInput.current?.click();
  };

  const handleMode = (mode: CharacterEditorMode): void => {
    if (mode === descriptor?.mode) return;
    const first = manager?.config.defaultPoseId ?? 'standing';
    setPreviewPoseId(first);
    setSelectedNode(mode === 'layered' ? `${first}/body` : first);
    void runServerAction(() => libraryApi.setMode(assetId, mode));
  };

  const handleDeleteNode = (node: string): void => {
    const status = state?.nodes.find((item) => item.node === node);
    if (descriptor?.mode === 'full_image') {
      void executePoseAction(() => libraryApi.deletePoseFullImage(assetId, node));
      return;
    }
    if (!status?.slot || !status.poseId) return;
    if (status.scope === 'shared') {
      setDeleteSharedOpen(true);
      return;
    }
    void executePoseAction(() => libraryApi.deletePoseLayer(assetId, status.poseId!, status.slot!, 'pose'));
  };

  const openCopyImage = (poseId: string): void => {
    if (!manager) return;
    const sources = [...manager.config.poses]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((pose) => pose.id !== poseId && pose.assets.fullImage);
    setCopyFromPoseId(sources[0]?.id ?? '');
    setCopyOverwrite(Boolean(state?.nodes.find((node) => node.node === poseId)?.configured));
    setCopyImageOpen(true);
  };

  const submitCopyImage = async (): Promise<void> => {
    const ok = await executePoseAction(() =>
      libraryApi.copyPoseFullImage(assetId, selectedNode, {
        fromPoseId: copyFromPoseId,
        overwrite: copyOverwrite,
      }),
    );
    if (ok) setCopyImageOpen(false);
  };

  const openCopyLayer = (): void => {
    if (!manager) return;
    const sources = [...manager.config.poses]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((pose) => pose.id !== selectedNode.split('/')[0]);
    setCopyLayerFromPose(sources[0]?.id ?? '');
    setCopyLayerFromSlot(selectedNode.split('/').slice(1).join('/'));
    setCopyLayerOverwrite(false);
    setCopyLayerOpen(true);
  };

  const submitCopyLayer = async (): Promise<void> => {
    const poseId = selectedNode.split('/')[0];
    const slot = selectedNode.split('/').slice(1).join('/');
    const ok = await executePoseAction(() =>
      libraryApi.copyPoseLayer(assetId, poseId, {
        fromPoseId: copyLayerFromPose,
        slot,
        fromSlot: copyLayerFromSlot,
        overwrite: copyLayerOverwrite,
      }),
    );
    if (ok) setCopyLayerOpen(false);
  };

  const confirmDeleteShared = async (): Promise<void> => {
    const poseId = selectedNode.split('/')[0];
    const slot = selectedNode.split('/').slice(1).join('/');
    const ok = await executePoseAction(() =>
      libraryApi.deletePoseLayer(assetId, poseId, slot, 'shared', true),
    );
    if (ok) setDeleteSharedOpen(false);
  };

  /** 阶段五：切换姿态时记录来源，用于展示「逻辑锚点位置保持稳定」的对比。 */
  const setPreviewPose = (poseId: string): void => {
    if (poseId === previewPoseId) return;
    setSwitchFromPoseId(previewPoseId);
    setPreviewPoseId(poseId);
  };

  const handleBack = (): void => {
    if (saveState === 'dirty' || saveState === 'error') {
      setExitConfirm(true);
      return;
    }
    navigate(backToLibrary);
  };

  /** 阶段八：下载真实 ZIP 素材包，可直接再次导入。 */
  const handleExport = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await libraryApi.exportCharacter(assetId);
      const bytes = Uint8Array.from(atob(result.base64), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(null);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (saveState === 'dirty' || saveState === 'error') event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState]);

  /** 切换姿态后回到该姿态的主图，避免中间大图停留在上一个姿态的嘴型图上。 */
  useEffect(() => {
    setPreviewVariant(null);
  }, [previewPoseId]);

  if (error && !state) {
    return (
      <div className="px-8 py-8">
        <p className="text-sm text-danger">人物素材加载失败：{error}</p>
        <Button className="mt-4" onClick={() => navigate(backToLibrary)}>{backLabel}</Button>
      </div>
    );
  }
  if (!state || !descriptor) {
    return <p className="px-8 py-8 text-sm text-muted">正在读取人物素材…</p>;
  }

  const nodeView = resolveNodeViewVisibility(showLegacyAssets, leftTab);
  const orderedPoses: CharacterPose[] = manager
    ? [...manager.config.poses].sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const selectedStatus = state.nodes.find((node) => node.node === selectedNode);
  const selectedPose = orderedPoses.find(
    (pose) => pose.id === (selectedStatus?.poseId ?? selectedNode.split('/')[0]),
  );
  const selectedSlot = selectedStatus?.slot ?? '';
  const selectedGeometry =
    descriptor.mode === 'layered' && selectedPose && selectedSlot
      ? selectedPose.assets.layerGeometry?.[selectedSlot]
      : undefined;
  const copySources: CharacterPose[] = orderedPoses.filter(
    (pose) => pose.id !== selectedNode && pose.assets.fullImage,
  );
  const copyLayerPoseSources = orderedPoses.filter((pose) => pose.id !== selectedNode.split('/')[0]);
  const missingCount = state.nodes.filter((node) => !node.configured || !node.exists).length;
  const previewPose = orderedPoses.find((pose) => pose.id === previewPoseId);
  /** 点击右侧缩略槽即可把该张图放到中间大图；未配置的嘴型图沿用主图。 */
  const previewVariantFile = previewVariant ? previewPose?.assets.mouthImages?.[previewVariant] : undefined;
  const previewSourceLabel = previewVariant
    ? `${POSE_MOUTH_VARIANT_LABELS[previewVariant]}（嘴型图）`
    : '完整图片（主图）';
  /** 阶段五：预览舞台以逻辑锚点为基准，素材按真实尺寸比例与生效锚点定位。 */
  const anchorState = previewPose ? poseAnchorState(previewPose, descriptor.mode) : null;
  const stageLogical = { x: 210, y: 470 };
  const previewDisplaySize = anchorState
    ? {
        width: (420 * anchorState.naturalSize.width) / anchorState.naturalSize.height,
        height: 420,
      }
    : { width: 252, height: 420 };
  const placement = previewPose
    ? posePlacementOf(previewPose, descriptor.mode, stageLogical, previewDisplaySize)
    : null;
  const switchFromPose = switchFromPoseId
    ? orderedPoses.find((pose) => pose.id === switchFromPoseId)
    : undefined;
  const switchInfo =
    switchFromPose && previewPose && switchFromPose.id !== previewPose.id
      ? poseSwitchPlacement(
          switchFromPose,
          previewPose,
          descriptor.mode,
          stageLogical,
          previewDisplaySize,
        )
      : null;
  const fallbackPosture: Posture = POSTURE_VALUES.includes(previewPoseId as Posture)
    ? (previewPoseId as Posture)
    : 'standing';
  const sharedCapable = SHARED_CAPABLE_SLOTS.has(selectedSlot);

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
        saveTone={saveState === 'error' ? 'danger' : saveState === 'saved' ? 'success' : 'warning'}
        helpSection="poses"
        helpLabel="姿态说明"
        actions={<Button disabled={busy} onClick={() => void handleExport()}>导出素材包</Button>}
        onSave={() => {
          if (descriptorRef.current) void saveNow(descriptorRef.current);
        }}
        busy={busy || saveState === 'saving'}
      />

      {error && (
        <div className="border-b border-danger bg-panel px-5 py-2 text-xs text-danger">{error}</div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左侧素材结构树 */}
        <aside className="flex w-[250px] shrink-0 flex-col border-r border-line bg-panel">
          <div className="border-b border-line px-3 py-3">
            {nodeView.showNodesTab ? (
              <div className="flex gap-1">
                {(['nodes', 'poses'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    data-testid={`left-tab-${tab}`}
                    aria-pressed={nodeView.effectiveTab === tab}
                    onClick={() => setLeftTab(tab)}
                    className={`h-7 flex-1 rounded text-xs ${
                      nodeView.effectiveTab === tab ? 'bg-elevated text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
                    }`}
                  >
                    {tab === 'nodes' ? '高级：旧版素材节点' : '姿态管理'}
                  </button>
                ))}
              </div>
            ) : (
              <p className="section-title">姿态管理</p>
            )}
            <p className="mt-2 text-xs text-muted">
              {descriptor.mode === 'full_image' ? '完整图片模式' : '分层素材模式'}
              {nodeView.showNodesTab ? ` · ${state.nodes.length} 个节点` : ''}
              {manager ? ` · ${manager.config.poses.length} 个姿态` : ''}
            </p>
          </div>
          {nodeView.effectiveTab === 'poses' ? (
            manager
              ? <PoseManagerPanel
                  assetId={assetId}
                  manager={manager}
                  execute={executePoseAction}
                  selectedPoseId={previewPoseId}
                  onSelectPose={setPreviewPose}
                />
              : <p className="px-3 py-3 text-xs text-muted">正在读取姿态配置…</p>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                {descriptor.mode === 'full_image'
                  ? state.nodes.map((node) => (
                      <NodeRow
                        key={node.node}
                        node={node.node}
                        testId={`pose-node-${node.node}`}
                        label={`${node.label}${node.enabled === false ? '（停用）' : ''}`}
                        status={node}
                        selected={selectedNode === node.node}
                        onSelect={() => setSelectedNode(node.node)}
                      />
                    ))
                  : orderedPoses.map((pose) => (
                      <div key={pose.id} className="mb-3" data-testid={`layer-group-${pose.id}`}>
                        <p className="px-2 py-1 text-xs text-muted">
                          {pose.name}{pose.enabled ? '' : '（停用）'}
                        </p>
                        {state.nodes
                          .filter((node) => node.poseId === pose.id)
                          .map((node) => (
                            <NodeRow
                              key={node.node}
                              node={node.node}
                              testId={`layer-node-${pose.id}-${(node.slot ?? '').replace(':', '-')}`}
                              label={`${layerSlotLabel(node.slot ?? '')}${
                                node.scope === 'shared' ? ' · 共享' : node.scope === 'pose' ? ' · 专属' : ''
                              }`}
                              status={node}
                              selected={selectedNode === node.node}
                              onSelect={() => setSelectedNode(node.node)}
                            />
                          ))}
                      </div>
                    ))}
              </div>
              <div className="border-t border-line px-3 py-3 text-xs leading-5 text-muted">
                <p>素材状态：{ASSET_HEALTH_LABELS[state.health]}</p>
                <p>{missingCount > 0 ? `${missingCount} 个节点待配置或文件缺失` : '全部节点已配置'}</p>
              </div>
            </>
          )}
        </aside>

        {/* 中央实时预览画布 + 阶段五锚点可视化校准 */}
        <section className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-page p-6">
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>预览组合</span>
            <span className="text-ink" data-testid="preview-pose-label">
              {previewPose?.name ?? previewPoseId}
            </span>
            {descriptor.mode === 'full_image' && (
              <span className="text-[11px] text-accent" data-testid="preview-source-label">{previewSourceLabel}</span>
            )}
            {descriptor.mode === 'layered' && (
              <>
                <span className="text-ink">{EYE_LABELS[eyeState]}</span>
                <span className="text-ink">{MOUTH_LABELS[mouthState]}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="anchor-calibrate-toggle"
              disabled={busy || !placement}
              onClick={() => setAnchorCalibrating((value) => !value)}
              className={`h-7 rounded border px-2 text-xs ${
                anchorCalibrating ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
              } disabled:opacity-40`}
            >
              {anchorCalibrating ? '结束锚点校准' : '在画布校准锚点'}
            </button>
            <span
              data-testid="anchor-status"
              className={`text-xs ${placement?.calibrated ? 'text-success' : 'text-warning'}`}
            >
              {placement?.calibrated ? '锚点已校准' : '锚点待校准'}
            </span>
            <button
              type="button"
              data-testid="anchor-reset"
              disabled={busy || !previewPose}
              onClick={() => {
                if (!previewPose) return;
                void executePoseAction(() =>
                  libraryApi.setPoseAnchor(assetId, previewPose.id, { reset: true }),
                );
              }}
              className="h-7 rounded border border-line px-2 text-xs text-muted hover:text-ink disabled:opacity-40"
            >
              恢复待校准
            </button>
          </div>
          <div
            className="rounded border border-line bg-subtle p-3"
            style={{ transform: `scale(${descriptor.scale})` }}
          >
            <div
              ref={stageRef}
              data-testid="anchor-stage"
              className={`relative h-[540px] w-[420px] overflow-hidden rounded border border-line bg-page ${
                anchorCalibrating ? 'cursor-crosshair' : ''
              }`}
              onClick={(event) => {
                if (!anchorCalibrating || !placement || !previewPose || busy) return;
                const rect = stageRef.current?.getBoundingClientRect();
                if (!rect) return;
                const scale = descriptor.scale || 1;
                const anchor = anchorFromCanvasPoint(
                  { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale },
                  placement.displayRect,
                  placement.naturalSize,
                );
                void executePoseAction(() =>
                  libraryApi.setPoseAnchor(assetId, previewPose.id, {
                    anchor: {
                      x: Math.round(anchor.x * 10) / 10,
                      y: Math.round(anchor.y * 10) / 10,
                    },
                    anchorLabel: '画布校准锚点',
                  }),
                );
              }}
            >
              {/* 逻辑锚点基准线：切换姿态时始终不动 */}
              <div
                className="absolute left-0 right-0 border-t border-dashed border-accent opacity-30"
                style={{ top: stageLogical.y }}
                data-testid="anchor-logical-base"
              />
              <div
                className="absolute bottom-0 top-0 border-l border-dashed border-accent opacity-30"
                style={{ left: stageLogical.x }}
              />
              {placement && (
                <div
                  className="absolute overflow-hidden rounded border border-dashed border-line"
                  data-testid="anchor-image-frame"
                  style={{
                    left: placement.displayRect.x,
                    top: placement.displayRect.y,
                    width: placement.displayRect.width,
                    height: placement.displayRect.height,
                  }}
                >
                  <CharacterThumb
                    assetId={descriptor.id}
                    descriptor={descriptor}
                    posture={fallbackPosture}
                    poseId={previewPoseId}
                    eyeState={eyeState}
                    mouthState={mouthState}
                    fileOverride={previewVariantFile}
                    overrideLabel={previewSourceLabel}
                    className="h-full w-full"
                  />
                </div>
              )}
              {/* 锚点标记与逻辑锚点重合，即表示该姿态按逻辑位置对齐 */}
              <div
                data-testid="anchor-marker"
                className={`pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${
                  placement?.calibrated ? 'border-success' : 'border-warning'
                }`}
                style={{ left: stageLogical.x, top: stageLogical.y }}
              />
              <span
                className="pointer-events-none absolute text-[10px] text-muted"
                style={{ left: stageLogical.x + 12, top: stageLogical.y + 4 }}
              >
                逻辑锚点
              </span>
            </div>
          </div>
          <div className="text-center text-xs leading-5 text-muted" data-testid="anchor-info">
            <p data-testid="anchor-coords">
              {placement
                ? `锚点 (${Math.round(placement.anchor.x)}, ${Math.round(placement.anchor.y)}) · ${placement.anchorLabel} · 素材 ${Math.round(placement.naturalSize.width)}×${Math.round(placement.naturalSize.height)}`
                : '暂无姿态'}
            </p>
            {placement && !placement.calibrated && (
              <p className="text-warning" data-testid="anchor-default-hint">
                未配置锚点，暂用该姿态尺寸的明确默认锚点（
                {Math.round(placement.defaultAnchor.x)}, {Math.round(placement.defaultAnchor.y)}），请校准。
              </p>
            )}
            {switchInfo && (
              <p className="text-success" data-testid="anchor-switch-info">
                切换姿态：逻辑锚点{switchInfo.logicalStable ? '保持稳定' : '发生变化'} · 显示补偿（
                {Math.round(switchInfo.displayDelta.x)}, {Math.round(switchInfo.displayDelta.y)}）
              </p>
            )}
            {anchorCalibrating && (
              <p className="text-accent">校准模式：在预览画布上点击该姿态的锚点位置即可保存。</p>
            )}
          </div>
          <p className="max-w-[420px] text-center text-xs leading-5 text-muted">
            {descriptor.mode === 'full_image'
              ? '完整图片模式按姿态读取各自的完整人物图片，不支持独立眼睛和嘴型动画；缺少该姿态图片时会如实显示未配置。'
              : '分层预览按「姿态专属 > 人物共享」解析每个槽位，并按真实图层顺序组合；缺失节点不会伪装成正常素材。'}
          </p>
        </section>

        {/* 右侧属性面板 */}
        <aside className="w-[320px] shrink-0 overflow-y-auto border-l border-line bg-panel">
          {nodeView.effectiveTab === 'poses' && manager && (
            <PoseDetailPanel
              assetId={assetId}
              manager={manager}
              pose={previewPose}
              execute={executePoseAction}
              onCalibrate={() => setAnchorCalibrating(true)}
              previewVariant={previewVariant}
              onSelectPreview={setPreviewVariant}
            />
          )}
          <InspectorSection title="人物属性" description="人物级别设置，作用于所有姿态。">
            <div className="space-y-4">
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

            {nodeView.effectiveTab === 'nodes' && (
            <div className="border-t border-line pt-4" data-testid="node-properties">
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
              {descriptor.mode === 'layered' && selectedSlot && (
                <div className="mt-2 space-y-1 text-xs leading-5 text-muted" data-testid="layer-scope-info">
                  <p>槽位：{layerSlotLabel(selectedSlot)}（{selectedSlot}）</p>
                  <p>
                    素材来源：
                    {selectedStatus?.scope === 'shared'
                      ? '人物共享素材'
                      : selectedStatus?.scope === 'pose'
                        ? '姿态专属覆盖'
                        : '缺失'}
                  </p>
                  {sharedCapable && (
                    <div className="mt-2 flex gap-1" data-testid="layer-scope-switch">
                      {(['pose', 'shared'] as const).map((scope) => (
                        <button
                          key={scope}
                          type="button"
                          data-testid={`layer-scope-${scope}`}
                          onClick={() => setUploadScope(scope)}
                          className={`h-7 flex-1 rounded border text-xs ${
                            uploadScope === scope ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
                          }`}
                        >
                          {POSE_LAYER_SCOPE_LABELS[scope]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="mt-3 flex gap-2">
                <Button
                  className="flex-1"
                  disabled={busy}
                  data-testid="node-upload"
                  onClick={() =>
                    openUpload(
                      descriptor.mode === 'full_image'
                        ? selectedNode
                        : (selectedStatus?.poseId ?? selectedNode.split('/')[0]),
                      descriptor.mode === 'full_image' ? '' : selectedSlot,
                      descriptor.mode === 'full_image' ? 'pose' : (sharedCapable ? uploadScope : 'pose'),
                    )
                  }
                >
                  {selectedStatus?.configured ? '替换图片' : '上传图片'}
                </Button>
                <Button
                  variant="danger"
                  disabled={busy || !selectedStatus?.configured}
                  data-testid="node-delete"
                  onClick={() => handleDeleteNode(selectedNode)}
                >
                  删除
                </Button>
              </div>
              {descriptor.mode === 'full_image' && (
                <Button
                  className="mt-2 w-full"
                  disabled={busy || copySources.length === 0}
                  data-testid="node-copy-image-open"
                  onClick={() => openCopyImage(selectedNode)}
                >
                  从其他姿态复制图片
                </Button>
              )}
              {descriptor.mode === 'layered' && selectedSlot && (
                <Button
                  className="mt-2 w-full"
                  disabled={busy || copyLayerPoseSources.length === 0}
                  data-testid="node-copy-layer-open"
                  onClick={openCopyLayer}
                >
                  从其他姿态复制分层素材
                </Button>
              )}
              <p className="mt-2 text-xs leading-5 text-muted">
                支持 PNG / JPG / JPEG / WebP，单张最大 10 MB；文件名与格式会被校验。
              </p>

              {typeof selectedStatus?.width === 'number' && typeof selectedStatus?.height === 'number' && (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <Field label="图片宽度"><StaticValue value={`${selectedStatus.width} px`} /></Field>
                  <Field label="图片高度"><StaticValue value={`${selectedStatus.height} px`} /></Field>
                </div>
              )}
              {selectedPose && (
                <div className="mt-3 space-y-1 text-xs leading-5 text-muted" data-testid="node-pose-info">
                  <p>姿态 ID：{selectedPose.id}</p>
                  <p>类别：{selectedPose.categoryId}</p>
                  <p>{selectedPose.enabled ? '已启用' : '已停用（素材仍保留）'}</p>
                </div>
              )}
              {selectedPose && (
                <div className="mt-3 space-y-1 text-xs leading-5 text-muted" data-testid="node-anchor-info">
                  <p>
                    姿态锚点：
                    {selectedPose.anchorLabel === POSE_ANCHOR_AWAITING_CALIBRATION
                      ? '待校准（使用默认锚点）'
                      : `(${Math.round(selectedPose.anchor.x)}, ${Math.round(selectedPose.anchor.y)}) · ${selectedPose.anchorLabel}`}
                  </p>
                  <p>切换姿态时按锚点重算显示偏移，人物逻辑位置不变。</p>
                  <button
                    type="button"
                    data-testid="node-anchor-calibrate"
                    className="mt-1 h-7 rounded border border-line px-2 text-[11px] text-muted hover:text-ink"
                    onClick={() => {
                      setPreviewPose(selectedPose.id);
                      setAnchorCalibrating(true);
                    }}
                  >
                    在预览画布校准该姿态
                  </button>
                </div>
              )}
              {descriptor.mode === 'layered' && selectedGeometry && selectedPose && (
                <div className="mt-4 space-y-3" data-testid="layer-geometry">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="X"><NumberInput value={selectedGeometry.box.x} onChange={(v) => editGeometry('box.x', v)} /></Field>
                    <Field label="Y"><NumberInput value={selectedGeometry.box.y} onChange={(v) => editGeometry('box.y', v)} /></Field>
                    <Field label="宽度"><NumberInput value={selectedGeometry.box.width} min={1} onChange={(v) => editGeometry('box.width', v)} /></Field>
                    <Field label="高度"><NumberInput value={selectedGeometry.box.height} min={1} onChange={(v) => editGeometry('box.height', v)} /></Field>
                    <Field label="图层"><NumberInput value={selectedGeometry.zIndex} min={0} onChange={(v) => editGeometry('zIndex', Math.round(v))} /></Field>
                    <Field label="缩放"><NumberInput value={selectedGeometry.scale} step={0.1} min={0.1} onChange={(v) => editGeometry('scale', v)} /></Field>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      checked={selectedGeometry.visible}
                      onChange={(event) => editGeometry('visible', event.target.checked)}
                    />
                    显示该层
                  </label>
                </div>
              )}
            </div>
            )}
            </div>
          </InspectorSection>
        </aside>
      </div>

      {/* 底部姿态与组合预览 */}
      <footer className="flex h-[92px] shrink-0 items-center gap-6 overflow-x-auto border-t border-line bg-panel px-5">
        <div className="shrink-0 text-xs leading-5 text-muted">
          <p className="text-ink">预览组合</p>
          <p>在左侧选择姿态，中间实时预览</p>
        </div>
        {descriptor.mode === 'layered' && (
          <>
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
          </>
        )}
        <div className="ml-auto text-right text-xs leading-5 text-muted">
          <p>
            当前姿态 {orderedPoses.length} 个 · {descriptor.mode === 'full_image' ? '完整图片模式' : '分层素材模式'}
            {nodeView.showNodesTab ? ` · 已配置 ${state.nodes.filter((node) => node.configured).length} 个节点` : ''}
          </p>
          <p data-testid="anchor-footer-info">
            {selectedPose
              ? `锚点 ${selectedPose.anchorLabel === POSE_ANCHOR_AWAITING_CALIBRATION ? '待校准' : `(${Math.round(selectedPose.anchor.x)}, ${Math.round(selectedPose.anchor.y)})`} · 切换保持逻辑位置`
              : '锚点待校准'}
          </p>
          <p>自动保存（2 秒防抖）</p>
        </div>
      </footer>

      <Modal
        open={copyImageOpen}
        title="从其他姿态复制完整图片"
        onClose={() => setCopyImageOpen(false)}
        footer={<>
          <Button onClick={() => setCopyImageOpen(false)}>取消</Button>
          <Button
            disabled={busy || !copyFromPoseId}
            data-testid="node-copy-image-submit"
            onClick={() => void submitCopyImage()}
          >
            复制为当前姿态素材
          </Button>
        </>}
      >
        <p className="text-sm leading-6 text-ink">
          目标姿态：{selectedPose?.name ?? selectedNode}（{selectedNode}）
        </p>
        <div className="mt-3">
          <p className="field-label">来源姿态（仅显示已配置图片的姿态）</p>
          <select
            className="field-input"
            data-testid="node-copy-image-from"
            value={copyFromPoseId}
            onChange={(event) => setCopyFromPoseId(event.target.value)}
          >
            {copySources.length === 0 && <option value="">没有可用的来源姿态</option>}
            {copySources.map((pose) => (
              <option key={pose.id} value={pose.id}>{pose.name}（{pose.id}）</option>
            ))}
          </select>
        </div>
        {selectedStatus?.configured ? (
          <label className="mt-3 flex items-center gap-2 text-xs text-warning">
            <input
              type="checkbox"
              checked={copyOverwrite}
              onChange={(event) => setCopyOverwrite(event.target.checked)}
            />
            当前姿态已有图片，确认覆盖（原文件会进入历史版本快照）
          </label>
        ) : (
          <p className="mt-3 text-xs leading-5 text-muted">复制后生成该姿态独立的图片文件，可分别替换或删除。</p>
        )}
      </Modal>

      <Modal
        open={copyLayerOpen}
        title="从其他姿态复制分层素材"
        onClose={() => setCopyLayerOpen(false)}
        footer={<>
          <Button onClick={() => setCopyLayerOpen(false)}>取消</Button>
          <Button
            disabled={busy || !copyLayerFromPose || !copyLayerFromSlot}
            data-testid="node-copy-layer-submit"
            onClick={() => void submitCopyLayer()}
          >
            复制为当前姿态专属素材
          </Button>
        </>}
      >
        <p className="text-sm leading-6 text-ink">
          目标：{selectedPose?.name ?? selectedNode.split('/')[0]} · {layerSlotLabel(selectedSlot)}
        </p>
        <div className="mt-3">
          <p className="field-label">来源姿态</p>
          <select
            className="field-input"
            data-testid="node-copy-layer-from"
            value={copyLayerFromPose}
            onChange={(event) => setCopyLayerFromPose(event.target.value)}
          >
            {copyLayerPoseSources.length === 0 && <option value="">没有可用的来源姿态</option>}
            {copyLayerPoseSources.map((pose) => (
              <option key={pose.id} value={pose.id}>{pose.name}（{pose.id}）</option>
            ))}
          </select>
        </div>
        <div className="mt-3">
          <p className="field-label">来源槽位</p>
          <select
            className="field-input"
            data-testid="node-copy-layer-slot"
            value={copyLayerFromSlot}
            onChange={(event) => setCopyLayerFromSlot(event.target.value)}
          >
            {state.nodes
              .filter((node) => node.poseId === copyLayerFromPose)
              .map((node) => (
                <option key={node.node} value={node.slot}>{layerSlotLabel(node.slot ?? '')}</option>
              ))}
          </select>
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-warning">
          <input
            type="checkbox"
            checked={copyLayerOverwrite}
            onChange={(event) => setCopyLayerOverwrite(event.target.checked)}
          />
          目标已有专属素材时确认覆盖（原文件会进入历史版本快照）
        </label>
      </Modal>

      <Modal
        open={deleteSharedOpen}
        title="删除人物共享素材"
        onClose={() => setDeleteSharedOpen(false)}
        footer={<>
          <Button onClick={() => setDeleteSharedOpen(false)}>取消</Button>
          <Button
            variant="danger"
            disabled={busy}
            data-testid="layer-delete-shared-confirm"
            onClick={() => void confirmDeleteShared()}
          >
            确认删除共享素材
          </Button>
        </>}
      >
        <p className="text-sm leading-6 text-ink">
          即将删除「{layerSlotLabel(selectedSlot)}」的人物共享素材，所有使用该共享素材而未做姿态专属覆盖的姿态都会失去该图层。
        </p>
      </Modal>

      <Modal
        open={exitConfirm}
        title="尚未保存的修改"
        onClose={() => setExitConfirm(false)}
        footer={
          <>
            <Button onClick={() => setExitConfirm(false)}>继续编辑</Button>
            <Button
              onClick={() => {
                if (descriptorRef.current) void saveNow(descriptorRef.current).then(() => navigate(backToLibrary));
              }}
            >
              保存并返回
            </Button>
            <Button variant="danger" onClick={() => navigate(backToLibrary)}>放弃修改</Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">当前人物素材有未保存或保存失败的修改，退出后可能丢失。</p>
      </Modal>
    </div>
  );

  /** 阶段四：几何编辑写入 poses.layerGeometry 主数据源，自动保存后由服务端反投影兼容视图。 */
  function editGeometry(
    key: 'box.x' | 'box.y' | 'box.width' | 'box.height' | 'zIndex' | 'scale' | 'visible',
    value: number | boolean,
  ): void {
    const poseId = selectedStatus?.poseId ?? selectedNode.split('/')[0];
    const slot = selectedSlot;
    editDescriptor((draft) => {
      const pose = draft.poses.find((item) => item.id === poseId);
      if (!pose?.assets.layerGeometry?.[slot]) return;
      const geometry = pose.assets.layerGeometry[slot];
      if (key === 'box.x' || key === 'box.y' || key === 'box.width' || key === 'box.height') {
        const field = key.slice(4) as 'x' | 'y' | 'width' | 'height';
        geometry.box[field] = value as number;
      } else if (key === 'visible') geometry.visible = value as boolean;
      else if (key === 'zIndex' || key === 'scale') geometry[key] = value as number;
    });
  }
}

function NodeRow({
  label,
  status,
  selected,
  onSelect,
  testId,
}: {
  node: string;
  label: string;
  status?: { configured: boolean; exists: boolean };
  selected: boolean;
  onSelect: () => void;
  testId?: string;
}) {
  const dot = !status?.configured
    ? 'bg-muted'
    : status.exists
      ? 'bg-success'
      : 'bg-danger';
  return (
    <button
      type="button"
      data-testid={testId}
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
  testId,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`h-8 rounded border px-3 text-xs ${
        active ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
