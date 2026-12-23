import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AssetDetail, AssetRecord } from '@animation/shared';
import { getErrorMessage, libraryApi } from '../../lib/api';
import { uploadAssetImage, type UploadedImage } from '../../lib/files';
import { useHistoryState, type CommitOptions, type HistoryApi } from '../../lib/history';
import type { LocalDraft } from '../../lib/types';
import { clearLocalDraft, loadLocalDraft, useAutosave, type UseAutosaveResult } from '../../lib/useAutosave';

export interface AssetDescriptorEditorOptions<T> {
  assetId: string | undefined;
  /** 把服务端 descriptor 解析为强类型文档；校验失败时抛出 Error。 */
  parse: (raw: unknown) => T;
  /** 本地草稿 key 前缀，最终 key 为 `${prefix}:${assetId}`。 */
  localDraftPrefix: string;
}

export interface AssetDescriptorEditor<T> {
  detail: AssetDetail | null;
  record: AssetRecord | null;
  doc: T | null;
  loading: boolean;
  loadError: string | null;
  actionError: string | null;
  setActionError: (value: string | null) => void;
  history: HistoryApi<T>;
  save: UseAutosaveResult<T>;
  localDraft: LocalDraft<T> | null;
  restoreLocalDraft: () => void;
  discardLocalDraft: () => void;
  update: (updater: (prev: T) => T, options?: CommitOptions) => void;
  uploadImage: (
    file: File,
    apply: (prev: T, uploaded: UploadedImage) => T,
    options?: CommitOptions,
  ) => Promise<UploadedImage | null>;
  publish: (note: string) => Promise<void>;
  publishing: boolean;
  publishResult: string | null;
  setPublishResult: (value: string | null) => void;
  publishError: string | null;
  setPublishError: (value: string | null) => void;
}

/**
 * 人物 / 场景 / 道具编辑器共用的描述符状态机：
 * 加载 → 解析 → 历史（撤销/重做）→ 防抖自动保存工作副本 → 本地草稿兜底 → 发布版本。
 */
export function useAssetDescriptorEditor<T>(options: AssetDescriptorEditorOptions<T>): AssetDescriptorEditor<T> {
  const { assetId, parse, localDraftPrefix } = options;
  const localKey = assetId ? `${localDraftPrefix}:${assetId}` : undefined;

  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [doc, rawHistory] = useHistoryState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [localDraft, setLocalDraft] = useState<LocalDraft<T> | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);

  const { reset: rawReset, commit: rawCommit, replace: rawReplace } = rawHistory;

  const handleSave = useCallback(
    async (value: T): Promise<void> => {
      if (!assetId) return;
      const nextDetail = await libraryApi.saveDescriptor(assetId, value);
      setDetail(nextDetail);
    },
    [assetId],
  );

  const save = useAutosave<T>({
    value: doc,
    onSave: handleSave,
    ...(localKey ? { localKey } : {}),
  });
  const { markSaved } = save;

  useEffect(() => {
    if (!assetId) {
      setLoading(false);
      setLoadError('缺少素材 ID。');
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setLocalDraft(null);
    setPublishResult(null);
    setPublishError(null);
    rawReset(null);

    libraryApi
      .getAsset(assetId)
      .then((nextDetail) => {
        if (!active) return;
        setDetail(nextDetail);
        let parsed: T;
        try {
          parsed = parse(nextDetail.descriptor);
        } catch (cause) {
          setLoadError(getErrorMessage(cause));
          setLoading(false);
          return;
        }
        // markSaved 会清掉本地草稿，必须先读出草稿再标记已保存
        const draftKey = `${localDraftPrefix}:${assetId}`;
        const draft = loadLocalDraft<T>(draftKey);
        rawReset(parsed);
        markSaved(parsed);
        setLoading(false);
        if (draft) {
          if (JSON.stringify(draft.value) === JSON.stringify(parsed)) {
            clearLocalDraft(draftKey);
          } else {
            setLocalDraft(draft);
          }
        }
      })
      .catch((cause) => {
        if (!active) return;
        setLoadError(getErrorMessage(cause));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [assetId, parse, localDraftPrefix, rawReset, markSaved]);

  const update = useCallback(
    (updater: (prev: T) => T, commitOptions?: CommitOptions): void => {
      rawCommit((prev) => (prev === null ? null : updater(prev)), commitOptions);
    },
    [rawCommit],
  );

  const uploadImage = useCallback(
    async (
      file: File,
      apply: (prev: T, uploaded: UploadedImage) => T,
      commitOptions?: CommitOptions,
    ): Promise<UploadedImage | null> => {
      if (!assetId) return null;
      setActionError(null);
      try {
        const uploaded = await uploadAssetImage(assetId, file);
        setDetail((prev) => {
          if (!prev) return prev;
          if (prev.draftFiles.some((item) => item.path === uploaded.path)) return prev;
          return {
            ...prev,
            draftFiles: [
              ...prev.draftFiles,
              { path: uploaded.path, size: 0, mime: '', width: uploaded.width, height: uploaded.height },
            ],
          };
        });
        rawCommit((prev) => (prev === null ? null : apply(prev, uploaded)), commitOptions);
        return uploaded;
      } catch (cause) {
        setActionError(getErrorMessage(cause));
        return null;
      }
    },
    [assetId, rawCommit],
  );

  const restoreLocalDraft = useCallback((): void => {
    if (!localDraft || !localKey) return;
    try {
      const parsed = parse(localDraft.value);
      rawReset(parsed);
      setLocalDraft(null);
      setActionError(null);
    } catch (cause) {
      setActionError(`本地草稿无法恢复：${getErrorMessage(cause)}`);
      clearLocalDraft(localKey);
      setLocalDraft(null);
    }
  }, [localDraft, localKey, parse, rawReset]);

  const discardLocalDraft = useCallback((): void => {
    if (localKey) clearLocalDraft(localKey);
    setLocalDraft(null);
  }, [localKey]);

  const publish = useCallback(
    async (note: string): Promise<void> => {
      if (!assetId) return;
      setPublishing(true);
      setPublishError(null);
      setPublishResult(null);
      try {
        const savedOk = await save.saveNow();
        if (!savedOk) {
          setPublishError('工作副本保存失败，未发布。请先解决保存问题后再试。');
          return;
        }
        const result = await libraryApi.publishAsset(assetId, { note });
        setDetail((prev) => (prev ? { ...prev, record: result.record, published: true } : prev));
        setPublishResult(
          result.unchanged
            ? '素材内容与当前已发布版本一致，没有产生新版本。'
            : `已发布 v${result.record.currentVersion}，关联项目将按各自版本策略解析到该版本。`,
        );
      } catch (cause) {
        setPublishError(getErrorMessage(cause));
      } finally {
        setPublishing(false);
      }
    },
    [assetId, save],
  );

  const history = useMemo<HistoryApi<T>>(
    () => ({
      canUndo: rawHistory.canUndo,
      canRedo: rawHistory.canRedo,
      commit: (updater, commitOptions) =>
        rawCommit((prev) => (prev === null ? prev : updater(prev)), commitOptions),
      replace: (updater) => rawReplace((prev) => (prev === null ? prev : updater(prev))),
      reset: (value) => rawReset(value),
      undo: rawHistory.undo,
      redo: rawHistory.redo,
    }),
    [rawHistory.canUndo, rawHistory.canRedo, rawHistory.undo, rawHistory.redo, rawCommit, rawReplace, rawReset],
  );

  return {
    detail,
    record: detail?.record ?? null,
    doc,
    loading,
    loadError,
    actionError,
    setActionError,
    history,
    save,
    localDraft,
    restoreLocalDraft,
    discardLocalDraft,
    update,
    uploadImage,
    publish,
    publishing,
    publishResult,
    setPublishResult,
    publishError,
    setPublishError,
  };
}
