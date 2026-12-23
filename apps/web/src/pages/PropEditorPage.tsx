import { useCallback, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  OBJECT_ANCHOR_ROLE_LABELS,
  OBJECT_ANCHOR_ROLES,
  propAssetSchema,
  type ObjectAnchor,
  type ObjectAnchorRole,
  type PropAsset,
} from '@animation/shared';
import Button from '../components/Button';
import DraftRestoreBanner from '../components/DraftRestoreBanner';
import EditorHeader from '../components/EditorHeader';
import InspectorSection from '../components/InspectorSection';
import StatusBadge from '../components/StatusBadge';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { ErrorBanner, NumberField, SelectField, TagsField } from '../components/fields';
import AnchorPicker from '../features/editors/AnchorPicker';
import PublishModal from '../features/editors/PublishModal';
import UploadSlot from '../features/editors/UploadSlot';
import { nextStableId } from '../features/editors/common';
import { useAssetDescriptorEditor } from '../features/editors/useAssetDescriptorEditor';
import { draftAssetFileUrl } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { SaveStatus } from '../lib/useAutosave';
import { useUnsavedChangesGuard } from '../lib/useUnsavedChangesGuard';

function parseProp(raw: unknown): PropAsset {
  const result = propAssetSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`道具描述符校验失败：${result.error.issues[0]?.message ?? '未知错误'}`);
  }
  return result.data;
}

const HEADER_SAVE: Record<SaveStatus, { label: string; tone: 'normal' | 'success' | 'warning' | 'danger' }> = {
  saved: { label: '已保存', tone: 'success' },
  dirty: { label: '有未保存修改', tone: 'warning' },
  saving: { label: '保存中…', tone: 'normal' },
  error: { label: '保存失败', tone: 'danger' },
};

const ROLE_OPTIONS = OBJECT_ANCHOR_ROLES.map((value) => ({ value, label: OBJECT_ANCHOR_ROLE_LABELS[value] }));

/** 锚点校准精度：1/10000 的归一化坐标，保留到小数点后四位。 */
const PICKER_SCALE = 10000;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 道具素材编辑器（PRD 7.1 / 8）：主图、默认尺寸、物体锚点、交互锚点、遮挡层。 */
export default function PropEditorPage() {
  const { assetId } = useParams<{ assetId: string }>();
  const navigate = useNavigate();
  const editor = useAssetDescriptorEditor<PropAsset>({
    assetId,
    parse: parseProp,
    localDraftPrefix: 'prop',
  });
  const { detail, record, doc, loading, loadError, actionError, setActionError, history, save } = editor;
  const [publishOpen, setPublishOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const guard = useUnsavedChangesGuard({
    when: save.status !== 'saved' && !loading && !!doc,
    onSave: save.saveNow,
  });

  const fileUrl = useCallback((file: string): string => (assetId ? draftAssetFileUrl(assetId, file) : ''), [assetId]);

  if (loading) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="道具素材" saveLabel="加载中…" />
        <div className="flex flex-1 items-center justify-center text-sm text-muted">正在加载道具素材…</div>
      </div>
    );
  }

  if (loadError || !detail || !record || !doc) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="道具素材" saveLabel="加载失败" saveTone="danger" />
        <div className="mx-auto w-full max-w-xl px-6 py-10">
          <ErrorBanner message={loadError ?? '素材不存在或已被删除。'} />
          <Button className="mt-4" onClick={() => navigate('/asset-groups')}>
            返回素材组
          </Button>
        </div>
      </div>
    );
  }

  const saveView = HEADER_SAVE[save.status];
  const coverOptions = [
    { value: '', label: '不使用封面' },
    ...detail.draftFiles.map((file) => ({ value: file.path, label: file.path })),
  ];
  const coverMissing = doc.cover !== '' && !detail.draftFiles.some((file) => file.path === doc.cover);

  const runUpload = async (
    file: File,
    key: string,
    apply: (prev: PropAsset, uploaded: { path: string; width: number; height: number }) => PropAsset,
  ): Promise<void> => {
    if (busy) return;
    setBusy(key);
    await editor.uploadImage(file, apply);
    setBusy(null);
  };

  const patchAnchor = (index: number, updater: (anchor: ObjectAnchor) => ObjectAnchor, fieldKey?: string): void => {
    editor.update(
      (prev) => ({ ...prev, anchors: prev.anchors.map((anchor, i) => (i === index ? updater(anchor) : anchor)) }),
      fieldKey ? { key: `anchor:${index}:${fieldKey}` } : undefined,
    );
  };

  const addAnchor = (): void => {
    if (doc.anchors.length >= 40) return;
    const anchorId = nextStableId('anchor', doc.anchors.map((anchor) => anchor.anchorId));
    editor.update((prev) => ({
      ...prev,
      anchors: [...prev.anchors, { anchorId, role: 'custom', name: '', x: 0.5, y: 0.5, rotation: 0 }],
    }));
  };

  return (
    <div className="flex h-full flex-col">
      <EditorHeader
        backLabel="素材组"
        onBack={() => navigate('/asset-groups')}
        title={record.name}
        meta={
          <>
            <span>道具 · {detail.groupName}</span>
            <span className="rounded border border-line px-1.5 py-0.5">
              {record.currentVersion > 0 ? `已发布 v${record.currentVersion}` : '未发布'}
            </span>
            <span className={detail.published ? 'text-success' : 'text-warning'}>
              {detail.published ? '与已发布版本一致' : '有未发布修改'}
            </span>
            <span className="text-[11px]">{record.assetId}</span>
          </>
        }
        saveLabel={saveView.label}
        saveTone={saveView.tone}
        helpSection="library"
        busy={save.status === 'saving' || editor.publishing}
        onSave={() => void save.saveNow()}
        actions={
          <>
            <Button variant="ghost" className="h-8 px-2 text-xs" disabled={!history.canUndo} onClick={history.undo}>
              撤销
            </Button>
            <Button variant="ghost" className="h-8 px-2 text-xs" disabled={!history.canRedo} onClick={history.redo}>
              重做
            </Button>
            <Button variant="primary" className="h-8 px-3 text-xs" disabled={editor.publishing} onClick={() => setPublishOpen(true)}>
              发布版本
            </Button>
          </>
        }
      />

      {editor.localDraft && (
        <div className="shrink-0 px-5 pt-3">
          <DraftRestoreBanner
            savedAt={editor.localDraft.savedAt}
            onRestore={editor.restoreLocalDraft}
            onDiscard={editor.discardLocalDraft}
            label="检测到本地有尚未保存到服务器的草稿"
          />
        </div>
      )}
      {(actionError || (save.status === 'error' && save.error)) && (
        <div className="flex shrink-0 items-start gap-2 px-5 pt-3">
          <div className="min-w-0 flex-1 space-y-2">
            {actionError && <ErrorBanner message={actionError} onClose={() => setActionError(null)} />}
            {save.status === 'error' && save.error && <ErrorBanner message={`自动保存失败：${save.error}`} />}
          </div>
          {save.status === 'error' && (
            <Button variant="secondary" className="h-8 shrink-0 px-3 text-xs" onClick={save.retry}>
              重试保存
            </Button>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-1.5">
        <span className="text-xs text-muted">交互锚点（物体锚点）用于人物适配时的贴合点；主图锚点（anchorX/Y）为道具在舞台上的落点。</span>
        <div className="ml-auto flex items-center gap-2">
          <StatusBadge status={save.status} />
          {save.lastSavedAt && <span className="text-[11px] text-muted">上次保存 {formatDateTime(save.lastSavedAt)}</span>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <InspectorSection title="基本信息">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="field-label">名称（1..80 字符）</span>
              <input
                className="field-input"
                value={doc.name}
                maxLength={80}
                onChange={(event) => editor.update((prev) => ({ ...prev, name: event.target.value }), { key: 'name' })}
              />
            </div>
            <div>
              <span className="field-label">分类</span>
              <input
                className="field-input"
                value={doc.category}
                maxLength={40}
                placeholder="例如：家具 / 医疗"
                onChange={(event) => editor.update((prev) => ({ ...prev, category: event.target.value }), { key: 'category' })}
              />
            </div>
            <div className="col-span-2">
              <span className="field-label">描述</span>
              <textarea
                className="field-input min-h-[64px]"
                value={doc.description}
                maxLength={500}
                onChange={(event) => editor.update((prev) => ({ ...prev, description: event.target.value }), { key: 'description' })}
              />
            </div>
            <TagsField className="col-span-2" tags={doc.tags} onChange={(tags) => editor.update((prev) => ({ ...prev, tags }))} />
            <SelectField
              label="封面（从已上传图片选择）"
              value={doc.cover}
              onChange={(value) => editor.update((prev) => ({ ...prev, cover: value }))}
              options={coverMissing ? [...coverOptions, { value: doc.cover, label: `${doc.cover}（文件不存在）` }] : coverOptions}
            />
            <p className="self-end text-[11px] leading-4 text-muted">
              素材 ID：{record.assetId} · 素材组：{detail.groupName} · 创建于 {formatDateTime(record.createdAt)}
            </p>
          </div>
        </InspectorSection>

        <InspectorSection
          title="主图与画布锚点"
          description="点击主图任意位置即可把主图锚点落点；归一化坐标以主图左上角为 (0,0)、右下角为 (1,1)。"
        >
          <div className="flex flex-wrap items-start gap-5">
            <div className="w-[240px] shrink-0">
              <UploadSlot
                title="道具主图"
                size="lg"
                src={doc.image ? fileUrl(doc.image.file) : null}
                hint={doc.image ? `${doc.image.file} · ${doc.image.width}×${doc.image.height}` : 'PNG / JPEG / WebP'}
                actionLabel={doc.image ? '替换主图' : '上传主图'}
                busy={busy === 'image'}
                onPick={(file) =>
                  void runUpload(file, 'image', (prev, uploaded) => ({
                    ...prev,
                    image: { file: uploaded.path, width: uploaded.width, height: uploaded.height },
                    cover: prev.cover === '' ? uploaded.path : prev.cover,
                  }))
                }
                onClear={doc.image ? () => editor.update((prev) => ({ ...prev, image: null })) : undefined}
                clearLabel="清除主图"
              />
            </div>
            <div className="space-y-2">
              <span className="field-label">点击主图重新落点主图锚点</span>
              <AnchorPicker
                src={doc.image ? fileUrl(doc.image.file) : null}
                width={PICKER_SCALE}
                height={PICKER_SCALE}
                anchorX={Math.round(doc.anchorX * PICKER_SCALE)}
                anchorY={Math.round(doc.anchorY * PICKER_SCALE)}
                onPick={(x, y) =>
                  editor.update((prev) => ({
                    ...prev,
                    anchorX: Math.round(clamp01(x / PICKER_SCALE) * PICKER_SCALE) / PICKER_SCALE,
                    anchorY: Math.round(clamp01(y / PICKER_SCALE) * PICKER_SCALE) / PICKER_SCALE,
                  }))
                }
              />
            </div>
            <div className="w-[260px] space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <NumberField
                  label="主图锚点 X（0..1）"
                  value={doc.anchorX}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(value) => editor.update((prev) => ({ ...prev, anchorX: clamp01(value) }), { key: 'anchorX' })}
                />
                <NumberField
                  label="主图锚点 Y（0..1）"
                  value={doc.anchorY}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(value) => editor.update((prev) => ({ ...prev, anchorY: clamp01(value) }), { key: 'anchorY' })}
                />
                <NumberField
                  label="默认宽（逻辑像素）"
                  value={doc.defaultWidth}
                  min={1}
                  max={10000}
                  step={1}
                  onChange={(value) =>
                    editor.update((prev) => ({ ...prev, defaultWidth: Math.max(1, Math.round(value)) }), { key: 'defaultWidth' })
                  }
                />
                <NumberField
                  label="默认高（逻辑像素）"
                  value={doc.defaultHeight}
                  min={1}
                  max={10000}
                  step={1}
                  onChange={(value) =>
                    editor.update((prev) => ({ ...prev, defaultHeight: Math.max(1, Math.round(value)) }), { key: 'defaultHeight' })
                  }
                />
              </div>
              <p className="text-[11px] leading-4 text-muted">
                舞台添加道具对象时使用默认宽高；主图锚点决定对象 (x, y) 落在图片的哪个位置。
              </p>
            </div>
          </div>
        </InspectorSection>

        <InspectorSection
          title={`交互锚点（${doc.anchors.length} / 40）`}
          description="人物交互适配（坐、靠、握手等）对齐到这里定义的物体锚点；坐标为相对主图的归一化值。"
          right={
            <Button variant="secondary" className="h-8 px-3 text-xs" disabled={doc.anchors.length >= 40} onClick={addAnchor}>
              + 添加锚点
            </Button>
          }
        >
          {doc.anchors.length === 0 && <p className="text-xs text-muted">还没有交互锚点。示例：座椅的「座面中心」、床的「床面接触点」。</p>}
          <div className="space-y-2">
            {doc.anchors.map((anchor, index) => (
              <div key={index} className="grid grid-cols-[110px_140px_1fr_80px_80px_80px_auto] items-end gap-2 rounded border border-line bg-panel p-2.5">
                <div className="min-w-0 self-center">
                  <p className="truncate text-[11px] text-ink" title={anchor.anchorId}>
                    {anchor.anchorId}
                  </p>
                  <p className="text-[10px] text-muted">#{index + 1}</p>
                </div>
                <SelectField
                  label="语义角色"
                  value={anchor.role}
                  onChange={(value) => patchAnchor(index, (item) => ({ ...item, role: value as ObjectAnchorRole }))}
                  options={ROLE_OPTIONS}
                />
                <div>
                  <span className="field-label">名称</span>
                  <input
                    className="field-input"
                    value={anchor.name}
                    maxLength={80}
                    placeholder="例如：靠背接触点"
                    onChange={(event) => patchAnchor(index, (item) => ({ ...item, name: event.target.value }), 'name')}
                  />
                </div>
                <NumberField
                  label="X"
                  value={anchor.x}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(value) => patchAnchor(index, (item) => ({ ...item, x: clamp01(value) }), 'x')}
                />
                <NumberField
                  label="Y"
                  value={anchor.y}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(value) => patchAnchor(index, (item) => ({ ...item, y: clamp01(value) }), 'y')}
                />
                <NumberField
                  label="旋转"
                  value={anchor.rotation}
                  step={1}
                  onChange={(value) => patchAnchor(index, (item) => ({ ...item, rotation: value }), 'rot')}
                />
                <button
                  type="button"
                  className="h-9 rounded border border-line px-2 text-[11px] text-danger hover:border-danger"
                  onClick={() => editor.update((prev) => ({ ...prev, anchors: prev.anchors.filter((_, i) => i !== index) }))}
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        </InspectorSection>

        <InspectorSection
          title="遮挡层（人物交互时使用）"
          description="可选：back 图层绘制在交互人物之后、front 图层绘制在交互人物之前，用于实现「人物坐在椅子上被扶手遮挡」等效果。"
        >
          <div className="flex flex-wrap gap-5">
            <div className="w-[220px]">
              <UploadSlot
                title="背景遮挡层（back）"
                src={doc.occlusion.back ? fileUrl(doc.occlusion.back) : null}
                hint={doc.occlusion.back ?? '位于人物之后'}
                busy={busy === 'occ-back'}
                onPick={(file) =>
                  void runUpload(file, 'occ-back', (prev, uploaded) => ({
                    ...prev,
                    occlusion: { ...prev.occlusion, back: uploaded.path },
                  }))
                }
                onClear={() => editor.update((prev) => ({ ...prev, occlusion: { ...prev.occlusion, back: null } }))}
                clearLabel="移除"
              />
            </div>
            <div className="w-[220px]">
              <UploadSlot
                title="前景遮挡层（front）"
                src={doc.occlusion.front ? fileUrl(doc.occlusion.front) : null}
                hint={doc.occlusion.front ?? '位于人物之前'}
                busy={busy === 'occ-front'}
                onPick={(file) =>
                  void runUpload(file, 'occ-front', (prev, uploaded) => ({
                    ...prev,
                    occlusion: { ...prev.occlusion, front: uploaded.path },
                  }))
                }
                onClear={() => editor.update((prev) => ({ ...prev, occlusion: { ...prev.occlusion, front: null } }))}
                clearLabel="移除"
              />
            </div>
          </div>
        </InspectorSection>

        <InspectorSection
          title="发布与版本历史"
          right={
            <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => setPublishOpen(true)}>
              发布版本
            </Button>
          }
        >
          <p className="mb-3 text-[11px] leading-4 text-muted">
            当前已发布版本：{record.currentVersion > 0 ? `v${record.currentVersion}` : '尚未发布'} ·{' '}
            {detail.published ? '工作副本与已发布版本一致' : '工作副本存在未发布修改'}。
          </p>
          {record.versions.length === 0 && <p className="text-xs text-muted">还没有发布过版本。</p>}
          <div className="space-y-1.5">
            {[...record.versions].reverse().map((version) => (
              <div key={version.versionId} className="flex items-center justify-between gap-3 rounded border border-line bg-panel px-3 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-medium text-ink">v{version.versionNumber}</span>
                  <span className="ml-2 text-muted">{version.note || '（无发布说明）'}</span>
                </div>
                <div className="shrink-0 text-[11px] text-muted">
                  {formatDateTime(version.createdAt)} · {version.versionId}
                </div>
              </div>
            ))}
          </div>
        </InspectorSection>
      </div>

      <PublishModal
        open={publishOpen}
        assetName={record.name}
        currentVersion={record.currentVersion}
        published={detail.published}
        busy={editor.publishing}
        error={editor.publishError}
        result={editor.publishResult}
        onClose={() => {
          setPublishOpen(false);
          editor.setPublishError(null);
          editor.setPublishResult(null);
        }}
        onPublish={(note) => void editor.publish(note)}
      />

      <UnsavedChangesDialog
        open={guard.blocked}
        saving={guard.saving}
        error={guard.saveError}
        status={save.status}
        title="离开道具素材编辑器？"
        message="当前修改尚未保存到服务器。选择「保存并继续」会先写入服务器再离开；选择「不保存继续」将离开当前页面并放弃本次未保存的修改。"
        onStay={guard.stay}
        onDiscard={guard.discard}
        onSave={() => void guard.saveAndLeave()}
      />
    </div>
  );
}
