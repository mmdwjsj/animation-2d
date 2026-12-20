import {
  POSE_ANCHOR_AWAITING_CALIBRATION,
  POSE_MOUTH_VARIANTS,
  POSE_MOUTH_VARIANT_LABELS,
  POSE_USAGE_SOURCE_LABELS,
  type CharacterPose,
  type PoseManagerState,
  type PoseMouthVariant,
  type PoseUsage,
} from '@animation/shared';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import ActionMenu, { type ActionItem } from '../../components/ActionMenu';
import Button from '../../components/Button';
import InspectorSection from '../../components/InspectorSection';
import MediaSlot from '../../components/MediaSlot';
import Modal from '../../components/Modal';
import { characterAssetUrl, getErrorMessage, libraryApi } from '../../lib/api';
import {
  AnchorFields,
  EMPTY_POSE_FORM,
  PoseForm,
  anchorFromForm,
  sizeFromForm,
  type PoseFormField,
  type PoseFormState,
} from './poseForm';
import type { PoseExecute, PoseMutationResult } from './poseTypes';

type Dialog =
  | { type: 'edit' }
  | { type: 'copy' }
  | { type: 'copy-image' }
  | { type: 'remove'; usages: PoseUsage[]; blocking: boolean }
  | null;

/** 与人物编辑器一致：把图片读成 base64 后走真实上传接口。 */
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

/**
 * 「选中姿态」详情：人物编辑器里唯一的姿态编辑入口。
 * 左侧卡片只选不编辑；改名、复制、停用、图片、嘴型图、删除全部收敛到这里。
 */
export default function PoseDetailPanel({
  assetId,
  manager,
  pose,
  execute,
  onCalibrate,
  previewVariant,
  onSelectPreview,
}: {
  assetId: string;
  manager: PoseManagerState;
  pose?: CharacterPose;
  execute: PoseExecute;
  onCalibrate?: () => void;
  /** 中间大图当前展示的嘴型变体；null 表示主图。 */
  previewVariant: PoseMouthVariant | null;
  /** 点击缩略槽后把该张图切到中间大图。 */
  onSelectPreview: (variant: PoseMouthVariant | null) => void;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<PoseFormState>(EMPTY_POSE_FORM);
  const [copyFromPoseId, setCopyFromPoseId] = useState('');
  const [copyOverwrite, setCopyOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mouthInputRef = useRef<HTMLInputElement>(null);
  const mouthTargetRef = useRef<{ poseId: string; variant: PoseMouthVariant } | null>(null);

  const categories = [...manager.config.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const poses = [...manager.config.poses].sort((a, b) => a.sortOrder - b.sortOrder);
  const categoryName = (id: string): string =>
    categories.find((item) => item.id === id)?.name ?? id;

  const field: PoseFormField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const run = async (
    action: () => Promise<PoseMutationResult>,
    closeOnSuccess = true,
  ): Promise<void> => {
    setBusy(true);
    setLocalError(null);
    try {
      const ok = await execute(action);
      if (ok && closeOnSuccess) setDialog(null);
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 切换选中姿态时收起旧姿态的弹窗，避免把表单提交到新姿态上。 */
  useEffect(() => {
    setDialog(null);
    setLocalError(null);
  }, [pose?.id]);

  if (!pose) {
    return (
      <InspectorSection title="选中姿态" description="左侧点一个姿态卡片，就能在这里编辑它的全部信息。">
        <p className="rounded border border-dashed border-line px-3 py-6 text-center text-xs text-muted">
          尚未选中姿态
        </p>
      </InspectorSection>
    );
  }

  const protectedPose = manager.protectedPoseIds.includes(pose.id);
  const missingCount = manager.missing.filter((item) => item.poseId === pose.id).length;
  const mainFile = pose.assets.fullImage || '';
  const mainSize = pose.assets.fullImageSize;
  const fullMode = manager.mode === 'full_image';
  const copySources = poses.filter((item) => item.id !== pose.id && item.assets.fullImage);

  const openEdit = (): void => {
    setLocalError(null);
    setForm({
      ...EMPTY_POSE_FORM,
      name: pose.name,
      categoryId: pose.categoryId,
      description: pose.description,
      anchorX: String(pose.anchor.x),
      anchorY: String(pose.anchor.y),
      anchorLabel: pose.anchorLabel,
      width: pose.defaultSize ? String(pose.defaultSize.width) : '',
      height: pose.defaultSize ? String(pose.defaultSize.height) : '',
    });
    setDialog({ type: 'edit' });
  };

  const openCopy = (): void => {
    setLocalError(null);
    setForm({ ...EMPTY_POSE_FORM, name: '', copyAssets: true });
    setDialog({ type: 'copy' });
  };

  const openCopyImage = (): void => {
    setLocalError(null);
    setCopyFromPoseId(copySources[0]?.id ?? '');
    setCopyOverwrite(Boolean(mainFile));
    setDialog({ type: 'copy-image' });
  };

  const openUpload = (): void => {
    setLocalError(null);
    fileInputRef.current?.click();
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setLocalError(null);
    try {
      const base64 = await readAsBase64(file);
      await run(
        () => libraryApi.uploadPoseFullImage(assetId, pose.id, { filename: file.name, base64 }),
        false,
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 嘴型变体图：与该姿态主图同画布尺寸的完整人物图，只换嘴部。 */
  const openMouthUpload = (variant: PoseMouthVariant): void => {
    setLocalError(null);
    mouthTargetRef.current = { poseId: pose.id, variant };
    mouthInputRef.current?.click();
  };

  const handleMouthUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    const target = mouthTargetRef.current;
    event.target.value = '';
    mouthTargetRef.current = null;
    if (!file || !target) return;
    setBusy(true);
    setLocalError(null);
    try {
      const base64 = await readAsBase64(file);
      await run(
        () => libraryApi.uploadPoseMouthImage(assetId, target.poseId, target.variant, {
          filename: file.name,
          base64,
        }),
        false,
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openRemove = async (): Promise<void> => {
    setLocalError(null);
    setBusy(true);
    try {
      const result = await libraryApi.poseUsages(assetId, pose.id);
      setDialog({ type: 'remove', usages: result.usages, blocking: result.blocking });
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitEdit = (): void => {
    try {
      const defaultSize = sizeFromForm(form);
      void run(() =>
        libraryApi.updatePose(assetId, pose.id, {
          name: form.name.trim(),
          categoryId: form.categoryId,
          description: form.description,
          anchor: anchorFromForm(form),
          anchorLabel: form.anchorLabel.trim() || '待校准',
          ...(defaultSize ? { defaultSize } : {}),
        }),
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    }
  };

  const menuItems: ActionItem[] = [
    { key: 'edit', label: '编辑姿态信息', testId: `pose-edit-${pose.id}`, onClick: openEdit },
    { key: 'copy', label: '复制为新姿态', testId: `pose-copy-${pose.id}`, onClick: openCopy },
    ...(fullMode && copySources.length > 0
      ? [{ key: 'copy-image', label: '用其他姿态的图', testId: `pose-copy-image-${pose.id}`, onClick: openCopyImage } satisfies ActionItem]
      : []),
    {
      key: 'toggle',
      label: pose.enabled ? '停用姿态' : '启用姿态',
      hint: '停用后剧本与工作台不再选用该姿态',
      testId: `pose-toggle-${pose.id}`,
      onClick: () => void run(() => libraryApi.updatePose(assetId, pose.id, { enabled: !pose.enabled }), false),
    },
    ...(onCalibrate
      ? [{ key: 'calibrate', label: '在预览画布校准锚点', testId: `pose-anchor-calibrate-${pose.id}`, onClick: onCalibrate } satisfies ActionItem]
      : []),
    ...(fullMode && mainFile
      ? [{
          key: 'remove-image',
          label: '移除图片',
          danger: true,
          hint: '会一并清掉该姿态的嘴型图',
          testId: `pose-remove-image-${pose.id}`,
          onClick: () => void run(() => libraryApi.deletePoseFullImage(assetId, pose.id), false),
        } satisfies ActionItem]
      : []),
    {
      key: 'remove',
      label: '删除姿态',
      danger: true,
      hint: protectedPose ? '兼容保留姿态不可删除' : '删除前会检查项目引用',
      testId: `pose-remove-${pose.id}`,
      onClick: () => {
        if (protectedPose) {
          setLocalError(
            `${pose.id} 是兼容旧项目的保留姿态，不能删除（旧画布与剧本别名依赖它）；可点「停用姿态」后用「+ 新增姿态」建自己的姿态，名称、锚点与图片都能改。`,
          );
          return;
        }
        void openRemove();
      },
    },
  ];

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp,image/svg+xml,.svg"
        className="hidden"
        data-testid="pose-upload-input"
        onChange={(event) => void handleUpload(event)}
      />
      <input
        ref={mouthInputRef}
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp,image/svg+xml,.svg"
        className="hidden"
        data-testid="pose-mouth-upload-input"
        onChange={(event) => void handleMouthUpload(event)}
      />

      <InspectorSection
        title="选中姿态"
        description="左侧只用来选姿态，改名、停用、图片与删除都在这里。"
        right={<ActionMenu items={menuItems} testId="pose-detail-more" disabled={busy} />}
        testId="pose-detail"
      >
        <div className="mb-3 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={pose.name}>{pose.name}</span>
          <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${pose.enabled ? 'bg-elevated text-success' : 'bg-page text-muted'}`}>
            {pose.enabled ? '启用' : '停用'}
          </span>
        </div>
        <div className="space-y-1 text-xs leading-5 text-muted">
          <p>ID：{pose.id} · 类别：{categoryName(pose.categoryId)}</p>
          <p data-testid={`pose-anchor-${pose.id}`}>
            锚点 ({Math.round(pose.anchor.x)}, {Math.round(pose.anchor.y)}) · {pose.anchorLabel}
          </p>
          {pose.anchorLabel === POSE_ANCHOR_AWAITING_CALIBRATION && (
            <p className="text-warning" data-testid={`pose-anchor-pending-${pose.id}`}>锚点待校准 · 用「更多操作 → 在预览画布校准锚点」</p>
          )}
          <p className={missingCount > 0 ? 'text-warning' : 'text-success'}>
            {missingCount > 0 ? `素材缺失 ${missingCount} 项` : '素材已配置'}
          </p>
        </div>

        {fullMode ? (
          <>
            <div className="mt-4">
              <MediaSlot
                title="完整图片"
                src={mainFile ? characterAssetUrl(assetId, mainFile) : null}
                hint={mainSize ? `主图 ${mainSize.width}×${mainSize.height} · 嘴型图必须同尺寸` : '支持 PNG / JPG / WebP / SVG'}
                badge={
                  <span className={`shrink-0 text-[10px] ${mainFile ? 'text-success' : 'text-warning'}`}>
                    {mainFile ? '已配置' : '待上传'}
                  </span>
                }
                size="lg"
                actionLabel={mainFile ? '替换图片' : '上传图片'}
                actionTestId={`pose-upload-${pose.id}`}
                onAction={openUpload}
                selected={previewVariant === null}
                onClick={mainFile ? () => onSelectPreview(null) : openUpload}
                disabled={busy}
                testId={`pose-detail-image-${pose.id}`}
                extra={
                  <ActionMenu
                    label="⋯"
                    disabled={busy}
                    testId={`pose-detail-image-more-${pose.id}`}
                    items={[
                      ...(copySources.length > 0
                        ? [{ key: 'copy-image', label: '用其他姿态的图', onClick: openCopyImage } satisfies ActionItem]
                        : []),
                      ...(mainFile
                        ? [{
                            key: 'remove-image',
                            label: '移除图片',
                            danger: true,
                            hint: '会一并清掉该姿态的嘴型图',
                            testId: `pose-remove-image-${pose.id}-alt`,
                            onClick: () => void run(() => libraryApi.deletePoseFullImage(assetId, pose.id), false),
                          } satisfies ActionItem]
                        : []),
                    ]}
                  />
                }
              />
            </div>

            <div className="mt-4">
              <div className="mb-2 flex items-center gap-2">
                <p className="section-title">嘴型图</p>
                <span className="text-[11px] text-muted">说话时逐帧切换</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {POSE_MOUTH_VARIANTS.map((variant) => {
                  const file = pose.assets.mouthImages?.[variant] ?? '';
                  return (
                    <MediaSlot
                      key={variant}
                      title={POSE_MOUTH_VARIANT_LABELS[variant]}
                      src={file ? characterAssetUrl(assetId, file) : null}
                      size="sm"
                      actionLabel={file ? '替换' : '上传'}
                      actionTestId={`pose-mouth-upload-${pose.id}-${variant}`}
                      onAction={() => openMouthUpload(variant)}
                      selected={previewVariant === variant}
                      onClick={file ? () => onSelectPreview(variant) : () => openMouthUpload(variant)}
                      disabled={busy || !mainFile}
                      testId={`pose-mouth-${pose.id}-${variant}`}
                      extra={file ? (
                        <ActionMenu
                          label="⋯"
                          disabled={busy}
                          testId={`pose-mouth-more-${pose.id}-${variant}`}
                          items={[{
                            key: 'remove',
                            label: '移除图片',
                            danger: true,
                            testId: `pose-mouth-delete-${pose.id}-${variant}`,
                            onClick: () => void run(
                              () => libraryApi.deletePoseMouthImage(assetId, pose.id, variant),
                              false,
                            ),
                          }]}
                        />
                      ) : undefined}
                    />
                  );
                })}
              </div>
              <p className="mt-2 text-[11px] leading-4 text-muted">
                三张都是与主图同尺寸的整图，只换嘴部；未配置的嘴型沿用主图。切换时只换图片不改位置，人物不会漂移、嘴也不会对歪。点击任一缩略图即可在中间大图查看该张。
              </p>
            </div>
          </>
        ) : (
          <div className="mt-4 rounded border border-dashed border-line px-3 py-4 text-xs leading-5 text-muted">
            当前是分层素材模式，需要在左侧「高级：旧版素材节点」页签逐层上传；该页签默认隐藏，到设置页打开「显示素材管理（V1.0）」开关即可。
          </div>
        )}

        {localError && (
          <div className="mt-3 rounded border border-danger px-2.5 py-2 text-[11px] leading-4 text-danger" data-testid="pose-detail-error">
            {localError}
          </div>
        )}
      </InspectorSection>

      <Modal
        open={dialog?.type === 'edit'}
        title={`编辑姿态信息：${pose.name}`}
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy || !form.name.trim()} data-testid="pose-edit-submit" onClick={submitEdit}>保存修改</Button>
        </>}
      >
        <PoseForm form={form} categories={categories} field={field} prefix="edit" hideId />
        <AnchorFields form={form} field={field} showSize />
      </Modal>

      <Modal
        open={dialog?.type === 'copy'}
        title={`复制为新姿态：${pose.name}`}
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy} data-testid="pose-copy-submit" onClick={() => {
            void run(() => libraryApi.copyPose(assetId, pose.id, {
              ...(form.name.trim() ? { name: form.name.trim() } : {}),
              ...(form.id.trim() ? { id: form.id.trim() } : {}),
              copyAssets: form.copyAssets,
            }));
          }}>复制</Button>
        </>}
      >
        <div>
          <p className="field-label">新姿态名称（留空自动命名）</p>
          <input className="field-input" data-testid="pose-copy-name" value={form.name} onChange={(event) => field('name', event.target.value)} />
        </div>
        <div className="mt-3">
          <p className="field-label">新姿态 ID（留空自动生成）</p>
          <input className="field-input" data-testid="pose-copy-id" value={form.id} onChange={(event) => field('id', event.target.value)} />
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-ink">
          <input type="checkbox" checked={form.copyAssets} onChange={(event) => field('copyAssets', event.target.checked)} />
          同时复制素材引用（之后可独立替换，不影响源姿态）
        </label>
      </Modal>

      <Modal
        open={dialog?.type === 'copy-image'}
        title="用其他姿态的图"
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button
            disabled={busy || !copyFromPoseId}
            data-testid="pose-copy-image-submit"
            onClick={() => {
              void run(() => libraryApi.copyPoseFullImage(assetId, pose.id, {
                fromPoseId: copyFromPoseId,
                overwrite: copyOverwrite,
              }));
            }}
          >
            复制为当前姿态图片
          </Button>
        </>}
      >
        <p className="text-sm leading-6 text-ink">目标姿态：{pose.name}（{pose.id}）</p>
        <div className="mt-3">
          <p className="field-label">来源姿态（仅显示已配置图片的姿态）</p>
          <select className="field-input" data-testid="pose-copy-image-from" value={copyFromPoseId} onChange={(event) => setCopyFromPoseId(event.target.value)}>
            {copySources.length === 0 && <option value="">没有可用的来源姿态</option>}
            {copySources.map((item) => <option key={item.id} value={item.id}>{item.name}（{item.id}）</option>)}
          </select>
        </div>
        {mainFile ? (
          <label className="mt-3 flex items-center gap-2 text-xs text-warning">
            <input type="checkbox" checked={copyOverwrite} onChange={(event) => setCopyOverwrite(event.target.checked)} />
            当前姿态已有图片，确认覆盖（原文件会进入历史版本快照）
          </label>
        ) : (
          <p className="mt-3 text-xs leading-5 text-muted">复制后生成该姿态独立的图片文件，可分别替换或删除。</p>
        )}
      </Modal>

      <Modal
        open={dialog?.type === 'remove'}
        title="删除姿态"
        onClose={() => setDialog(null)}
        footer={<>
          <Button data-testid="pose-remove-cancel" onClick={() => setDialog(null)}>取消</Button>
          {dialog?.type === 'remove' && !dialog.blocking && (
            <Button
              variant="danger"
              disabled={busy}
              data-testid="pose-remove-confirm"
              onClick={() => {
                if (dialog?.type !== 'remove') return;
                const confirmed = dialog.usages.length > 0;
                void run(() => libraryApi.removePose(assetId, pose.id, confirmed));
              }}
            >
              {dialog.usages.length > 0 ? '确认删除并替换引用' : '确认删除'}
            </Button>
          )}
        </>}
      >
        {dialog?.type === 'remove' && (
          <>
            <p className="text-sm leading-6 text-ink">确定删除姿态「{pose.name}」（{pose.id}）吗？</p>
            {dialog.blocking ? (
              <p className="mt-2 text-sm leading-6 text-danger" data-testid="pose-remove-blocking">
                该姿态仍被剧本草稿或时间轴引用，必须先替换这些引用才能删除：
                {dialog.usages.filter((item) => item.source !== 'instance').map((item) => ` ${item.projectName} ${item.detail}`).join('；')}
              </p>
            ) : dialog.usages.length > 0 ? (
              <div className="mt-2 text-xs leading-6 text-warning" data-testid="pose-remove-usages">
                <p>该姿态被 {dialog.usages.length} 个项目实例引用，确认后引用将替换为默认姿态：</p>
                {dialog.usages.map((item, index) => (
                  <p key={`${item.projectId}-${index}`}>{POSE_USAGE_SOURCE_LABELS[item.source]} · {item.projectName} · {item.detail}</p>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted" data-testid="pose-remove-usages">未发现项目引用，可安全删除。</p>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
