import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ASSET_VERSION_POLICIES,
  ASSET_VERSION_POLICY_LABELS,
  PROJECT_LANGUAGES,
  PROJECT_LANGUAGE_LABELS,
  type AssetGroupSummary,
  type AssetVersionPolicy,
  type Project,
  type ProjectLanguage,
} from '@animation/shared';
import Button from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import Modal from '../components/Modal';
import { CheckboxField, ErrorBanner, Field, SelectField } from '../components/fields';
import { getErrorMessage, libraryApi } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import { useProjectsStore } from '../stores/projectsStore';

const LANGUAGE_OPTIONS = PROJECT_LANGUAGES.map((value) => ({
  value,
  label: PROJECT_LANGUAGE_LABELS[value],
}));

const POLICY_OPTIONS = ASSET_VERSION_POLICIES.map((value) => ({
  value,
  label: ASSET_VERSION_POLICY_LABELS[value],
}));

/** 项目首页（PRD 9.3 / 10.1）：新建项目、编辑基本信息与版本策略、关联素材组。 */
export default function ProjectHomePage() {
  const projects = useProjectsStore((state) => state.projects);
  const loading = useProjectsStore((state) => state.loading);
  const loaded = useProjectsStore((state) => state.loaded);
  const loadError = useProjectsStore((state) => state.error);
  const load = useProjectsStore((state) => state.load);
  const createProject = useProjectsStore((state) => state.createProject);
  const updateProject = useProjectsStore((state) => state.updateProject);
  const removeProject = useProjectsStore((state) => state.removeProject);
  const linkGroup = useProjectsStore((state) => state.linkGroup);
  const unlinkGroup = useProjectsStore((state) => state.unlinkGroup);

  const [groups, setGroups] = useState<AssetGroupSummary[]>([]);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createLanguage, setCreateLanguage] = useState<ProjectLanguage>('zh');
  const [createPolicy, setCreatePolicy] = useState<AssetVersionPolicy>('fixed');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editLanguage, setEditLanguage] = useState<ProjectLanguage>('zh');
  const [editPolicy, setEditPolicy] = useState<AssetVersionPolicy>('fixed');
  const [savingEdit, setSavingEdit] = useState(false);

  const [linkTargetId, setLinkTargetId] = useState<string | null>(null);
  const [linkBusyGroupId, setLinkBusyGroupId] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    void load();
    let active = true;
    libraryApi
      .listGroups()
      .then((data) => {
        if (active) {
          setGroups(data);
          setGroupsError(null);
        }
      })
      .catch((cause) => {
        if (active) setGroupsError(getErrorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [load]);

  const groupNameById = useMemo(() => new Map(groups.map((group) => [group.groupId, group.name])), [groups]);
  const editingProject = projects.find((project) => project.id === editingId) ?? null;
  const linkTarget = projects.find((project) => project.id === linkTargetId) ?? null;
  const deletingProject = projects.find((project) => project.id === deletingId) ?? null;

  const openCreate = (): void => {
    setCreateName('');
    setCreateLanguage('zh');
    setCreatePolicy('fixed');
    setActionError(null);
    setCreateOpen(true);
  };

  const submitCreate = async (): Promise<void> => {
    const name = createName.trim();
    if (!name) {
      setActionError('请输入项目名称。');
      return;
    }
    setCreating(true);
    setActionError(null);
    try {
      await createProject({ name, language: createLanguage, assetVersionPolicy: createPolicy });
      setCreateOpen(false);
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  const openEdit = (project: Project): void => {
    setEditingId(project.id);
    setEditName(project.name);
    setEditLanguage(project.language);
    setEditPolicy(project.assetVersionPolicy);
    setActionError(null);
  };

  const submitEdit = async (): Promise<void> => {
    if (!editingProject) return;
    const name = editName.trim();
    if (!name) {
      setActionError('请输入项目名称。');
      return;
    }
    setSavingEdit(true);
    setActionError(null);
    try {
      await updateProject(editingProject.id, {
        name,
        language: editLanguage,
        assetVersionPolicy: editPolicy,
      });
      setEditingId(null);
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setSavingEdit(false);
    }
  };

  const openLink = (project: Project): void => {
    setLinkTargetId(project.id);
    setLinkError(null);
    setActionError(null);
  };

  const toggleGroup = async (groupId: string, linked: boolean): Promise<void> => {
    if (!linkTarget) return;
    setLinkBusyGroupId(groupId);
    setLinkError(null);
    try {
      if (linked) await unlinkGroup(linkTarget.id, groupId);
      else await linkGroup(linkTarget.id, groupId);
    } catch (cause) {
      setLinkError(getErrorMessage(cause));
    } finally {
      setLinkBusyGroupId(null);
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!deletingProject) return;
    setDeleting(true);
    setActionError(null);
    try {
      await removeProject(deletingProject.id);
      setDeletingId(null);
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-8 py-8">
      <header className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">项目首页</h1>
          <p className="mt-1 text-xs leading-5 text-muted">
            一个项目对应一条竖屏视频：关联素材组后，组内已发布素材自动同步到项目素材清单；项目只保存「跟随最新版本 / 固定版本」策略，导出时固定不可变快照。
          </p>
        </div>
        <Button variant="primary" onClick={openCreate}>
          新建项目
        </Button>
      </header>

      <ErrorBanner message={actionError} onClose={() => setActionError(null)} className="mb-4" />
      <ErrorBanner message={loadError} className="mb-4" />
      <ErrorBanner message={groupsError} className="mb-4" />

      {!loaded && loading && <p className="text-sm text-muted">正在加载项目…</p>}

      {loaded && projects.length === 0 && !loadError && (
        <div className="panel-surface flex flex-col items-center rounded-lg px-6 py-12 text-center">
          <p className="text-sm text-ink">还没有项目</p>
          <p className="mt-1 text-xs text-muted">新建项目后，先到素材组管理准备素材，再用剧本或工作台编排舞台。</p>
          <Button variant="primary" className="mt-4" onClick={openCreate}>
            新建第一个项目
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4">
        {projects.map((project) => {
          const linkedNames = project.linkedGroupIds.map((id) => groupNameById.get(id) ?? id);
          const fixedCount = Object.keys(project.fixedVersions).length;
          return (
            <article key={project.id} className="panel-surface rounded-lg p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-base font-medium text-ink" title={project.name}>
                      {project.name}
                    </h2>
                    <span className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted">
                      {PROJECT_LANGUAGE_LABELS[project.language]}
                    </span>
                    <span className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted">
                      {ASSET_VERSION_POLICY_LABELS[project.assetVersionPolicy]}
                    </span>
                    <span className="text-[11px] text-muted">
                      {project.width}×{project.height} · {project.fps}fps
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-xs text-muted">
                    <p className="break-words">
                      关联素材组：
                      {linkedNames.length > 0 ? (
                        linkedNames.join('、')
                      ) : (
                        <span className="text-warning">未关联素材组（舞台将没有可用素材）</span>
                      )}
                    </p>
                    <p>
                      固定版本 {fixedCount} 个 · 更新于 {formatDateTime(project.updatedAt)}（{formatRelativeTime(project.updatedAt)}）
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                  <Link to={`/projects/${project.id}/script`}>
                    <Button variant="primary">编辑剧本</Button>
                  </Link>
                  <Link to={`/projects/${project.id}`}>
                    <Button variant="secondary">进入工作台</Button>
                  </Link>
                  <Button variant="ghost" onClick={() => openLink(project)}>
                    关联素材组
                  </Button>
                  <Button variant="ghost" onClick={() => openEdit(project)}>
                    编辑
                  </Button>
                  <Button
                    variant="ghost"
                    className="text-danger hover:bg-danger/10"
                    onClick={() => {
                      setActionError(null);
                      setDeletingId(project.id);
                    }}
                  >
                    删除
                  </Button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <Modal
        open={createOpen}
        title="新建项目"
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={creating}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void submitCreate()} loading={creating}>
              创建项目
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
          <Field label="项目名称">
            <input
              className="field-input"
              value={createName}
              maxLength={80}
              placeholder="例如：第一集 短剧"
              onChange={(event) => setCreateName(event.target.value)}
              autoFocus
            />
          </Field>
          <SelectField
            label="默认语言（影响配音路由与字幕排版）"
            value={createLanguage}
            onChange={(value) => setCreateLanguage(value as ProjectLanguage)}
            options={LANGUAGE_OPTIONS}
          />
          <SelectField
            label="素材版本策略"
            value={createPolicy}
            onChange={(value) => setCreatePolicy(value as AssetVersionPolicy)}
            options={POLICY_OPTIONS}
            hint="跟随最新版本：素材再次发布后项目自动使用新版本；固定版本：项目锁定当前已发布版本，直到你在剧本/工作台重新固定。"
          />
        </div>
      </Modal>

      <Modal
        open={editingProject !== null}
        title="编辑项目"
        onClose={() => {
          if (!savingEdit) setEditingId(null);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditingId(null)} disabled={savingEdit}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void submitEdit()} loading={savingEdit}>
              保存修改
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
          <Field label="项目名称">
            <input
              className="field-input"
              value={editName}
              maxLength={80}
              onChange={(event) => setEditName(event.target.value)}
            />
          </Field>
          <SelectField
            label="默认语言"
            value={editLanguage}
            onChange={(value) => setEditLanguage(value as ProjectLanguage)}
            options={LANGUAGE_OPTIONS}
          />
          <SelectField
            label="素材版本策略"
            value={editPolicy}
            onChange={(value) => setEditPolicy(value as AssetVersionPolicy)}
            options={POLICY_OPTIONS}
            hint="切换为固定版本时，服务端会把当前已解析的素材版本固定下来；切换为跟随最新版本后不再修改已固定记录。"
          />
        </div>
      </Modal>

      <Modal
        open={linkTarget !== null}
        title={`关联素材组${linkTarget ? ` · ${linkTarget.name}` : ''}`}
        onClose={() => {
          if (!linkBusyGroupId) setLinkTargetId(null);
        }}
        widthClass="w-[520px]"
        footer={
          <Button variant="secondary" onClick={() => setLinkTargetId(null)} disabled={linkBusyGroupId !== null}>
            完成
          </Button>
        }
      >
        <div className="space-y-3">
          <ErrorBanner message={linkError} onClose={() => setLinkError(null)} />
          <p className="text-xs leading-5 text-muted">
            勾选后，组内已发布的素材会自动进入项目素材清单（未发布素材需要先在素材组里发布）；取消关联不会删除已经固定在项目里的版本引用。
          </p>
          {groups.length === 0 && (
            <p className="text-xs text-muted">
              还没有素材组，请先到 <Link to="/asset-groups" className="text-accent hover:underline">素材组管理</Link> 创建。
            </p>
          )}
          {groups.map((group) => {
            const linked = linkTarget?.linkedGroupIds.includes(group.groupId) ?? false;
            const busy = linkBusyGroupId === group.groupId;
            return (
              <div key={group.groupId} className="flex items-center justify-between gap-3 rounded border border-line px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm text-ink">{group.name}</p>
                  <p className="text-[11px] text-muted">
                    人物 {group.characterCount} · 场景 {group.sceneCount} · 道具 {group.propCount}
                  </p>
                </div>
                <CheckboxField
                  label={busy ? '处理中…' : linked ? '已关联' : '关联'}
                  checked={linked}
                  disabled={busy}
                  onChange={(checked) => void toggleGroup(group.groupId, !checked)}
                />
              </div>
            );
          })}
        </div>
      </Modal>

      <ConfirmDialog
        open={deletingProject !== null}
        title="删除项目"
        danger
        busy={deleting}
        confirmLabel="确认删除"
        message={
          <div className="space-y-2">
            <p>
              确定删除项目「{deletingProject?.name ?? ''}」吗？项目下的舞台、剧本、配音与导出记录会一并删除，且不可恢复；素材库不受影响。
            </p>
            <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
          </div>
        }
        onConfirm={() => void confirmDelete()}
        onClose={() => {
          if (!deleting) setDeletingId(null);
        }}
      />
    </div>
  );
}
