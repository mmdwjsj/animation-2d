import {
  ASSET_HEALTH_LABELS,
  ASSET_KIND_LABELS,
  type AssetGroupSummary,
  type AssetKind,
  type AssetSourceType,
  type ProjectResourceItem,
  type ProjectResourceSource,
  type ProjectResourcesResponse,
} from '@animation/shared';
import { useCallback, useEffect, useState } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import ImportDialog from '../asset-library/ImportDialog';
import { assetGroupApi, getErrorMessage, workbenchApi } from '../../lib/api';

const SOURCE_TABS: ProjectResourceSource[] = ['global', 'project', 'new', 'import'];
/** V1.2.2：不再向用户展示「全局素材库 / 项目独立素材库」两套并行入口。 */
const SOURCE_LABELS: Record<ProjectResourceSource, string> = {
  global: '已关联素材组',
  project: '项目专属素材',
  new: '新建素材',
  import: '导入素材',
};

const openGroupManager = (): void => {
  window.open('/asset-groups', '_blank', 'noopener');
};

const HEALTH_CLASS: Record<ProjectResourceItem['health'], string> = {
  complete: 'text-success',
  partial: 'text-warning',
  unconfigured: 'text-muted',
  file_error: 'text-danger',
};

/**
 * V1.2 阶段六：工作台资源选择器（PRD 9.2 / 11.2）。
 * 四种来源：全局素材库、项目素材库、新建项目素材、导入新素材。
 * 弹窗始终叠在工作台上，添加成功后只刷新列表，不改动当前项目 / 场景 / 舞台状态。
 */
export default function ResourceSelector({
  open,
  projectId,
  kind,
  onClose,
  onChanged,
}: {
  open: boolean;
  projectId: string;
  kind: AssetKind;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<ProjectResourceSource>('global');
  const [data, setData] = useState<ProjectResourcesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [linkedGroups, setLinkedGroups] = useState<AssetGroupSummary[]>([]);
  const [groupId, setGroupId] = useState('');
  const [form, setForm] = useState({ name: '', category: '', description: '' });

  const load = useCallback(async () => {
    try {
      const [next, linked] = await Promise.all([
        workbenchApi.resources(projectId, kind),
        assetGroupApi.projectGroups(projectId),
      ]);
      setData(next);
      setLinkedGroups(linked.groups);
      setGroupId((current) => current || linked.groups[0]?.groupId || '');
      setError(null);
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  }, [projectId, kind]);

  useEffect(() => {
    if (!open) return;
    setTab('global');
    setForm({ name: '', category: '', description: '' });
    void load();
  }, [open, load]);

  const handleAdd = async (item: ProjectResourceItem): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await workbenchApi.addResource(projectId, {
        source: item.sourceType === 'global' ? 'global' : 'project',
        kind,
        assetId: item.assetId,
      });
      await load();
      onChanged();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (): Promise<void> => {
    if (form.name.trim() === '') {
      setError('名称不能为空。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await workbenchApi.addResource(projectId, {
        source: 'new',
        kind,
        name: form.name.trim(),
        ...(form.category.trim() ? { category: form.category.trim() } : {}),
        description: form.description,
      });
      setForm({ name: '', category: '', description: '' });
      await load();
      onChanged();
      setTab('project');
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const linkedIds = new Set(linkedGroups.map((group) => group.groupId));
  const items = (data?.items ?? []).filter((item) => {
    if (tab === 'global') {
      return (item.groupId === '' || linkedIds.has(item.groupId)) && (!groupId || item.groupId === groupId || item.groupId === '');
    }
    return tab === 'project' ? item.sourceType === 'project' : false;
  });

  return (
    <>
      <Modal open={open} title={`添加${ASSET_KIND_LABELS[kind]}资源`} onClose={onClose} widthClass="w-[760px]">
        <div className="flex gap-1 border-b border-line">
          {SOURCE_TABS.map((source) => (
            <button
              key={source}
              type="button"
              data-testid={`selector-tab-${source}`}
              onClick={() => setTab(source)}
              className={`h-9 px-4 text-sm ${tab === source ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}
            >
              {SOURCE_LABELS[source]}
            </button>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-line bg-subtle px-3 py-2 text-xs">
          <span className="text-muted">已关联素材组：{linkedGroups.length} 个</span>
          <select
            className="field-input h-8 w-[180px]"
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
            data-testid="selector-group-filter"
          >
            <option value="">全部已关联组</option>
            {linkedGroups.map((group) => (
              <option key={group.groupId} value={group.groupId}>{group.name}</option>
            ))}
          </select>
          <Button onClick={openGroupManager}>关联更多素材组</Button>
          <Button onClick={openGroupManager}>新建素材组</Button>
          <span className="text-muted">素材组管理在新标签页打开，工作台状态保持不丢。</span>
        </div>
        {linkedGroups.length === 0 && (
          <div className="mt-3 rounded border border-warning bg-panel px-3 py-3 text-xs leading-6 text-warning">
            当前项目尚未关联任何素材组，工作台没有可选素材。请先「关联更多素材组」或「新建素材组」。
          </div>
        )}

        {error && (
          <div className="mt-4 rounded border border-danger bg-panel px-3 py-2 text-xs text-danger" data-testid="selector-error">
            {error}
          </div>
        )}

        {(tab === 'global' || tab === 'project') && (
          <div className="mt-4">
            <p className="mb-3 text-xs leading-5 text-muted">
              从当前项目已关联的素材组中选择素材并添加到工作台。
              添加时会固定当前版本，组内素材之后更新不会自动改变本项目。
            </p>
            {!data && !error && <p className="text-sm text-muted">正在读取素材库…</p>}
            {data && items.length === 0 && (
              <p className="rounded border border-dashed border-line bg-panel px-6 py-10 text-center text-sm text-muted">
                该来源暂无{ASSET_KIND_LABELS[kind]}素材。
              </p>
            )}
            {data && items.length > 0 && (
              <div className="grid max-h-[46vh] grid-cols-2 gap-3 overflow-y-auto pr-1" data-testid="selector-list">
                {items.map((item) => (
                  <ResourceCard
                    key={`${item.sourceType}:${item.assetId}`}
                    item={item}
                    busy={busy}
                    groupName={linkedGroups.find((group) => group.groupId === item.groupId)?.name ?? '未分组'}
                    onAdd={() => void handleAdd(item)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'new' && (
          <div className="mt-4 space-y-4">
            <p className="text-xs leading-5 text-muted">
              新建{ASSET_KIND_LABELS[kind]}草稿并立即添加为工作台实例，素材归入本项目的专属素材组。稍后可在素材组管理里完善图片。
            </p>
            <div>
              <label className="field-label" htmlFor="selector-new-name">名称（必填）</label>
              <input id="selector-new-name" className="field-input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：客厅夜景" />
            </div>
            <div>
              <label className="field-label" htmlFor="selector-new-category">分类（可选）</label>
              <input id="selector-new-category" className="field-input" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} />
            </div>
            <div>
              <label className="field-label" htmlFor="selector-new-desc">描述（可选）</label>
              <input id="selector-new-desc" className="field-input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </div>
            <Button variant="primary" loading={busy} onClick={() => void handleCreate()} data-testid="selector-create">
              新建并添加
            </Button>
          </div>
        )}

        {tab === 'import' && (
          <div className="mt-4 space-y-3">
            <p className="text-xs leading-5 text-muted">
              导入 ZIP 素材包到指定素材组；导入完成后在「已关联素材组」页签即可添加到工作台。
              重名素材不会被覆盖，可跳过、重命名或创建副本。
            </p>
            <Button onClick={() => setImportOpen(true)} data-testid="selector-open-import">打开 ZIP 导入</Button>
            <p className="text-xs text-muted">已识别素材：{data?.items.length ?? 0} 个 · 当前项目实例：{data?.instances.length ?? 0} 个</p>
          </div>
        )}
      </Modal>

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          void load();
          onChanged();
        }}
        defaultKind={kind}
        groupId={groupId || undefined}
      />
    </>
  );
}

function ResourceCard({
  item,
  busy,
  groupName,
  onAdd,
}: {
  item: ProjectResourceItem;
  busy: boolean;
  groupName: string;
  onAdd: () => void;
}) {
  return (
    <div className="panel-surface rounded-lg p-3" data-testid={`selector-item-${item.assetId}`}>
      <div className="flex h-[96px] gap-3">
        <div className="flex w-[72px] shrink-0 items-center justify-center overflow-hidden rounded bg-page">
          {item.previewUrl ? (
            <img
              src={item.previewUrl}
              alt={item.name}
              className="h-full w-full object-contain"
              onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
            />
          ) : (
            <span className="text-[10px] text-muted">无图片</span>
          )}
        </div>
        <div className="min-w-0 flex-1 text-[11px] leading-5">
          <p className="truncate text-sm font-medium text-ink" title={item.name}>{item.name}</p>
          <p className="truncate text-muted" title={item.assetId}>{groupName} · {item.assetId}</p>
          <p className="text-muted">当前 v{item.latestVersion} · 固定 {item.fixedVersion === null ? '未添加' : `v${item.fixedVersion}`}</p>
          <p className="text-muted">本项目实例：{item.instanceCount} 个 · 分类：{item.category}</p>
          <p className={HEALTH_CLASS[item.health]}>状态：{ASSET_HEALTH_LABELS[item.health]}</p>
          {item.outdated && <p className="text-warning">组内素材已更新，可主动更新项目引用版本</p>}
        </div>
      </div>
      <div className="mt-2 flex justify-end border-t border-line pt-2">
        <Button variant="primary" disabled={busy} onClick={onAdd} data-testid={`selector-add-${item.assetId}`}>
          添加到工作台
        </Button>
      </div>
    </div>
  );
}

/** 供资源面板复用：按固定版本生成实例图片地址。 */
export function instancePreviewUrl(
  projectId: string,
  instance: { assetId: string; sourceType: AssetSourceType; assetVersion: number },
): string {
  const params = new URLSearchParams({
    source: instance.sourceType,
    version: String(instance.assetVersion),
  });
  if (instance.sourceType === 'project') params.set('projectId', projectId);
  return `/api/library/assets/${encodeURIComponent(instance.assetId)}/preview?${params.toString()}`;
}
