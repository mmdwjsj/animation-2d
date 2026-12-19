import {
  POSE_ANCHOR_AWAITING_CALIBRATION,
  POSE_MOUTH_VARIANTS,
  POSE_MOUTH_VARIANT_LABELS,
  POSE_USAGE_SOURCE_LABELS,
  type CharacterEditorState,
  type CharacterPose,
  type PoseManagerState,
  type PoseMouthVariant,
  type PoseUsage,
} from '@animation/shared';
import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { getErrorMessage, libraryApi } from '../../lib/api';

type MutationResult = { editor: CharacterEditorState; manager: PoseManagerState };
type Execute = (action: () => Promise<MutationResult>) => Promise<boolean>;

type Dialog =
  | { type: 'create' }
  | { type: 'edit'; poseId: string }
  | { type: 'copy'; poseId: string }
  | { type: 'category' }
  | { type: 'remove'; poseId: string; usages: PoseUsage[]; blocking: boolean }
  | null;

type FormState = {
  name: string;
  id: string;
  categoryId: string;
  description: string;
  anchorX: string;
  anchorY: string;
  anchorLabel: string;
  width: string;
  height: string;
  copyFrom: string;
  copyAssets: boolean;
};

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

const EMPTY_FORM: FormState = {
  name: '',
  id: '',
  categoryId: '',
  description: '',
  anchorX: '180',
  anchorY: '600',
  anchorLabel: '',
  width: '',
  height: '',
  copyFrom: '',
  copyAssets: true,
};

/**
 * V1.2.1 阶段二：人物姿态管理器（PRD 6.5.3 / 6.5.8）。
 * 所有操作走真实 API 并落盘，父组件负责先把编辑器的防抖保存刷掉再执行。
 */
export default function PoseManagerPanel({
  assetId,
  manager,
  execute,
}: {
  assetId: string;
  manager: PoseManagerState;
  execute: Execute;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadPoseIdRef = useRef<string>('');
  const mouthInputRef = useRef<HTMLInputElement>(null);
  const mouthTargetRef = useRef<{ poseId: string; variant: PoseMouthVariant } | null>(null);

  const { config, missing } = manager;
  const categories = [...config.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const poses = [...config.poses].sort((a, b) => a.sortOrder - b.sortOrder);
  const categoryName = (id: string): string =>
    categories.find((item) => item.id === id)?.name ?? id;

  const field = (key: keyof FormState, value: string | boolean): void => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const run = async (action: () => Promise<MutationResult>, closeOnSuccess = true): Promise<void> => {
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

  const openCreate = (): void => {
    setLocalError(null);
    setForm({ ...EMPTY_FORM, categoryId: categories[0]?.id ?? 'standing' });
    setDialog({ type: 'create' });
  };

  const openEdit = (pose: CharacterPose): void => {
    setLocalError(null);
    setForm({
      ...EMPTY_FORM,
      name: pose.name,
      categoryId: pose.categoryId,
      description: pose.description,
      anchorX: String(pose.anchor.x),
      anchorY: String(pose.anchor.y),
      anchorLabel: pose.anchorLabel,
      width: pose.defaultSize ? String(pose.defaultSize.width) : '',
      height: pose.defaultSize ? String(pose.defaultSize.height) : '',
    });
    setDialog({ type: 'edit', poseId: pose.id });
  };

  const openCopy = (poseId: string): void => {
    setLocalError(null);
    setForm({ ...EMPTY_FORM, name: '', copyAssets: true });
    setDialog({ type: 'copy', poseId });
  };

  /** 完整图片模式：直接在姿态管理里上传 / 替换图片，不依赖已隐藏的素材节点视图。 */
  const openUpload = (poseId: string): void => {
    setLocalError(null);
    uploadPoseIdRef.current = poseId;
    fileInputRef.current?.click();
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    const poseId = uploadPoseIdRef.current;
    event.target.value = '';
    if (!file || !poseId) return;
    setBusy(true);
    setLocalError(null);
    try {
      const base64 = await readAsBase64(file);
      await run(
        () => libraryApi.uploadPoseFullImage(assetId, poseId, { filename: file.name, base64 }),
        false,
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 嘴型变体图：与该姿态主图同画布尺寸的完整人物图，只换嘴部。 */
  const openMouthUpload = (poseId: string, variant: PoseMouthVariant): void => {
    setLocalError(null);
    mouthTargetRef.current = { poseId, variant };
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

  const openRemove = async (poseId: string): Promise<void> => {
    setLocalError(null);
    setBusy(true);
    try {
      const result = await libraryApi.poseUsages(assetId, poseId);
      setDialog({ type: 'remove', poseId, usages: result.usages, blocking: result.blocking });
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const sizeFromForm = (): { width: number; height: number } | undefined => {
    const width = Number(form.width);
    const height = Number(form.height);
    if (!form.width && !form.height) return undefined;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('默认尺寸必须填写正数。');
    }
    return { width, height };
  };

  const anchorFromForm = (): { x: number; y: number } => {
    const x = Number(form.anchorX);
    const y = Number(form.anchorY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('锚点坐标必须是数字。');
    return { x, y };
  };

  const submitCreate = (): void => {
    try {
      const defaultSize = sizeFromForm();
      void run(() =>
        libraryApi.addPose(assetId, {
          name: form.name.trim(),
          ...(form.id.trim() ? { id: form.id.trim() } : {}),
          categoryId: form.categoryId,
          description: form.description,
          anchor: anchorFromForm(),
          anchorLabel: form.anchorLabel.trim() || '待校准',
          ...(defaultSize ? { defaultSize } : {}),
          ...(form.copyFrom ? { copyFrom: form.copyFrom } : {}),
        }),
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    }
  };

  const submitEdit = (poseId: string): void => {
    try {
      const defaultSize = sizeFromForm();
      void run(() =>
        libraryApi.updatePose(assetId, poseId, {
          name: form.name.trim(),
          categoryId: form.categoryId,
          description: form.description,
          anchor: anchorFromForm(),
          anchorLabel: form.anchorLabel.trim() || '待校准',
          ...(defaultSize ? { defaultSize } : {}),
        }),
      );
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    }
  };

  const move = (index: number, direction: -1 | 1): void => {
    const target = index + direction;
    if (target < 0 || target >= poses.length) return;
    const ids = poses.map((pose) => pose.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void run(() => libraryApi.reorderPoses(assetId, { orderedIds: ids }), false);
  };

  const dialogPose = dialog && 'poseId' in dialog
    ? poses.find((pose) => pose.id === dialog.poseId)
    : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="pose-manager">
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
      <div className="border-b border-line px-3 py-3">
        <p className="section-title">姿态管理</p>
        <p className="mt-1 text-xs leading-5 text-muted" data-testid="pose-limit-hint">
          姿态 {poses.length}/{manager.poseLimit} · 类别 {categories.length}/{manager.categoryLimit}
          （仅技术安全上限，可自由扩展）
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button className="text-xs" disabled={busy} onClick={openCreate} data-testid="pose-add-open">+ 新增姿态</Button>
          <Button className="text-xs" disabled={busy} onClick={() => { setLocalError(null); setForm(EMPTY_FORM); setDialog({ type: 'category' }); }} data-testid="pose-category-add-open">
            + 自定义类别
          </Button>
        </div>
        {manager.mode === 'layered' && (
          <p className="mt-2 text-[11px] leading-4 text-muted">
            分层素材需在「素材节点」页签逐层上传；页签隐藏时到设置页打开「显示素材管理（V1.0）」开关。
          </p>
        )}
        <div className="mt-2">
          <p className="field-label">默认姿态（剧本未指定时使用）</p>
          <select
            className="field-input"
            data-testid="pose-default-select"
            value={config.defaultPoseId ?? ''}
            onChange={(event) => {
              // 立即取值：execute 会先 await flush，延迟读取 event.target.value 可能已过期。
              const poseId = event.target.value || null;
              void run(() => libraryApi.setDefaultPose(assetId, { poseId }), false);
            }}
          >
            <option value="">自动：第一个可用姿态</option>
            {poses.map((pose) => <option key={pose.id} value={pose.id}>{pose.name}</option>)}
          </select>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {poses.map((pose, index) => {
          const missingItems = missing.filter((item) => item.poseId === pose.id);
          const protectedPose = manager.protectedPoseIds.includes(pose.id);
          return (
            <div
              key={pose.id}
              className="mb-1.5 rounded border border-line bg-subtle px-2 py-2"
              data-testid={`pose-row-${pose.id}`}
            >
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-xs text-ink" title={pose.name}>{pose.name}</span>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${pose.enabled ? 'bg-elevated text-success' : 'bg-page text-muted'}`}>
                  {pose.enabled ? '启用' : '停用'}
                </span>
              </div>
              <p className="mt-1 truncate text-[11px] text-muted" title={`${pose.id} · ${categoryName(pose.categoryId)}`}>
                {pose.id} · {categoryName(pose.categoryId)}
              </p>
              <p className={`mt-0.5 text-[11px] ${missingItems.length > 0 ? 'text-warning' : 'text-success'}`}>
                {missingItems.length > 0
                  ? `素材缺失 ${missingItems.length} 项：${missingItems.slice(0, 2).map((item) => item.node).join('、')}${missingItems.length > 2 ? '…' : ''}`
                  : '素材已配置'}
              </p>
              <p className="mt-0.5 text-[11px] text-muted" data-testid={`pose-anchor-${pose.id}`}>
                锚点 ({Math.round(pose.anchor.x)}, {Math.round(pose.anchor.y)}) · {pose.anchorLabel}
              </p>
              {pose.anchorLabel === POSE_ANCHOR_AWAITING_CALIBRATION && (
                <p className="text-[11px] text-warning" data-testid={`pose-anchor-pending-${pose.id}`}>
                  锚点待校准 · 在预览画布点击可校准
                </p>
              )}
              <div className="mt-1.5 flex flex-wrap gap-1">
                <TinyButton testId={`pose-up-${pose.id}`} disabled={busy || index === 0} onClick={() => move(index, -1)}>↑</TinyButton>
                <TinyButton testId={`pose-down-${pose.id}`} disabled={busy || index === poses.length - 1} onClick={() => move(index, 1)}>↓</TinyButton>
                <TinyButton testId={`pose-edit-${pose.id}`} disabled={busy} onClick={() => openEdit(pose)}>编辑</TinyButton>
                <TinyButton testId={`pose-copy-${pose.id}`} disabled={busy} onClick={() => openCopy(pose.id)}>复制</TinyButton>
                <TinyButton testId={`pose-toggle-${pose.id}`} disabled={busy} onClick={() => void run(() => libraryApi.updatePose(assetId, pose.id, { enabled: !pose.enabled }), false)}>
                  {pose.enabled ? '停用' : '启用'}
                </TinyButton>
                {manager.mode === 'full_image' && (
                  <TinyButton testId={`pose-upload-${pose.id}`} disabled={busy} onClick={() => openUpload(pose.id)}>
                    {pose.assets.fullImage ? '替换图片' : '上传图片'}
                  </TinyButton>
                )}
                {manager.mode === 'full_image' && pose.assets.fullImage && (
                  <TinyButton
                    testId={`pose-remove-image-${pose.id}`}
                    disabled={busy}
                    onClick={() => void run(() => libraryApi.deletePoseFullImage(assetId, pose.id), false)}
                  >
                    删除图片
                  </TinyButton>
                )}
                {manager.mode === 'full_image' && pose.assets.fullImage && (
                  <div className="mt-1.5 border-t border-line pt-1.5" data-testid={`pose-mouth-${pose.id}`}>
                    <p className="text-[11px] text-muted">
                      嘴型图（与主图同尺寸 {pose.assets.fullImageSize ? `${pose.assets.fullImageSize.width}×${pose.assets.fullImageSize.height}` : ''}，切换时人物不位移）
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {POSE_MOUTH_VARIANTS.map((variant) => {
                        const configured = Boolean(pose.assets.mouthImages?.[variant]);
                        return (
                          <span key={variant} className="inline-flex items-center gap-0.5">
                            <TinyButton
                              testId={`pose-mouth-upload-${pose.id}-${variant}`}
                              disabled={busy}
                              onClick={() => openMouthUpload(pose.id, variant)}
                            >
                              {POSE_MOUTH_VARIANT_LABELS[variant]}{configured ? ' ✓' : ' +'}
                            </TinyButton>
                            {configured && (
                              <button
                                type="button"
                                className="h-6 px-1 text-[11px] text-danger hover:underline disabled:opacity-40"
                                data-testid={`pose-mouth-delete-${pose.id}-${variant}`}
                                disabled={busy}
                                onClick={() => void run(
                                  () => libraryApi.deletePoseMouthImage(assetId, pose.id, variant),
                                  false,
                                )}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
                <TinyButton
                  testId={`pose-remove-${pose.id}`}
                  disabled={busy}
                  onClick={() => {
                    if (protectedPose) {
                      setLocalError(
                        `${pose.id} 是兼容旧项目的保留姿态，不能删除（旧画布与剧本别名依赖它）；可点「停用」后用「+ 新增姿态」建自己的姿态，名称、锚点与图片都能改。`,
                      );
                      return;
                    }
                    void openRemove(pose.id);
                  }}
                >
                  删除
                </TinyButton>
              </div>
            </div>
          );
        })}

        <div className="mt-3 border-t border-line pt-2">
          <p className="section-title">姿态类别</p>
          {categories.map((category) => (
            <div key={category.id} className="mt-1 flex items-center gap-2 px-1 text-[11px]" data-testid={`pose-category-${category.id}`}>
              <span className="min-w-0 flex-1 truncate text-muted">{category.name}（{category.id}）</span>
              <span className={category.builtin ? 'text-muted' : 'text-accent'}>{category.builtin ? '默认' : '自定义'}</span>
              {!category.builtin && (
                <button
                  type="button"
                  className="text-danger hover:underline"
                  data-testid={`pose-category-remove-${category.id}`}
                  disabled={busy}
                  onClick={() => void run(() => libraryApi.removePoseCategory(assetId, category.id), false)}
                >
                  删除
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {localError && (
        <div className="border-t border-danger px-3 py-2 text-[11px] leading-4 text-danger" data-testid="pose-local-error">
          {localError}
        </div>
      )}

      <Modal
        open={dialog?.type === 'create'}
        title="新增姿态"
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy || !form.name.trim()} data-testid="pose-create-submit" onClick={submitCreate}>创建姿态</Button>
        </>}
      >
        <PoseForm form={form} categories={categories} field={field} prefix="create" />
        <div className="mt-3">
          <p className="field-label">复制素材引用（可选）</p>
          <select className="field-input" data-testid="pose-create-copyfrom" value={form.copyFrom} onChange={(event) => field('copyFrom', event.target.value)}>
            <option value="">不复制，创建空白姿态</option>
            {poses.map((pose) => <option key={pose.id} value={pose.id}>{pose.name}（{pose.id}）</option>)}
          </select>
        </div>
        <AnchorFields form={form} field={field} />
      </Modal>

      <Modal
        open={dialog?.type === 'edit'}
        title={`编辑姿态：${dialogPose?.name ?? ''}`}
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy || !form.name.trim()} data-testid="pose-edit-submit" onClick={() => { if (dialog?.type === 'edit') submitEdit(dialog.poseId); }}>保存修改</Button>
        </>}
      >
        <PoseForm form={form} categories={categories} field={field} prefix="edit" hideId />
        <AnchorFields form={form} field={field} />
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div>
            <p className="field-label">默认宽度</p>
            <input className="field-input" type="number" data-testid="pose-edit-width" value={form.width} onChange={(event) => field('width', event.target.value)} />
          </div>
          <div>
            <p className="field-label">默认高度</p>
            <input className="field-input" type="number" data-testid="pose-edit-height" value={form.height} onChange={(event) => field('height', event.target.value)} />
          </div>
        </div>
      </Modal>

      <Modal
        open={dialog?.type === 'copy'}
        title={`复制姿态：${dialogPose?.name ?? ''}`}
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy} data-testid="pose-copy-submit" onClick={() => {
            if (dialog?.type !== 'copy') return;
            void run(() => libraryApi.copyPose(assetId, dialog.poseId, {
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
        open={dialog?.type === 'category'}
        title="新增自定义姿态类别"
        onClose={() => setDialog(null)}
        footer={<>
          <Button onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy || !form.name.trim() || !form.id.trim()} data-testid="pose-category-submit" onClick={() => {
            void run(() => libraryApi.addPoseCategory(assetId, {
              id: form.id.trim(),
              name: form.name.trim(),
              description: form.description,
            }));
          }}>创建类别</Button>
        </>}
      >
        <div>
          <p className="field-label">类别 ID（字母/数字/下划线/连字符）</p>
          <input className="field-input" data-testid="pose-category-id" value={form.id} onChange={(event) => field('id', event.target.value)} />
        </div>
        <div className="mt-3">
          <p className="field-label">类别名称</p>
          <input className="field-input" data-testid="pose-category-name" value={form.name} onChange={(event) => field('name', event.target.value)} />
        </div>
        <div className="mt-3">
          <p className="field-label">描述（可选）</p>
          <input className="field-input" value={form.description} onChange={(event) => field('description', event.target.value)} />
        </div>
        <p className="mt-2 text-xs text-muted">六大默认类别不可覆盖或删除。</p>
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
                void run(() => libraryApi.removePose(assetId, dialog.poseId, confirmed));
              }}
            >
              {dialog.usages.length > 0 ? '确认删除并替换引用' : '确认删除'}
            </Button>
          )}
        </>}
      >
        {dialog?.type === 'remove' && (
          <>
            <p className="text-sm leading-6 text-ink">
              确定删除姿态「{dialogPose?.name ?? dialog.poseId}」（{dialog.poseId}）吗？
            </p>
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
    </div>
  );
}

function PoseForm({
  form,
  categories,
  field,
  prefix,
  hideId = false,
}: {
  form: FormState;
  categories: { id: string; name: string }[];
  field: (key: keyof FormState, value: string | boolean) => void;
  prefix: string;
  hideId?: boolean;
}) {
  return (
    <>
      <div>
        <p className="field-label">姿态名称</p>
        <input className="field-input" data-testid={`pose-${prefix}-name`} value={form.name} onChange={(event) => field('name', event.target.value)} />
      </div>
      {!hideId && (
        <div className="mt-3">
          <p className="field-label">姿态 ID（留空自动生成）</p>
          <input className="field-input" data-testid={`pose-${prefix}-id`} value={form.id} onChange={(event) => field('id', event.target.value)} />
        </div>
      )}
      <div className="mt-3">
        <p className="field-label">姿态类别</p>
        <select className="field-input" data-testid={`pose-${prefix}-category`} value={form.categoryId} onChange={(event) => field('categoryId', event.target.value)}>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.name}（{category.id}）</option>)}
        </select>
      </div>
      <div className="mt-3">
        <p className="field-label">描述（可选）</p>
        <input className="field-input" value={form.description} onChange={(event) => field('description', event.target.value)} />
      </div>
    </>
  );
}

function AnchorFields({
  form,
  field,
}: {
  form: FormState;
  field: (key: keyof FormState, value: string | boolean) => void;
}) {
  return (
    <div className="mt-3 grid grid-cols-3 gap-2">
      <div>
        <p className="field-label">锚点 X</p>
        <input className="field-input" type="number" data-testid="pose-anchor-x" value={form.anchorX} onChange={(event) => field('anchorX', event.target.value)} />
      </div>
      <div>
        <p className="field-label">锚点 Y</p>
        <input className="field-input" type="number" data-testid="pose-anchor-y" value={form.anchorY} onChange={(event) => field('anchorY', event.target.value)} />
      </div>
      <div>
        <p className="field-label">锚点说明</p>
        <input className="field-input" data-testid="pose-anchor-label" value={form.anchorLabel} onChange={(event) => field('anchorLabel', event.target.value)} />
      </div>
    </div>
  );
}

function TinyButton({
  testId,
  disabled,
  onClick,
  children,
}: {
  testId: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="h-6 rounded border border-line px-1.5 text-[11px] text-muted hover:text-ink disabled:opacity-40"
    >
      {children}
    </button>
  );
}
