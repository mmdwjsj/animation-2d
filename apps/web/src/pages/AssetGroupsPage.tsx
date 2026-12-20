import type { AssetGroupSummary, AssetRecord, Project, ProjectAssetGroupsResponse } from '@animation/shared';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import HelpLink from '../components/HelpLink';
import Modal from '../components/Modal';
import { assetGroupApi, getErrorMessage, libraryApi, projectsApi } from '../lib/api';

/** V1.2.2 素材组管理：统一的新建/编辑/复制/删除/排序/关联入口（PRD 9 / 23）。 */
export default function AssetGroupsPage() {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<AssetGroupSummary[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [linkState, setLinkState] = useState<ProjectAssetGroupsResponse | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AssetGroupSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AssetGroupSummary | null>(null);
  const [form, setForm] = useState({ name: '', description: '', cover: '', sortOrder: '0' });
  const [copyAssetOpen, setCopyAssetOpen] = useState(false);
  const [copyForm, setCopyForm] = useState({ sourceGroup: '', assetId: '', targetGroup: '', name: '' });
  const [sourceAssets, setSourceAssets] = useState<AssetRecord[]>([]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, projectList] = await Promise.all([assetGroupApi.list(), projectsApi.list()]);
      setGroups(list);
      setProjects(projectList);
      setSelectedProject((current) => current || projectList[0]?.id || '');
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedProject) {
      setLinkState(null);
      return;
    }
    void assetGroupApi.projectGroups(selectedProject)
      .then(setLinkState)
      .catch((cause) => setError(getErrorMessage(cause)));
  }, [selectedProject]);

  useEffect(() => {
    if (!copyForm.sourceGroup) {
      setSourceAssets([]);
      return;
    }
    void assetGroupApi.assets(copyForm.sourceGroup)
      .then((items) => setSourceAssets(items.map((item) => item.asset)))
      .catch(() => setSourceAssets([]));
  }, [copyForm.sourceGroup]);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await load();
      if (selectedProject) setLinkState(await assetGroupApi.projectGroups(selectedProject));
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openCreate = (): void => {
    setForm({ name: '', description: '', cover: '', sortOrder: String(groups?.length ?? 0) });
    setError(null);
    setCreateOpen(true);
  };

  const handleCreate = (): Promise<void> => run(async () => {
    if (form.name.trim() === '') throw new Error('素材组名称不能为空。');
    await assetGroupApi.create({
      name: form.name.trim(),
      description: form.description,
      cover: form.cover || undefined,
      sortOrder: Number.isInteger(Number(form.sortOrder)) ? Number(form.sortOrder) : undefined,
    });
    setCreateOpen(false);
  });

  const openEdit = (group: AssetGroupSummary): void => {
    setEditTarget(group);
    setForm({ name: group.name, description: group.description, cover: group.cover, sortOrder: String(group.sortOrder) });
    setError(null);
  };

  const handleEdit = (): Promise<void> => run(async () => {
    if (!editTarget) return;
    if (form.name.trim() === '') throw new Error('素材组名称不能为空。');
    await assetGroupApi.update(editTarget.groupId, {
      name: form.name.trim(),
      description: form.description,
      cover: form.cover,
      sortOrder: Number.isInteger(Number(form.sortOrder)) ? Number(form.sortOrder) : undefined,
    });
    setEditTarget(null);
  });

  const handleCopy = (group: AssetGroupSummary): Promise<void> => run(async () => {
    const result = await assetGroupApi.copy(group.groupId);
    setNotice(`已复制素材组「${result.group.name}」，复制素材 ${result.copiedAssets} 个。`);
  });

  const handleDelete = (): Promise<void> => run(async () => {
    if (!deleteTarget) return;
    const result = await assetGroupApi.remove(deleteTarget.groupId);
    setDeleteTarget(null);
    setNotice(`已删除素材组，${result.movedAssets} 个素材已转移到默认组，文件未被删除。`);
  });

  const handleLink = (groupId: string): Promise<void> => run(async () => {
    if (!selectedProject) return;
    setLinkState(await assetGroupApi.linkProject(selectedProject, groupId));
  });

  const handleUnlink = (groupId: string): Promise<void> => run(async () => {
    if (!selectedProject) return;
    setLinkState(await assetGroupApi.unlinkProject(selectedProject, groupId));
  });

  const handleCopyAsset = (): Promise<void> => run(async () => {
    if (!copyForm.assetId || !copyForm.targetGroup) throw new Error('请选择素材与目标素材组。');
    const source = sourceAssets.find((asset) => asset.id === copyForm.assetId);
    await libraryApi.copy(
      copyForm.assetId,
      'global',
      copyForm.name.trim() || undefined,
      undefined,
      copyForm.targetGroup,
      source?.sourceType === 'project' ? source.projectId : undefined,
    );
    setCopyAssetOpen(false);
    setCopyForm({ sourceGroup: '', assetId: '', targetGroup: '', name: '' });
    setNotice('素材副本已创建，副本拥有独立 ID 与文件，可让单个项目改用副本。');
  });

  const visible = (groups ?? []).filter((group) => {
    const keyword = search.trim().toLowerCase();
    return keyword === '' || `${group.name} ${group.groupId} ${group.description}`.toLowerCase().includes(keyword);
  });

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink">素材组管理</h1>
          <p className="mt-2 text-sm leading-6 text-muted">
            所有人物、场景、道具都属于素材组；项目关联一个或多个素材组后即可使用组内素材，组内素材可被多个项目共享。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <HelpLink section="groups" label="素材组说明" />
          <input
            className="field-input w-[200px] shrink-0"
            placeholder="搜索组名 / ID"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button className="shrink-0" onClick={() => setCopyAssetOpen(true)}>复制素材到组</Button>
          <Button className="shrink-0" variant="primary" onClick={openCreate}>新建素材组</Button>
          <Button className="shrink-0" onClick={() => void load()}>刷新</Button>
        </div>
      </div>

      {notice && (
        <div className="mt-4 rounded border border-success px-4 py-3 text-sm text-success">{notice}</div>
      )}
      {error && (
        <div className="mt-4 rounded border border-danger bg-panel px-4 py-3 text-sm text-danger">{error}</div>
      )}
      {groups === null && !error && <p className="mt-8 text-sm text-muted">正在读取素材组…</p>}

      <div className="mt-6 grid grid-cols-3 gap-3">
        {visible.map((group) => (
          <div key={group.groupId} className="panel-surface rounded-lg p-4" data-testid={`group-${group.groupId}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink" title={group.name}>{group.name}</p>
                <p className="mt-1 truncate text-xs text-muted" title={group.groupId}>ID：{group.groupId}</p>
              </div>
              {group.isDefault && <span className="shrink-0 rounded border border-line px-2 py-0.5 text-xs text-muted">默认组</span>}
            </div>
            <div className="mt-3 space-y-1 text-xs leading-5 text-muted">
              <p>素材：{group.assetCount} 个（人物 {group.characterCount} · 场景 {group.sceneCount} · 道具 {group.propCount}）</p>
              <p>关联项目：{group.projectIds.length} 个{group.projectNames.length ? `（${group.projectNames.join('、')}）` : ''}</p>
              <p>排序：{group.sortOrder} · 更新：{new Date(group.updatedAt).toLocaleString('zh-CN')}</p>
              {group.description && <p className="truncate" title={group.description}>说明：{group.description}</p>}
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
              <Button variant="primary" onClick={() => navigate(`/library?groupId=${encodeURIComponent(group.groupId)}`)}>
                查看组内素材
              </Button>
              <Button onClick={() => openEdit(group)}>编辑</Button>
              <Button disabled={busy} onClick={() => void handleCopy(group)}>复制组</Button>
              {!group.isDefault && (
                <Button variant="danger" disabled={busy} onClick={() => setDeleteTarget(group)}>删除</Button>
              )}
            </div>
          </div>
        ))}
        {groups !== null && visible.length === 0 && (
          <div className="col-span-3 rounded border border-dashed border-line bg-panel px-6 py-10 text-center text-sm text-muted">
            没有匹配的素材组，点击「新建素材组」开始。
          </div>
        )}
      </div>

      <section className="mt-8 rounded-lg border border-line bg-panel p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-ink">项目关联素材组</h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              关联只建立引用关系，不复制组内素材；解除关联不会删除素材组或素材。工作台只能使用已关联组中的素材。
            </p>
          </div>
          <select
            className="field-input w-[240px]"
            value={selectedProject}
            onChange={(event) => setSelectedProject(event.target.value)}
            data-testid="group-project-select"
          >
            {projects.length === 0 && <option value="">暂无项目</option>}
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </div>
        {selectedProject && linkState && (
          <div className="mt-4 grid grid-cols-2 gap-4">
            <div>
              <p className="field-label">已关联（{linkState.groups.length}）</p>
              <div className="space-y-2">
                {linkState.groups.length === 0 && <p className="text-xs text-muted">尚未关联任何素材组，工作台将没有可选素材。</p>}
                {linkState.groups.map((group) => (
                  <div key={group.groupId} className="flex items-center justify-between rounded border border-line bg-subtle px-3 py-2 text-xs">
                    <span className="truncate text-ink" title={group.groupId}>{group.name}（{group.assetCount} 个素材）</span>
                    <Button disabled={busy} onClick={() => void handleUnlink(group.groupId)}>解除</Button>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <p className="field-label">可关联（{linkState.available.length}）</p>
              <div className="space-y-2">
                {linkState.available.length === 0 && <p className="text-xs text-muted">所有素材组都已关联。</p>}
                {linkState.available.map((group) => (
                  <div key={group.groupId} className="flex items-center justify-between rounded border border-line bg-subtle px-3 py-2 text-xs">
                    <span className="truncate text-ink" title={group.groupId}>{group.name}（{group.assetCount} 个素材）</span>
                    <Button disabled={busy} onClick={() => void handleLink(group.groupId)}>关联</Button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      <Modal
        open={createOpen || editTarget !== null}
        title={editTarget ? '编辑素材组' : '新建素材组'}
        onClose={() => { setCreateOpen(false); setEditTarget(null); }}
        footer={
          <>
            <Button onClick={() => { setCreateOpen(false); setEditTarget(null); }}>取消</Button>
            <Button variant="primary" loading={busy} onClick={() => void (editTarget ? handleEdit() : handleCreate())}>
              保存
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="field-label" htmlFor="group-name">组名称（必填）</label>
            <input id="group-name" className="field-input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </div>
          <div>
            <label className="field-label" htmlFor="group-desc">描述</label>
            <input id="group-desc" className="field-input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label" htmlFor="group-sort">排序值</label>
              <input id="group-sort" className="field-input" value={form.sortOrder} onChange={(event) => setForm({ ...form, sortOrder: event.target.value })} />
            </div>
            <div>
              <label className="field-label" htmlFor="group-cover">封面（可选）</label>
              <input id="group-cover" className="field-input" value={form.cover} onChange={(event) => setForm({ ...form, cover: event.target.value })} />
            </div>
          </div>
          <p className="text-xs leading-5 text-muted">修改名称或排序不会改变组 ID，项目引用保持有效。</p>
        </div>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title="删除素材组"
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button variant="danger" loading={busy} onClick={() => void handleDelete()}>确认删除</Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">确定删除「{deleteTarget?.name}」吗？</p>
        <p className="mt-2 text-xs leading-5 text-muted">
          关联项目 {deleteTarget?.projectIds.length ?? 0} 个
          {deleteTarget?.projectNames.length ? `（${deleteTarget.projectNames.join('、')}）` : ''}；
          若仍被引用，删除会被阻止。解除关联并删除后，组内 {deleteTarget?.assetCount ?? 0} 个素材会转移到默认组，文件不会丢失。
        </p>
      </Modal>

      <Modal
        open={copyAssetOpen}
        title="复制素材到另一个素材组"
        onClose={() => setCopyAssetOpen(false)}
        footer={
          <>
            <Button onClick={() => setCopyAssetOpen(false)}>取消</Button>
            <Button variant="primary" loading={busy} onClick={() => void handleCopyAsset()}>创建副本</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="field-label" htmlFor="copy-source">来源素材组</label>
            <select id="copy-source" className="field-input" value={copyForm.sourceGroup} onChange={(event) => setCopyForm({ ...copyForm, sourceGroup: event.target.value, assetId: '' })}>
              <option value="">请选择</option>
              {(groups ?? []).map((group) => <option key={group.groupId} value={group.groupId}>{group.name}</option>)}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="copy-asset">素材</label>
            <select id="copy-asset" className="field-input" value={copyForm.assetId} onChange={(event) => setCopyForm({ ...copyForm, assetId: event.target.value })}>
              <option value="">请选择</option>
              {sourceAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}（{asset.id}）</option>)}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="copy-target">目标素材组</label>
            <select id="copy-target" className="field-input" value={copyForm.targetGroup} onChange={(event) => setCopyForm({ ...copyForm, targetGroup: event.target.value })}>
              <option value="">请选择</option>
              {(groups ?? []).filter((group) => group.groupId !== copyForm.sourceGroup).map((group) => (
                <option key={group.groupId} value={group.groupId}>{group.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="copy-name">副本名称（可选）</label>
            <input id="copy-name" className="field-input" value={copyForm.name} onChange={(event) => setCopyForm({ ...copyForm, name: event.target.value })} />
          </div>
          <p className="text-xs leading-5 text-muted">副本拥有独立素材 ID 与文件目录；修改副本不会影响来源素材。</p>
        </div>
      </Modal>
    </div>
  );
}
