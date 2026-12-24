import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ASSET_KIND_LABELS,
  type AssetGroupSummary,
  type AssetKind,
  type AssetRecord,
} from '@animation/shared';
import ActionMenu from '../components/ActionMenu';
import Button from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import Modal from '../components/Modal';
import { ErrorBanner, Field, NoticeBanner, SelectField } from '../components/fields';
import { getErrorMessage, libraryApi } from '../lib/api';
import { downloadBase64, fileToBase64 } from '../lib/files';
import { formatDateTime, formatRelativeTime } from '../lib/format';

const KIND_TABS: Array<{ value: 'all' | AssetKind; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'character', label: '人物' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
];

function editorPath(record: Pick<AssetRecord, 'assetId' | 'kind'>): string {
  return `/library/${record.kind === 'character' ? 'characters' : record.kind === 'scene' ? 'scenes' : 'props'}/${record.assetId}`;
}

const KIND_TONES: Record<AssetKind, string> = {
  character: 'border-accent/50 text-accent',
  scene: 'border-success/50 text-success',
  prop: 'border-warning/50 text-warning',
};

interface AssetVersionBadgeProps {
  record: AssetRecord;
}

function AssetVersionBadge({ record }: AssetVersionBadgeProps) {
  if (record.currentVersion === 0) {
    return <span className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted">未发布</span>;
  }
  return (
    <span className="rounded border border-success/50 px-1.5 py-0.5 text-[11px] text-success">
      已发布 v{record.currentVersion}
    </span>
  );
}

/** 素材组与素材库管理（PRD 9.1 / 9.2）：分组 CRUD、复制、ZIP 导出导入、素材创建与删除。 */
export default function AssetGroupsPage() {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<AssetGroupSummary[]>([]);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | AssetKind>('all');

  const [groupModal, setGroupModal] = useState<{ mode: 'create' | 'edit'; groupId?: string } | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupDescription, setGroupDescription] = useState('');
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupModalError, setGroupModalError] = useState<string | null>(null);

  const [copyTarget, setCopyTarget] = useState<AssetGroupSummary | null>(null);
  const [copyName, setCopyName] = useState('');
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [deleteGroupTarget, setDeleteGroupTarget] = useState<AssetGroupSummary | null>(null);
  const [deleteGroupBusy, setDeleteGroupBusy] = useState(false);
  const [deleteGroupError, setDeleteGroupError] = useState<string | null>(null);

  const [deleteAssetTarget, setDeleteAssetTarget] = useState<AssetRecord | null>(null);
  const [deleteAssetBusy, setDeleteAssetBusy] = useState(false);
  const [deleteAssetError, setDeleteAssetError] = useState<string | null>(null);

  const [newAssetOpen, setNewAssetOpen] = useState(false);
  const [newAssetKind, setNewAssetKind] = useState<AssetKind>('character');
  const [newAssetName, setNewAssetName] = useState('');
  const [newAssetSaving, setNewAssetSaving] = useState(false);
  const [newAssetError, setNewAssetError] = useState<string | null>(null);

  const [exportingGroupId, setExportingGroupId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async (preferGroupId?: string): Promise<void> => {
    const [nextGroups, nextAssets] = await Promise.all([libraryApi.listGroups(), libraryApi.listAssets()]);
    setGroups(nextGroups);
    setAssets(nextAssets);
    setSelectedGroupId((prev) => {
      const preferred = preferGroupId ?? prev;
      if (preferred && nextGroups.some((group) => group.groupId === preferred)) return preferred;
      return nextGroups[0]?.groupId ?? null;
    });
  }, []);

  useEffect(() => {
    let active = true;
    reload()
      .catch((cause) => {
        if (active) setPageError(getErrorMessage(cause));
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const selectedGroup = useMemo(
    () => groups.find((group) => group.groupId === selectedGroupId) ?? null,
    [groups, selectedGroupId],
  );

  const groupAssets = useMemo(() => {
    if (!selectedGroupId) return [];
    return assets
      .filter((asset) => asset.groupId === selectedGroupId)
      .filter((asset) => kindFilter === 'all' || asset.kind === kindFilter)
      .slice()
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }, [assets, selectedGroupId, kindFilter]);

  const runAction = async (action: () => Promise<void>): Promise<void> => {
    setPageError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setPageError(getErrorMessage(cause));
    }
  };

  const openCreateGroup = (): void => {
    setGroupModal({ mode: 'create' });
    setGroupName('');
    setGroupDescription('');
    setGroupModalError(null);
  };

  const openEditGroup = (group: AssetGroupSummary): void => {
    setGroupModal({ mode: 'edit', groupId: group.groupId });
    setGroupName(group.name);
    setGroupDescription(group.description);
    setGroupModalError(null);
  };

  const submitGroup = async (): Promise<void> => {
    if (!groupModal) return;
    const name = groupName.trim();
    if (!name) {
      setGroupModalError('请输入素材组名称。');
      return;
    }
    setGroupSaving(true);
    setGroupModalError(null);
    try {
      if (groupModal.mode === 'create') {
        const group = await libraryApi.createGroup({ name, description: groupDescription.trim() });
        await reload(group.groupId);
        setNotice(`已创建素材组「${group.name}」。`);
      } else if (groupModal.groupId) {
        const group = await libraryApi.updateGroup(groupModal.groupId, {
          name,
          description: groupDescription.trim(),
        });
        await reload(group.groupId);
        setNotice(`已保存素材组「${group.name}」。`);
      }
      setGroupModal(null);
    } catch (cause) {
      setGroupModalError(getErrorMessage(cause));
    } finally {
      setGroupSaving(false);
    }
  };

  const openCopyGroup = (group: AssetGroupSummary): void => {
    setCopyTarget(group);
    setCopyName(`${group.name} 副本`);
    setCopyError(null);
  };

  const submitCopy = async (): Promise<void> => {
    if (!copyTarget) return;
    setCopying(true);
    setCopyError(null);
    try {
      const group = await libraryApi.copyGroup(copyTarget.groupId, { name: copyName.trim() || undefined });
      await reload(group.groupId);
      setCopyTarget(null);
      setNotice(`已复制素材组为「${group.name}」，新副本中的素材保持未发布状态，需检查后发布。`);
    } catch (cause) {
      setCopyError(getErrorMessage(cause));
    } finally {
      setCopying(false);
    }
  };

  const exportGroup = async (group: AssetGroupSummary): Promise<void> => {
    setExportingGroupId(group.groupId);
    await runAction(async () => {
      try {
        const transfer = await libraryApi.exportGroup(group.groupId);
        downloadBase64(transfer.filename, transfer.base64, 'application/zip');
        setNotice(
          `已导出「${transfer.summary.groupName}」：${transfer.summary.assetCount} 个素材、${transfer.summary.fileCount} 个文件。`,
        );
      } finally {
        setExportingGroupId(null);
      }
    });
  };

  const importGroup = async (file: File): Promise<void> => {
    setImporting(true);
    setPageError(null);
    setNotice(null);
    try {
      const base64 = await fileToBase64(file);
      const result = await libraryApi.importGroup({ filename: file.name, base64 });
      await reload(result.group.groupId);
      setKindFilter('all');
      setNotice(
        `已导入素材组「${result.group.name}」：${result.assets.length} 个素材。导入的素材为未发布工作副本，请逐个检查并发布。`,
      );
    } catch (cause) {
      setPageError(getErrorMessage(cause));
    } finally {
      setImporting(false);
    }
  };

  const confirmDeleteGroup = async (): Promise<void> => {
    if (!deleteGroupTarget) return;
    setDeleteGroupBusy(true);
    setDeleteGroupError(null);
    try {
      await libraryApi.deleteGroup(deleteGroupTarget.groupId);
      await reload();
      setNotice(`已删除素材组「${deleteGroupTarget.name}」。`);
      setDeleteGroupTarget(null);
    } catch (cause) {
      setDeleteGroupError(getErrorMessage(cause));
    } finally {
      setDeleteGroupBusy(false);
    }
  };

  const confirmDeleteAsset = async (): Promise<void> => {
    if (!deleteAssetTarget) return;
    setDeleteAssetBusy(true);
    setDeleteAssetError(null);
    try {
      await libraryApi.deleteAsset(deleteAssetTarget.assetId);
      await reload(selectedGroupId ?? undefined);
      setNotice(`已删除素材「${deleteAssetTarget.name}」。`);
      setDeleteAssetTarget(null);
    } catch (cause) {
      setDeleteAssetError(getErrorMessage(cause));
    } finally {
      setDeleteAssetBusy(false);
    }
  };

  const openNewAsset = (): void => {
    setNewAssetKind(kindFilter === 'all' ? 'character' : kindFilter);
    setNewAssetName('');
    setNewAssetError(null);
    setNewAssetOpen(true);
  };

  const submitNewAsset = async (): Promise<void> => {
    if (!selectedGroup) return;
    const name = newAssetName.trim();
    if (!name) {
      setNewAssetError('请输入素材名称。');
      return;
    }
    setNewAssetSaving(true);
    setNewAssetError(null);
    try {
      const detail = await libraryApi.createAsset({ kind: newAssetKind, name, groupId: selectedGroup.groupId });
      setNewAssetOpen(false);
      navigate(editorPath({ assetId: detail.record.assetId, kind: detail.record.kind }));
    } catch (cause) {
      setNewAssetError(getErrorMessage(cause));
    } finally {
      setNewAssetSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 px-8 pb-4 pt-8">
        <div>
          <h1 className="text-xl font-semibold text-ink">素材组管理</h1>
          <p className="mt-1 text-xs leading-5 text-muted">
            素材按组归档；组内素材只有「发布版本」后才会被关联项目使用。工作副本自动保存不会升级版本，发布才产生不可变版本。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void importGroup(file);
            }}
          />
          <Button variant="secondary" loading={importing} onClick={() => importInputRef.current?.click()}>
            导入素材包（ZIP）
          </Button>
          <Button variant="primary" onClick={openCreateGroup}>
            新建素材组
          </Button>
        </div>
      </header>

      <div className="shrink-0 space-y-2 px-8">
        <ErrorBanner message={pageError} onClose={() => setPageError(null)} />
        {notice && (
          <NoticeBanner tone="success">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" className="shrink-0 text-xs opacity-80 hover:opacity-100" onClick={() => setNotice(null)}>
                ×
              </button>
            </div>
          </NoticeBanner>
        )}
      </div>

      <div className="flex min-h-0 flex-1 gap-4 px-8 pb-8 pt-4">
        <aside className="panel-surface w-[300px] shrink-0 overflow-y-auto rounded-lg">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-sm font-medium text-ink">素材组（{groups.length}）</h2>
          </div>
          {loading && !loaded && <p className="px-4 py-3 text-xs text-muted">正在加载…</p>}
          {loaded && groups.length === 0 && (
            <p className="px-4 py-6 text-center text-xs leading-5 text-muted">还没有素材组，点击右上角「新建素材组」或导入素材包。</p>
          )}
          <ul>
            {groups.map((group) => {
              const active = group.groupId === selectedGroupId;
              return (
                <li key={group.groupId} className={`border-b border-line last:border-b-0 ${active ? 'bg-subtle' : ''}`}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedGroupId(group.groupId)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') setSelectedGroupId(group.groupId);
                    }}
                    className={`flex cursor-pointer items-start gap-2 px-4 py-3 ${active ? '' : 'hover:bg-subtle/60'}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className={`truncate text-sm ${active ? 'text-ink' : 'text-ink/90'}`} title={group.name}>
                        {group.name}
                      </p>
                      {group.description && (
                        <p className="mt-0.5 line-clamp-2 break-words text-[11px] leading-4 text-muted" title={group.description}>
                          {group.description}
                        </p>
                      )}
                      <p className="mt-1 text-[11px] text-muted">
                        人物 {group.characterCount} · 场景 {group.sceneCount} · 道具 {group.propCount}
                      </p>
                      {group.projectNames.length > 0 && (
                        <p className="mt-0.5 truncate text-[11px] text-muted" title={group.projectNames.join('、')}>
                          被引用项目：{group.projectNames.join('、')}
                        </p>
                      )}
                    </div>
                    <ActionMenu
                      label="操作"
                      className="mt-0.5"
                      items={[
                        { key: 'edit', label: '编辑信息', onClick: () => openEditGroup(group) },
                        { key: 'copy', label: '复制素材组', onClick: () => openCopyGroup(group) },
                        {
                          key: 'export',
                          label: exportingGroupId === group.groupId ? '正在导出…' : '导出 ZIP 素材包',
                          disabled: exportingGroupId === group.groupId,
                          onClick: () => void exportGroup(group),
                        },
                        {
                          key: 'delete',
                          label: '删除素材组',
                          danger: true,
                          onClick: () => {
                            setDeleteGroupError(null);
                            setDeleteGroupTarget(group);
                          },
                        },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>

        <section className="panel-surface flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg">
          {!selectedGroup && (
            <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted">
              选择左侧素材组，查看并管理组内素材。
            </div>
          )}
          {selectedGroup && (
            <>
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <h2 className="truncate text-base font-medium text-ink">{selectedGroup.name}</h2>
                  <p className="mt-0.5 break-words text-xs leading-5 text-muted">
                    {selectedGroup.description || '暂无说明'}
                    <span className="ml-2 text-[11px]">更新于 {formatDateTime(selectedGroup.updatedAt)}</span>
                  </p>
                </div>
                <Button variant="primary" onClick={openNewAsset}>
                  新建素材
                </Button>
              </div>
              <div className="flex shrink-0 items-center gap-1 border-b border-line px-4 py-2">
                {KIND_TABS.map((tab) => (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => setKindFilter(tab.value)}
                    className={`rounded px-3 py-1.5 text-xs ${
                      kindFilter === tab.value ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle/60 hover:text-ink'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {groupAssets.length === 0 ? (
                  <p className="px-4 py-10 text-center text-xs leading-5 text-muted">
                    {kindFilter === 'all' ? '该素材组还没有素材，点击「新建素材」开始。' : '没有符合条件的素材。'}
                  </p>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-panel text-muted">
                      <tr className="border-b border-line">
                        <th className="px-4 py-2 font-normal">名称</th>
                        <th className="w-20 px-2 py-2 font-normal">类型</th>
                        <th className="w-32 px-2 py-2 font-normal">版本状态</th>
                        <th className="w-36 px-2 py-2 font-normal">最近修改</th>
                        <th className="w-44 px-4 py-2 text-right font-normal">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupAssets.map((asset) => (
                        <tr key={asset.assetId} className="border-b border-line last:border-b-0 hover:bg-subtle/40">
                          <td className="max-w-0 px-4 py-2.5">
                            <p className="truncate text-sm text-ink" title={asset.name}>
                              {asset.name}
                            </p>
                            {asset.description && (
                              <p className="mt-0.5 truncate text-[11px] text-muted" title={asset.description}>
                                {asset.description}
                              </p>
                            )}
                          </td>
                          <td className="px-2 py-2.5">
                            <span className={`rounded border px-1.5 py-0.5 text-[11px] ${KIND_TONES[asset.kind]}`}>
                              {ASSET_KIND_LABELS[asset.kind]}
                            </span>
                          </td>
                          <td className="px-2 py-2.5">
                            <AssetVersionBadge record={asset} />
                            <p className="mt-1 text-[11px] text-muted">{asset.versions.length} 个历史版本</p>
                          </td>
                          <td className="px-2 py-2.5">
                            <p className="text-ink">{formatRelativeTime(asset.draftUpdatedAt ?? asset.updatedAt)}</p>
                            <p className="mt-0.5 text-[11px] text-muted">{formatDateTime(asset.updatedAt)}</p>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex justify-end gap-2">
                              <Button variant="secondary" className="h-8 px-2.5 text-xs" onClick={() => navigate(editorPath(asset))}>
                                编辑
                              </Button>
                              <Button
                                variant="ghost"
                                className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                                onClick={() => {
                                  setDeleteAssetError(null);
                                  setDeleteAssetTarget(asset);
                                }}
                              >
                                删除
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <Modal
        open={groupModal !== null}
        title={groupModal?.mode === 'create' ? '新建素材组' : '编辑素材组'}
        onClose={() => {
          if (!groupSaving) setGroupModal(null);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setGroupModal(null)} disabled={groupSaving}>
              取消
            </Button>
            <Button variant="primary" loading={groupSaving} onClick={() => void submitGroup()}>
              {groupModal?.mode === 'create' ? '创建' : '保存'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ErrorBanner message={groupModalError} onClose={() => setGroupModalError(null)} />
          <Field label="素材组名称">
            <input
              className="field-input"
              value={groupName}
              maxLength={80}
              autoFocus
              onChange={(event) => setGroupName(event.target.value)}
            />
          </Field>
          <Field label="说明">
            <textarea
              className="field-input min-h-[76px]"
              value={groupDescription}
              maxLength={500}
              onChange={(event) => setGroupDescription(event.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={copyTarget !== null}
        title="复制素材组"
        onClose={() => {
          if (!copying) setCopyTarget(null);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCopyTarget(null)} disabled={copying}>
              取消
            </Button>
            <Button variant="primary" loading={copying} onClick={() => void submitCopy()}>
              复制
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ErrorBanner message={copyError} onClose={() => setCopyError(null)} />
          <p className="text-xs leading-5 text-muted">
            将复制「{copyTarget?.name}」下的全部素材（描述符、工作副本文件与发布历史）。副本为独立素材，互不影响。
          </p>
          <Field label="新素材组名称">
            <input className="field-input" value={copyName} maxLength={80} onChange={(event) => setCopyName(event.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={newAssetOpen}
        title={`新建素材 · ${selectedGroup?.name ?? ''}`}
        onClose={() => {
          if (!newAssetSaving) setNewAssetOpen(false);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewAssetOpen(false)} disabled={newAssetSaving}>
              取消
            </Button>
            <Button variant="primary" loading={newAssetSaving} onClick={() => void submitNewAsset()}>
              创建并编辑
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ErrorBanner message={newAssetError} onClose={() => setNewAssetError(null)} />
          <SelectField
            label="素材类型"
            value={newAssetKind}
            onChange={(value) => setNewAssetKind(value as AssetKind)}
            options={[
              { value: 'character', label: '人物（图片模式 / 骨骼模式）' },
              { value: 'scene', label: '场景（背景图）' },
              { value: 'prop', label: '道具（主图、锚点、遮挡层）' },
            ]}
          />
          <Field label="素材名称" hint="剧本匹配按名称精确匹配角色，建议与剧本中的角色名一致。">
            <input
              className="field-input"
              value={newAssetName}
              maxLength={80}
              autoFocus
              onChange={(event) => setNewAssetName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitNewAsset();
              }}
            />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteGroupTarget !== null}
        title="删除素材组"
        danger
        busy={deleteGroupBusy}
        confirmLabel="确认删除"
        message={
          <div className="space-y-2">
            <p>
              确定删除素材组「{deleteGroupTarget?.name ?? ''}」吗？只有不包含任何素材、且未被项目关联或引用的素材组才能删除。
            </p>
            <ErrorBanner message={deleteGroupError} onClose={() => setDeleteGroupError(null)} />
          </div>
        }
        onConfirm={() => void confirmDeleteGroup()}
        onClose={() => {
          if (!deleteGroupBusy) setDeleteGroupTarget(null);
        }}
      />

      <ConfirmDialog
        open={deleteAssetTarget !== null}
        title="删除素材"
        danger
        busy={deleteAssetBusy}
        confirmLabel="确认删除"
        message={
          <div className="space-y-2">
            <p>
              确定删除{deleteAssetTarget ? ASSET_KIND_LABELS[deleteAssetTarget.kind] : ''}素材「{deleteAssetTarget?.name ?? ''}」吗？其工作副本、历史版本与文件都会被删除；被项目引用的素材不能删除。
            </p>
            <ErrorBanner message={deleteAssetError} onClose={() => setDeleteAssetError(null)} />
          </div>
        }
        onConfirm={() => void confirmDeleteAsset()}
        onClose={() => {
          if (!deleteAssetBusy) setDeleteAssetTarget(null);
        }}
      />
    </div>
  );
}
