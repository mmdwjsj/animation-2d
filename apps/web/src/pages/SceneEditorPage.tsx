import { useCallback, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { sceneAssetSchema, type SceneAsset } from '@animation/shared';
import Button from '../components/Button';
import DraftRestoreBanner from '../components/DraftRestoreBanner';
import EditorHeader from '../components/EditorHeader';
import InspectorSection from '../components/InspectorSection';
import StatusBadge from '../components/StatusBadge';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { ErrorBanner, NumberField, SelectField, TagsField } from '../components/fields';
import PublishModal from '../features/editors/PublishModal';
import UploadSlot from '../features/editors/UploadSlot';
import { useAssetDescriptorEditor } from '../features/editors/useAssetDescriptorEditor';
import { draftAssetFileUrl } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { SaveStatus } from '../lib/useAutosave';
import { useUnsavedChangesGuard } from '../lib/useUnsavedChangesGuard';

function parseScene(raw: unknown): SceneAsset {
  const result = sceneAssetSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`场景描述符校验失败：${result.error.issues[0]?.message ?? '未知错误'}`);
  }
  return result.data;
}

const HEADER_SAVE: Record<SaveStatus, { label: string; tone: 'normal' | 'success' | 'warning' | 'danger' }> = {
  saved: { label: '已保存', tone: 'success' },
  dirty: { label: '有未保存修改', tone: 'warning' },
  saving: { label: '保存中…', tone: 'normal' },
  error: { label: '保存失败', tone: 'danger' },
};

/** 场景素材编辑器：基本信息、背景图、发布与版本历史。 */
export default function SceneEditorPage() {
  const { assetId } = useParams<{ assetId: string }>();
  const navigate = useNavigate();
  const editor = useAssetDescriptorEditor<SceneAsset>({
    assetId,
    parse: parseScene,
    localDraftPrefix: 'scene',
  });
  const { detail, record, doc, loading, loadError, actionError, setActionError, history, save } = editor;
  const [publishOpen, setPublishOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const guard = useUnsavedChangesGuard({
    when: save.status !== 'saved' && !loading && !!doc,
    onSave: save.saveNow,
  });

  const fileUrl = useCallback((file: string): string => (assetId ? draftAssetFileUrl(assetId, file) : ''), [assetId]);

  if (loading) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="场景素材" saveLabel="加载中…" />
        <div className="flex flex-1 items-center justify-center text-sm text-muted">正在加载场景素材…</div>
      </div>
    );
  }

  if (loadError || !detail || !record || !doc) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="场景素材" saveLabel="加载失败" saveTone="danger" />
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

  const uploadBackground = async (file: File): Promise<void> => {
    if (busy) return;
    setBusy(true);
    await editor.uploadImage(file, (prev, uploaded) => ({
      ...prev,
      background: { file: uploaded.path, width: uploaded.width, height: uploaded.height },
      cover: prev.cover === '' ? uploaded.path : prev.cover,
    }));
    setBusy(false);
  };

  return (
    <div className="flex h-full flex-col">
      <EditorHeader
        backLabel="素材组"
        onBack={() => navigate('/asset-groups')}
        title={record.name}
        meta={
          <>
            <span>场景 · {detail.groupName}</span>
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
        <span className="text-xs text-muted">工作副本自动保存（防抖 1.2 秒），不会产生新版本；点击「发布版本」才会生成不可变快照。</span>
        <div className="ml-auto flex items-center gap-2">
          <StatusBadge status={save.status} />
          {save.lastSavedAt && <span className="text-[11px] text-muted">上次保存 {formatDateTime(save.lastSavedAt)}</span>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <InspectorSection title="基本信息">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <span className="field-label">名称（1..80 字符）</span>
              <input
                className="field-input"
                value={doc.name}
                maxLength={80}
                onChange={(event) => editor.update((prev) => ({ ...prev, name: event.target.value }), { key: 'name' })}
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
          title="场景背景图"
          description="背景图在舞台中作为底图铺满项目画布；场景进入转场（淡化）在时间轴按场景起始帧处理。"
        >
          <div className="flex items-start gap-4">
            <div className="w-[260px] shrink-0">
              <UploadSlot
                title="背景图"
                size="lg"
                src={doc.background ? fileUrl(doc.background.file) : null}
                hint={doc.background ? `${doc.background.file} · ${doc.background.width}×${doc.background.height}` : 'PNG / JPEG / WebP'}
                actionLabel={doc.background ? '替换背景图' : '上传背景图'}
                busy={busy}
                onPick={(file) => void uploadBackground(file)}
                onClear={doc.background ? () => editor.update((prev) => ({ ...prev, background: null })) : undefined}
                clearLabel="清除背景"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-3">
              {doc.background ? (
                <div className="grid max-w-md grid-cols-2 gap-3">
                  <NumberField
                    label="记录宽度（px）"
                    value={doc.background.width}
                    min={1}
                    max={20000}
                    onChange={(value) =>
                      editor.update(
                        (prev) =>
                          prev.background
                            ? { ...prev, background: { ...prev.background, width: Math.round(value) } }
                            : prev,
                        { key: 'bg:width' },
                      )
                    }
                  />
                  <NumberField
                    label="记录高度（px）"
                    value={doc.background.height}
                    min={1}
                    max={20000}
                    onChange={(value) =>
                      editor.update(
                        (prev) =>
                          prev.background
                            ? { ...prev, background: { ...prev.background, height: Math.round(value) } }
                            : prev,
                        { key: 'bg:height' },
                      )
                    }
                  />
                </div>
              ) : (
                <p className="text-xs leading-5 text-muted">
                  还没有背景图。上传后可在此调整记录的尺寸（舞台铺满时按项目宽高比裁切/拉伸到画布）。
                </p>
              )}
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
        title="离开场景素材编辑器？"
        message="当前修改尚未保存到服务器。选择「保存并继续」会先写入服务器再离开；选择「不保存继续」将离开当前页面并放弃本次未保存的修改。"
        onStay={guard.stay}
        onDiscard={guard.discard}
        onSave={() => void guard.saveAndLeave()}
      />
    </div>
  );
}
