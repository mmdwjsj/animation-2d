import { useState } from 'react';
import {
  INTERACTION_Z_RELATION_LABELS,
  INTERACTION_Z_RELATIONS,
  OBJECT_ANCHOR_ROLE_LABELS,
  OBJECT_ANCHOR_ROLES,
  type CharacterMode,
  type InteractionAdaptation,
  type InteractionZRelation,
  type ObjectAnchorRole,
  type SemanticAction,
} from '@animation/shared';
import ConfirmDialog from '../../components/ConfirmDialog';
import Button from '../../components/Button';
import { ErrorBanner, NumberField, SelectField } from '../../components/fields';
import type { CommitOptions } from '../../lib/history';
import { MasterList, SemanticsPicker, nextStableId } from './common';

const ANCHOR_ROLE_OPTIONS = OBJECT_ANCHOR_ROLES.map((value) => ({
  value,
  label: OBJECT_ANCHOR_ROLE_LABELS[value],
}));

const Z_RELATION_OPTIONS = INTERACTION_Z_RELATIONS.map((value) => ({
  value,
  label: INTERACTION_Z_RELATION_LABELS[value],
}));

type AdaptationsCommit = (
  updater: (prev: InteractionAdaptation[]) => InteractionAdaptation[],
  options?: CommitOptions,
) => void;

interface AdaptationsPanelProps {
  adaptations: InteractionAdaptation[];
  mode: CharacterMode;
  poseOptions: Array<{ value: string; label: string }>;
  sequenceOptions: Array<{ value: string; label: string }>;
  commit: AdaptationsCommit;
}

/**
 * 人物侧交互适配列表 + 详情（PRD 7.2）：
 * 同一个对象锚点可由图片模式与骨骼模式分别适配；contactX/Y 为归一化接触点。
 */
export default function AdaptationsPanel({
  adaptations,
  mode,
  poseOptions,
  sequenceOptions,
  commit,
}: AdaptationsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const selected = adaptations.find((item) => item.adaptationId === selectedId) ?? adaptations[0] ?? null;

  const addAdaptation = (): void => {
    if (poseOptions.length === 0) {
      setHint('请先添加至少一个姿态，再创建交互适配。');
      return;
    }
    const id = nextStableId('adapt', adaptations.map((item) => item.adaptationId));
    const next: InteractionAdaptation = {
      adaptationId: id,
      name: `交互适配 ${adaptations.length + 1}`,
      anchorRole: 'custom',
      mode,
      poseId: poseOptions[0]?.value ?? '',
      sequenceId: null,
      contactX: 0.5,
      contactY: 0.5,
      offsetX: 0,
      offsetY: 0,
      rotation: 0,
      scaleMultiplier: 1,
      zRelation: 'front',
      semantics: [],
    };
    setHint(null);
    commit((prev) => [...prev, next]);
    setSelectedId(id);
  };

  const patch = (updater: (prev: InteractionAdaptation) => InteractionAdaptation, fieldKey?: string): void => {
    if (!selected) return;
    const targetId = selected.adaptationId;
    commit(
      (prev) => prev.map((item) => (item.adaptationId === targetId ? updater(item) : item)),
      fieldKey ? { key: `adapt:${targetId}:${fieldKey}` } : undefined,
    );
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="w-[220px] shrink-0 overflow-y-auto border-r border-line">
        <MasterList
          title={`交互适配（${adaptations.length}）`}
          right={
            <button
              type="button"
              onClick={addAdaptation}
              className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
            >
              + 添加
            </button>
          }
          items={adaptations.map((item) => ({
            id: item.adaptationId,
            label: item.name,
            sublabel: `${item.adaptationId} · ${OBJECT_ANCHOR_ROLE_LABELS[item.anchorRole]}`,
          }))}
          selectedId={selected?.adaptationId ?? null}
          onSelect={(id) => setSelectedId(id)}
          emptyText="还没有交互适配。"
        />
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
        <ErrorBanner message={hint} onClose={() => setHint(null)} className="mb-3" />
        {!selected && (
          <p className="text-xs leading-5 text-muted">
            交互适配描述「人物如何贴合道具锚点」（坐、靠、握手等）。点击左侧「+ 添加」创建第一项。
          </p>
        )}
        {selected && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium text-ink">{selected.name}</h3>
                <p className="mt-0.5 text-[11px] text-muted">稳定 ID：{selected.adaptationId} · 模式：{mode === 'image' ? '图片模式' : '骨骼模式'}</p>
              </div>
              <Button variant="ghost" className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10" onClick={() => setDeleteOpen(true)}>
                删除适配
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <span className="field-label">名称</span>
                <input
                  className="field-input"
                  value={selected.name}
                  maxLength={80}
                  onChange={(event) => patch((item) => ({ ...item, name: event.target.value }), 'name')}
                />
              </div>
              <SelectField
                label="锚点语义角色"
                value={selected.anchorRole}
                onChange={(value) => patch((item) => ({ ...item, anchorRole: value as ObjectAnchorRole }))}
                options={ANCHOR_ROLE_OPTIONS}
              />
              <SelectField
                label="保持姿态（贴合时的基础姿态）"
                value={poseOptions.some((option) => option.value === selected.poseId) ? selected.poseId : ''}
                onChange={(value) => patch((item) => ({ ...item, poseId: value }))}
                options={
                  poseOptions.some((option) => option.value === selected.poseId)
                    ? poseOptions
                    : [{ value: '', label: `（姿态不存在）${selected.poseId}` }, ...poseOptions]
                }
              />
              {mode === 'image' ? (
                <SelectField
                  label="进入适配的序列（可选）"
                  value={selected.sequenceId ?? ''}
                  onChange={(value) => patch((item) => ({ ...item, sequenceId: value === '' ? null : value }))}
                  options={[{ value: '', label: '不使用序列' }, ...sequenceOptions]}
                />
              ) : (
                <div className="text-[11px] leading-5 text-muted">骨骼模式的进入动作由动作适配或 RigMotion 提供，不使用图片序列。</div>
              )}
              <NumberField
                label="接触点 X（归一化 0..1）"
                value={selected.contactX}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => patch((item) => ({ ...item, contactX: value }), 'contactX')}
              />
              <NumberField
                label="接触点 Y（归一化 0..1）"
                value={selected.contactY}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => patch((item) => ({ ...item, contactY: value }), 'contactY')}
              />
              <NumberField
                label="偏移 X（逻辑像素）"
                value={selected.offsetX}
                step={1}
                onChange={(value) => patch((item) => ({ ...item, offsetX: value }), 'offsetX')}
              />
              <NumberField
                label="偏移 Y（逻辑像素）"
                value={selected.offsetY}
                step={1}
                onChange={(value) => patch((item) => ({ ...item, offsetY: value }), 'offsetY')}
              />
              <NumberField
                label="旋转（度）"
                value={selected.rotation}
                step={1}
                onChange={(value) => patch((item) => ({ ...item, rotation: value }), 'rotation')}
              />
              <NumberField
                label="缩放倍率"
                value={selected.scaleMultiplier}
                min={0.05}
                max={10}
                step={0.05}
                onChange={(value) => patch((item) => ({ ...item, scaleMultiplier: value }), 'scaleMultiplier')}
              />
              <SelectField
                className="col-span-2"
                label="层级关系"
                value={selected.zRelation}
                onChange={(value) => patch((item) => ({ ...item, zRelation: value as InteractionZRelation }))}
                options={Z_RELATION_OPTIONS}
              />
            </div>

            <SemanticsPicker
              value={selected.semantics}
              onChange={(next: SemanticAction[]) => patch((item) => ({ ...item, semantics: next }))}
            />

            <p className="text-[11px] leading-4 text-muted">
              接触点坐标：图片模式以姿态画布像素为基准，骨骼模式以骨骼画布（rig.base）为基准。运行时按对象锚点对齐接触点并叠加偏移与缩放。
            </p>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title="删除交互适配"
        danger
        confirmLabel="确认删除"
        message={`确定删除交互适配「${selected?.name ?? ''}」吗？引用它的舞台交互会失去适配来源。`}
        onConfirm={() => {
          if (selected) {
            const targetId = selected.adaptationId;
            commit((prev) => prev.filter((item) => item.adaptationId !== targetId));
          }
          setDeleteOpen(false);
        }}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}
