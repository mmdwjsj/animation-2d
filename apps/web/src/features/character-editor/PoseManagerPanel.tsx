import type { PoseManagerState } from '@animation/shared';
import { useState } from 'react';
import Button from '../../components/Button';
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

type Dialog = { type: 'create' } | { type: 'category' } | null;

/**
 * V1.2.1 姿态管理（PRD 6.5.3 / 6.5.8）——纯选择器。
 * 卡片只负责「选中哪一个姿态」与排序；所有编辑动作都在右侧「选中姿态」详情里完成。
 */
export default function PoseManagerPanel({
  assetId,
  manager,
  execute,
  selectedPoseId,
  onSelectPose,
}: {
  assetId: string;
  manager: PoseManagerState;
  execute: PoseExecute;
  selectedPoseId: string;
  onSelectPose: (poseId: string) => void;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<PoseFormState>(EMPTY_POSE_FORM);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const { config, missing } = manager;
  const categories = [...config.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const poses = [...config.poses].sort((a, b) => a.sortOrder - b.sortOrder);
  const categoryName = (id: string): string =>
    categories.find((item) => item.id === id)?.name ?? id;

  const field: PoseFormField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const run = async (
    action: () => Promise<PoseMutationResult>,
    closeOnSuccess = true,
    onSuccess?: () => void,
  ): Promise<void> => {
    setBusy(true);
    setLocalError(null);
    try {
      const ok = await execute(action);
      if (ok) {
        onSuccess?.();
        if (closeOnSuccess) setDialog(null);
      }
    } catch (cause) {
      setLocalError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openCreate = (): void => {
    setLocalError(null);
    setForm({ ...EMPTY_POSE_FORM, categoryId: categories[0]?.id ?? 'standing' });
    setDialog({ type: 'create' });
  };

  const openCategory = (): void => {
    setLocalError(null);
    setForm(EMPTY_POSE_FORM);
    setDialog({ type: 'category' });
  };

  const submitCreate = (): void => {
    try {
      const defaultSize = sizeFromForm(form);
      void run(() =>
        libraryApi.addPose(assetId, {
          name: form.name.trim(),
          ...(form.id.trim() ? { id: form.id.trim() } : {}),
          categoryId: form.categoryId,
          description: form.description,
          anchor: anchorFromForm(form),
          anchorLabel: form.anchorLabel.trim() || '待校准',
          ...(defaultSize ? { defaultSize } : {}),
          ...(form.copyFrom ? { copyFrom: form.copyFrom } : {}),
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

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="pose-manager">
      <div className="border-b border-line px-3 py-3">
        <p className="section-title">姿态管理</p>
        <p className="mt-1 text-xs leading-5 text-muted">
          点击姿态卡片选中，编辑都在右侧「选中姿态」里完成。
        </p>
        <p className="mt-1 text-[11px] text-muted" data-testid="pose-limit-hint">
          姿态 {poses.length}/{manager.poseLimit} · 类别 {categories.length}/{manager.categoryLimit}
        </p>
        <div className="mt-2 flex gap-1.5">
          <Button className="flex-1 text-xs" disabled={busy} onClick={openCreate} data-testid="pose-add-open">+ 新增姿态</Button>
          <Button className="text-xs" disabled={busy} onClick={openCategory} data-testid="pose-category-add-open">类别管理</Button>
        </div>
        <div className="mt-3">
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
        {poses.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted">还没有姿态，点上方「+ 新增姿态」开始。</p>
        )}
        {poses.map((pose, index) => {
          const missingCount = missing.filter((item) => item.poseId === pose.id).length;
          const selected = selectedPoseId === pose.id;
          const thumb = pose.assets.fullImage
            ? characterAssetUrl(assetId, pose.assets.fullImage)
            : null;
          return (
            <div
              key={pose.id}
              role="button"
              tabIndex={0}
              data-testid={`pose-row-${pose.id}`}
              aria-pressed={selected}
              onClick={() => onSelectPose(pose.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelectPose(pose.id);
                }
              }}
              className={`mb-1.5 flex cursor-pointer gap-2 rounded border px-2 py-2 ${
                selected ? 'border-accent bg-subtle' : 'border-line bg-panel hover:border-accent/60'
              }`}
            >
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-line bg-page">
                {thumb ? (
                  <img src={thumb} alt="" draggable={false} className="h-full w-full object-contain" />
                ) : (
                  <span className="px-1 text-center text-[10px] leading-3 text-muted">
                    {manager.mode === 'layered' ? '分层' : '无图'}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-xs text-ink" title={pose.name}>{pose.name}</span>
                  <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] ${pose.enabled ? 'bg-elevated text-success' : 'bg-page text-muted'}`}>
                    {pose.enabled ? '启用' : '停用'}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-muted" title={`${pose.id} · ${categoryName(pose.categoryId)}`}>
                  {pose.id} · {categoryName(pose.categoryId)}
                </p>
                <p className={`mt-0.5 text-[11px] ${missingCount > 0 ? 'text-warning' : 'text-success'}`}>
                  {missingCount > 0 ? `素材缺失 ${missingCount} 项` : '素材已配置'}
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-0.5">
                <button
                  type="button"
                  data-testid={`pose-up-${pose.id}`}
                  disabled={busy || index === 0}
                  title="上移"
                  onClick={(event) => { event.stopPropagation(); move(index, -1); }}
                  className="h-5 w-5 rounded border border-line text-[10px] text-muted hover:text-ink disabled:opacity-30"
                >↑</button>
                <button
                  type="button"
                  data-testid={`pose-down-${pose.id}`}
                  disabled={busy || index === poses.length - 1}
                  title="下移"
                  onClick={(event) => { event.stopPropagation(); move(index, 1); }}
                  className="h-5 w-5 rounded border border-line text-[10px] text-muted hover:text-ink disabled:opacity-30"
                >↓</button>
              </div>
            </div>
          );
        })}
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
        open={dialog?.type === 'category'}
        title="姿态类别管理"
        onClose={() => setDialog(null)}
        footer={<Button onClick={() => setDialog(null)}>完成</Button>}
        widthClass="w-[480px]"
      >
        <div className="space-y-1">
          {categories.map((category) => (
            <div key={category.id} className="flex items-center gap-2 rounded border border-line px-3 py-2 text-xs" data-testid={`pose-category-${category.id}`}>
              <span className="min-w-0 flex-1 truncate text-ink">{category.name}（{category.id}）</span>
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
        <div className="mt-4 border-t border-line pt-4">
          <p className="section-title">新增自定义类别</p>
          <div className="mt-2">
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
          <Button
            className="mt-3 w-full"
            disabled={busy || !form.name.trim() || !form.id.trim()}
            data-testid="pose-category-submit"
            onClick={() => {
              void run(
                () => libraryApi.addPoseCategory(assetId, {
                  id: form.id.trim(),
                  name: form.name.trim(),
                  description: form.description,
                }),
                false,
                () => setForm(EMPTY_POSE_FORM),
              );
            }}
          >
            创建类别
          </Button>
          <p className="mt-2 text-xs text-muted">六大默认类别不可覆盖或删除。</p>
        </div>
      </Modal>
    </div>
  );
}
