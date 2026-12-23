import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  CHARACTER_MODE_LABELS,
  CHARACTER_MODES,
  IMAGE_MOUTH_TYPE_LABELS,
  characterAssetSchema,
  type CharacterAsset,
  type CharacterMode,
} from '@animation/shared';
import Button from '../components/Button';
import DraftRestoreBanner from '../components/DraftRestoreBanner';
import EditorHeader from '../components/EditorHeader';
import InspectorSection from '../components/InspectorSection';
import StatusBadge from '../components/StatusBadge';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { ErrorBanner, SelectField, TagsField } from '../components/fields';
import ImageProfileEditor from '../features/editors/ImageProfileEditor';
import PublishModal from '../features/editors/PublishModal';
import RigProfileEditor from '../features/editors/RigProfileEditor';
import { useAssetDescriptorEditor } from '../features/editors/useAssetDescriptorEditor';
import { draftAssetFileUrl } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { SaveStatus } from '../lib/useAutosave';
import { useUnsavedChangesGuard } from '../lib/useUnsavedChangesGuard';

function parseCharacter(raw: unknown): CharacterAsset {
  const result = characterAssetSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`人物描述符校验失败：${result.error.issues[0]?.message ?? '未知错误'}`);
  }
  return result.data;
}

const MODE_OPTIONS = CHARACTER_MODES.map((value) => ({ value, label: CHARACTER_MODE_LABELS[value] }));

const HEADER_SAVE: Record<SaveStatus, { label: string; tone: 'normal' | 'success' | 'warning' | 'danger' }> = {
  saved: { label: '已保存', tone: 'success' },
  dirty: { label: '有未保存修改', tone: 'warning' },
  saving: { label: '保存中…', tone: 'normal' },
  error: { label: '保存失败', tone: 'danger' },
};

/** 人物素材编辑器：概览 / 图片模式 / 骨骼模式（PRD 5 / 6 / 7）。 */
export default function CharacterEditorPage() {
  const { assetId } = useParams<{ assetId: string }>();
  const navigate = useNavigate();
  const editor = useAssetDescriptorEditor<CharacterAsset>({
    assetId,
    parse: parseCharacter,
    localDraftPrefix: 'character',
  });
  const { detail, record, doc, loading, loadError, actionError, setActionError, history, save } = editor;
  const [tab, setTab] = useState<'overview' | 'image' | 'rig'>('overview');
  const [publishOpen, setPublishOpen] = useState(false);
  const [pendingTab, setPendingTab] = useState<'overview' | 'image' | 'rig' | null>(null);
  const [tabSaving, setTabSaving] = useState(false);
  const [tabError, setTabError] = useState<string | null>(null);

  const guard = useUnsavedChangesGuard({
    when: save.status !== 'saved' && !loading && !!doc,
    onSave: save.saveNow,
  });

  // 弹窗等待期间自动保存已经完成：直接完成切换，避免继续提示一个已保存的修改。
  useEffect(() => {
    if (pendingTab !== null && save.status === 'saved' && !tabSaving) {
      setTab(pendingTab);
      setPendingTab(null);
      setTabError(null);
    }
  }, [pendingTab, save.status, tabSaving]);

  const requestTab = (next: 'overview' | 'image' | 'rig'): void => {
    if (next === tab) return;
    if (save.status !== 'saved') {
      setTabError(null);
      setPendingTab(next);
      return;
    }
    setTab(next);
  };

  const stayOnTab = (): void => {
    if (tabSaving) return;
    setPendingTab(null);
    setTabError(null);
  };

  const switchTabWithoutSaving = (): void => {
    if (tabSaving) return;
    if (pendingTab) setTab(pendingTab);
    setPendingTab(null);
    setTabError(null);
  };

  const saveAndSwitchTab = async (): Promise<void> => {
    if (!pendingTab || tabSaving) return;
    setTabSaving(true);
    setTabError(null);
    const saved = await save.saveNow();
    setTabSaving(false);
    if (saved) {
      setTab(pendingTab);
      setPendingTab(null);
    } else {
      setTabError('保存失败，已留在当前页签；当前编辑内容仍保留，请检查服务或网络后重试。');
    }
  };

  const fileUrl = useCallback((file: string): string => (assetId ? draftAssetFileUrl(assetId, file) : ''), [assetId]);

  if (loading) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="人物素材" saveLabel="加载中…" />
        <div className="flex flex-1 items-center justify-center text-sm text-muted">正在加载人物素材…</div>
      </div>
    );
  }

  if (loadError || !detail || !record || !doc) {
    return (
      <div className="flex h-full flex-col">
        <EditorHeader backLabel="素材组" onBack={() => navigate('/asset-groups')} title="人物素材" saveLabel="加载失败" saveTone="danger" />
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

  const overviewTab = (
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
          <TagsField
            className="col-span-2"
            tags={doc.tags}
            onChange={(tags) => editor.update((prev) => ({ ...prev, tags }))}
          />
          <SelectField
            label="封面（从已上传图片选择）"
            value={doc.cover}
            onChange={(value) => editor.update((prev) => ({ ...prev, cover: value }))}
            options={coverMissing ? [...coverOptions, { value: doc.cover, label: `${doc.cover}（文件不存在）` }] : coverOptions}
          />
          <SelectField
            label="默认动画模式（时间轴 Clip 优先于此项）"
            value={doc.defaultAnimationMode}
            onChange={(value) => editor.update((prev) => ({ ...prev, defaultAnimationMode: value as CharacterMode }))}
            options={MODE_OPTIONS}
          />
          <p className="col-span-2 text-[11px] leading-4 text-muted">
            素材 ID：{record.assetId} · 所属素材组：{detail.groupName}（{record.groupId}） · 创建于 {formatDateTime(record.createdAt)}
          </p>
        </div>
      </InspectorSection>

      <InspectorSection
        title="模式配置状态"
        description="图片模式与骨骼模式可同时配置、互不覆盖；具体使用哪一种由舞台人物实例的默认动画模式或动画 Clip 决定。"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded border border-line bg-panel p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink">图片模式</span>
              <Button variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => requestTab('image')}>
                {doc.image ? '编辑图片模式' : '去初始化'}
              </Button>
            </div>
            {doc.image ? (
              <ul className="mt-2 space-y-1 text-[11px] leading-5 text-muted">
                <li>嘴型方式：{IMAGE_MOUTH_TYPE_LABELS[doc.image.mouthType]}</li>
                <li>姿态：{doc.image.poses.length} 个 · 图片序列：{doc.image.sequences.length} 个</li>
                <li>交互适配：{doc.image.adaptations.length} 个</li>
                <li>默认姿态：{doc.image.defaultPoseId ?? '未设置'}</li>
              </ul>
            ) : (
              <p className="mt-2 text-[11px] text-warning">尚未初始化图片模式。</p>
            )}
          </div>
          <div className="rounded border border-line bg-panel p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink">骨骼模式</span>
              <Button variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => requestTab('rig')}>
                {doc.rig ? '编辑骨骼模式' : '去初始化'}
              </Button>
            </div>
            {doc.rig ? (
              <ul className="mt-2 space-y-1 text-[11px] leading-5 text-muted">
                <li>画布：{doc.rig.base.width}×{doc.rig.base.height}，锚点（{doc.rig.base.anchorX}, {doc.rig.base.anchorY}）</li>
                <li>骨骼：{doc.rig.bones.length} 根 · 图层：{doc.rig.layers.length} 个</li>
                <li>骨骼姿态：{doc.rig.poses.length} 个 · 骨骼动作：{doc.rig.motions.length} 个</li>
                <li>交互适配：{doc.rig.adaptations.length} 个</li>
              </ul>
            ) : (
              <p className="mt-2 text-[11px] text-muted">尚未配置骨骼模式（可选）。</p>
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
          {detail.published ? '工作副本与已发布版本一致' : '工作副本存在未发布修改'}。已发布版本为不可变快照，工作区草稿保存不会产生新版本。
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
  );

  return (
    <div className="flex h-full flex-col">
      <EditorHeader
        backLabel="素材组"
        onBack={() => navigate('/asset-groups')}
        title={record.name}
        meta={
          <>
            <span>人物 · {detail.groupName}</span>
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

      <div className="flex shrink-0 items-center gap-1 border-b border-line px-4 py-1.5">
        {(
          [
            { id: 'overview', label: '概览' },
            { id: 'image', label: '图片模式' },
            { id: 'rig', label: '骨骼模式' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => requestTab(item.id)}
            className={`rounded px-3 py-1.5 text-xs ${tab === item.id ? 'bg-subtle text-ink' : 'text-muted hover:text-ink'}`}
          >
            {item.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2 pr-1">
          <StatusBadge status={save.status} />
          {save.lastSavedAt && (
            <span className="text-[11px] text-muted">上次保存 {formatDateTime(save.lastSavedAt)}</span>
          )}
        </div>
      </div>

      {tab === 'overview' && overviewTab}
      {tab === 'image' && (
        <ImageProfileEditor doc={doc} fileUrl={fileUrl} update={editor.update} uploadImage={editor.uploadImage} />
      )}
      {tab === 'rig' && (
        <RigProfileEditor
          assetId={record.assetId}
          doc={doc}
          fileUrl={fileUrl}
          update={editor.update}
          uploadImage={editor.uploadImage}
        />
      )}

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
        title="离开人物素材编辑器？"
        message="当前修改尚未保存到服务器。选择「保存并继续」会先写入服务器再离开；选择「不保存继续」将离开当前页面并放弃本次未保存的修改。"
        onStay={guard.stay}
        onDiscard={guard.discard}
        onSave={() => void guard.saveAndLeave()}
      />
      <UnsavedChangesDialog
        open={pendingTab !== null}
        saving={tabSaving}
        error={tabError}
        status={save.status}
        title="切换页签前保存修改？"
        message="切换页签不会丢失当前页签的编辑内容，但当前仍有未保存的修改尚未写入服务器。"
        stayLabel="留在当前页签"
        discardLabel="直接切换"
        onStay={stayOnTab}
        onDiscard={switchTabWithoutSaving}
        onSave={() => void saveAndSwitchTab()}
      />
    </div>
  );
}
