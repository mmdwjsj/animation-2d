import {
  ASSET_HEALTH_LABELS,
  ASSET_MODE_LABELS,
  type AssetHealth,
  type AssetRecord,
  type CharacterEditorMode,
  type CharacterEditorState,
  type AssetLibraryStatus,
  type SceneEditorState,
  type PropEditorState,
  type AssetGroupImpact,
  type AssetGroupSummary,
} from '@animation/shared';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Button from '../components/Button';
import HelpLink from '../components/HelpLink';
import Modal from '../components/Modal';
import CharacterThumb from '../features/character-library/CharacterThumb';
import ImportDialog from '../features/asset-library/ImportDialog';
import BackupDialog from '../features/asset-library/BackupDialog';
import { assetGroupApi, getErrorMessage, libraryApi, propAssetUrl, sceneAssetUrl } from '../lib/api';

type Tab = 'character' | 'scene' | 'prop';

const HEALTH_CLASS: Record<AssetHealth, string> = {
  complete: 'text-success',
  partial: 'text-warning',
  unconfigured: 'text-muted',
  file_error: 'text-danger',
};

/** V1.2 素材资源库首页（PRD 5）：人物阶段二、场景阶段三、道具阶段四。 */
export default function CharacterLibraryPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const groupId = searchParams.get('groupId') ?? '';
  const [groups, setGroups] = useState<AssetGroupSummary[]>([]);
  const [impact, setImpact] = useState<AssetGroupImpact | null>(null);
  const [impactTarget, setImpactTarget] = useState<AssetRecord | null>(null);
  const [tab, setTab] = useState<Tab>('character');
  const [assets, setAssets] = useState<AssetRecord[] | null>(null);
  const [scenes, setScenes] = useState<AssetRecord[] | null>(null);
  const [props, setProps] = useState<AssetRecord[] | null>(null);
  const [status, setStatus] = useState<AssetLibraryStatus | null>(null);
  const [states, setStates] = useState<Record<string, CharacterEditorState>>({});
  const [sceneStates, setSceneStates] = useState<Record<string, SceneEditorState>>({});
  const [propStates, setPropStates] = useState<Record<string, PropEditorState>>({});
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AssetRecord | null>(null);
  const [form, setForm] = useState({
    name: '',
    description: '',
    category: '',
    mode: 'full_image' as CharacterEditorMode,
    width: '1080',
    height: '1920',
    aspectRatio: '9:16',
  });

  const load = useCallback(async () => {
    setError(null);
    try {
      const [characterList, sceneList, propList, nextStatus, groupList] = await Promise.all([
        groupId
          ? assetGroupApi.assets(groupId, 'character').then((items) => items.map((item) => item.asset))
          : libraryApi.listGlobal('character'),
        groupId
          ? assetGroupApi.assets(groupId, 'scene').then((items) => items.map((item) => item.asset))
          : libraryApi.listGlobal('scene'),
        groupId
          ? assetGroupApi.assets(groupId, 'prop').then((items) => items.map((item) => item.asset))
          : libraryApi.listGlobal('prop'),
        libraryApi.status(),
        assetGroupApi.list(),
      ]);
      const editorStates = await Promise.all(
        characterList.map(async (asset) => {
          try {
            return [asset.id, await libraryApi.editorState(asset.id)] as const;
          } catch {
            return null;
          }
        }),
      );
      const editorSceneStates = await Promise.all(
        sceneList.map(async (asset) => {
          try {
            return [asset.id, await libraryApi.sceneState(asset.id)] as const;
          } catch {
            return null;
          }
        }),
      );
      const editorPropStates = await Promise.all(
        propList.map(async (asset) => {
          try {
            return [asset.id, await libraryApi.propState(asset.id)] as const;
          } catch {
            return null;
          }
        }),
      );
      setAssets(characterList);
      setScenes(sceneList);
      setProps(propList);
      setStatus(nextStatus);
      setStates(Object.fromEntries(editorStates.filter((item): item is readonly [string, CharacterEditorState] => item !== null)));
      setSceneStates(Object.fromEntries(editorSceneStates.filter((item): item is readonly [string, SceneEditorState] => item !== null)));
      setPropStates(Object.fromEntries(editorPropStates.filter((item): item is readonly [string, PropEditorState] => item !== null)));
      setGroups(groupList);
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  }, [groupId]);

  useEffect(() => {
    void load();
  }, [load]);

  const healthOf = (id: string): AssetHealth =>
    status?.health.find((item) => item.assetId === id)?.health ?? 'unconfigured';

  const filterAssets = (list: AssetRecord[]): AssetRecord[] => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return list;
    return list.filter((asset) => `${asset.name} ${asset.id} ${asset.category}`.toLowerCase().includes(keyword));
  };

  const handleCreate = async (): Promise<void> => {
    if (form.name.trim() === '') {
      setError('名称不能为空。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (tab === 'scene') {
        const width = Number(form.width);
        const height = Number(form.height);
        if (!Number.isInteger(width) || width < 1 || width > 10000 || !Number.isInteger(height) || height < 1 || height > 10000) {
          setError('画布宽高必须是 1 - 10000 的整数。');
          return;
        }
        const state = await libraryApi.createScene({
          name: form.name.trim(),
          description: form.description,
          category: form.category || undefined,
          width,
          height,
          aspectRatio: form.aspectRatio.trim() || '9:16',
          ...(groupId ? { groupId } : {}),
        });
        setCreateOpen(false);
        setForm({ name: '', description: '', category: '', mode: 'full_image', width: '1080', height: '1920', aspectRatio: '9:16' });
        navigate(`/library/scenes/${state.descriptor.id}`);
      } else if (tab === 'prop') {
        const width = Number(form.width);
        const height = Number(form.height);
        if (!Number.isInteger(width) || width < 1 || width > 10000 || !Number.isInteger(height) || height < 1 || height > 10000) {
          setError('默认宽高必须是 1 - 10000 的整数。');
          return;
        }
        const state = await libraryApi.createProp({
          name: form.name.trim(),
          description: form.description,
          category: form.category || undefined,
          width,
          height,
          ...(groupId ? { groupId } : {}),
        });
        setCreateOpen(false);
        setForm({ name: '', description: '', category: '', mode: 'full_image', width: '1080', height: '1920', aspectRatio: '9:16' });
        navigate(`/library/props/${state.descriptor.id}`);
      } else {
        const state = await libraryApi.createCharacter({
          name: form.name.trim(),
          mode: form.mode,
          description: form.description,
          category: form.category || undefined,
          ...(groupId ? { groupId } : {}),
        });
        setCreateOpen(false);
        setForm({ name: '', description: '', category: '', mode: 'full_image', width: '1080', height: '1920', aspectRatio: '9:16' });
        navigate(`/library/characters/${state.descriptor.id}`);
      }
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const openCreate = (): void => {
    setError(null);
    setForm({
      name: '',
      description: '',
      category: '',
      mode: 'full_image',
      width: tab === 'prop' ? '320' : '1080',
      height: tab === 'prop' ? '180' : '1920',
      aspectRatio: '9:16',
    });
    setCreateOpen(true);
  };

  const handleCopy = async (asset: AssetRecord): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await libraryApi.copy(
        asset.id,
        'global',
        `${asset.name} 副本`,
        undefined,
        groupId || undefined,
        asset.sourceType === 'project' ? asset.projectId : undefined,
      );
      await load();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);
    try {
      await libraryApi.remove(deleteTarget.id);
      setDeleteTarget(null);
      await load();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 带上当前素材组，编辑器返回时回到同一组而不是「全部素材」。 */
  const editorPath = (asset: AssetRecord): string => {
    const base = `/library/${asset.kind === 'character' ? 'characters' : asset.kind === 'scene' ? 'scenes' : 'props'}/${asset.id}`;
    return groupId ? `${base}?groupId=${encodeURIComponent(groupId)}` : base;
  };

  /** V1.2.2：共享素材编辑前显示所属组与引用项目，必须显式确认。 */
  const openEditor = async (asset: AssetRecord): Promise<void> => {
    try {
      const info = await assetGroupApi.impact(asset.id);
      if (info.projectCount > 0) {
        setImpact(info);
        setImpactTarget(asset);
        return;
      }
    } catch {
      // 影响范围查询失败不阻断编辑，编辑器本身仍会显示版本与引用信息。
    }
    navigate(editorPath(asset));
  };

  const characterList = filterAssets(assets ?? []);
  const sceneList = filterAssets(scenes ?? []);
  const propList = filterAssets(props ?? []);
  const loading = tab === 'character' ? assets === null : tab === 'scene' ? scenes === null : props === null;

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-7">
      <div className="mb-5 flex items-center gap-2 text-sm">
        <Button variant="ghost" onClick={() => navigate('/asset-groups')} data-testid="library-back-to-groups">
          ← 返回素材组管理
        </Button>
        <span className="text-muted">/</span>
        <span className="text-muted">组内素材</span>
      </div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">组内素材</h1>
          <p className="mt-2 text-sm text-muted">
            素材统一归属素材组，项目只使用已关联组中的素材；项目内实例独立保存，卡片数据来自真实索引与文件检查。
          </p>
          <p className="mt-1 text-xs text-muted">
            当前素材组：{groups.find((item) => item.groupId === groupId)?.name ?? '全部素材'}
            {groupId ? `（${groupId}）` : ''}
          </p>
          <p className="mt-1 text-xs text-muted">
            新建素材与 ZIP 导入都归入当前选中的素材组；在上方切换即可指定目标组。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <HelpLink section="library" label="素材库说明" />
          <select
            className="field-input w-[180px]"
            value={groupId}
            onChange={(event) => setSearchParams(event.target.value ? { groupId: event.target.value } : {})}
            data-testid="library-group-select"
          >
            <option value="">全部素材</option>
            {groups.map((group) => (
              <option key={group.groupId} value={group.groupId}>{group.name}</option>
            ))}
          </select>
          <input
            className="field-input w-[220px]"
            placeholder="搜索名称 / ID / 分类"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button variant="primary" onClick={openCreate}>
            {tab === 'scene' ? '新建场景' : tab === 'prop' ? '新建道具' : '新建人物'}
          </Button>
          <Button onClick={() => setImportOpen(true)}>导入 ZIP</Button>
          <Button onClick={() => setBackupOpen(true)} data-testid="library-backup-open">备份恢复</Button>
          <Button onClick={() => void load()}>刷新</Button>
        </div>
      </div>

      <div className="mt-6 flex gap-1 border-b border-line">
        {([['character', '人物'], ['scene', '场景'], ['prop', '道具']] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`h-9 px-4 text-sm ${tab === key ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-4 rounded border border-danger bg-panel px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}
      {loading && !error && <p className="mt-8 text-sm text-muted">正在读取素材库…</p>}

      {tab === 'prop' ? (
        props && (
          <>
            <p className="mt-4 text-xs text-muted">
              共 {props.length} 个道具素材 · 显示 {propList.length} 个
            </p>
            {propList.length === 0 ? (
              <div className="mt-4 rounded border border-dashed border-line bg-panel px-6 py-12 text-center text-sm text-muted">
                {props.length === 0 ? '还没有道具素材，点击「新建道具」从零创建。' : '没有匹配的道具。'}
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-3 gap-3">
                {propList.map((asset) => (
                  <PropCard
                    key={asset.id}
                    asset={asset}
                    health={healthOf(asset.id)}
                    state={propStates[asset.id]}
                    busy={busy}
                    onEdit={() => void openEditor(asset)}
                    onCopy={() => void handleCopy(asset)}
                    onDelete={() => setDeleteTarget(asset)}
                  />
                ))}
              </div>
            )}
          </>
        )
      ) : tab === 'character' ? (
        assets && (
          <>
            <p className="mt-4 text-xs text-muted">
              共 {assets.length} 个人物素材 · 显示 {characterList.length} 个
            </p>
            {characterList.length === 0 ? (
              <div className="mt-4 rounded border border-dashed border-line bg-panel px-6 py-12 text-center text-sm text-muted">
                {assets.length === 0 ? '还没有人物素材，点击「新建人物」从零创建。' : '没有匹配的人物。'}
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-3 gap-3">
                {characterList.map((asset) => (
                  <CharacterCard
                    key={asset.id}
                    asset={asset}
                    health={healthOf(asset.id)}
                    state={states[asset.id]}
                    busy={busy}
                    onEdit={() => void openEditor(asset)}
                    onCopy={() => void handleCopy(asset)}
                    onDelete={() => setDeleteTarget(asset)}
                  />
                ))}
              </div>
            )}
          </>
        )
      ) : (
        scenes && (
          <>
            <p className="mt-4 text-xs text-muted">
              共 {scenes.length} 个场景素材 · 显示 {sceneList.length} 个
            </p>
            {sceneList.length === 0 ? (
              <div className="mt-4 rounded border border-dashed border-line bg-panel px-6 py-12 text-center text-sm text-muted">
                {scenes.length === 0 ? '还没有场景素材，点击「新建场景」创建空白草稿。' : '没有匹配的场景。'}
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-3 gap-3">
                {sceneList.map((asset) => (
                  <SceneCard
                    key={asset.id}
                    asset={asset}
                    health={healthOf(asset.id)}
                    state={sceneStates[asset.id]}
                    busy={busy}
                    onEdit={() => void openEditor(asset)}
                    onCopy={() => void handleCopy(asset)}
                    onDelete={() => setDeleteTarget(asset)}
                  />
                ))}
              </div>
            )}
          </>
        )
      )}

      <Modal
        open={createOpen}
        title={tab === 'scene' ? '新建场景' : tab === 'prop' ? '新建道具' : '新建人物'}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)}>取消</Button>
            <Button variant="primary" loading={busy} onClick={() => void handleCreate()}>
              创建并编辑
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="field-label" htmlFor="new-asset-name">名称（必填）</label>
            <input
              id="new-asset-name"
              className="field-input"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder={tab === 'scene' ? '例如：客厅夜景' : tab === 'prop' ? '例如：台灯' : '例如：老王'}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="new-asset-desc">描述（可选）</label>
            <input
              id="new-asset-desc"
              className="field-input"
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="new-asset-category">分类（可选）</label>
            <input
              id="new-asset-category"
              className="field-input"
              value={form.category}
              onChange={(event) => setForm({ ...form, category: event.target.value })}
              placeholder="例如：室内"
            />
          </div>
          {tab === 'scene' ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="field-label" htmlFor="new-scene-width">画布宽（px）</label>
                  <input id="new-scene-width" className="field-input" value={form.width} onChange={(event) => setForm({ ...form, width: event.target.value })} />
                </div>
                <div>
                  <label className="field-label" htmlFor="new-scene-height">画布高（px）</label>
                  <input id="new-scene-height" className="field-input" value={form.height} onChange={(event) => setForm({ ...form, height: event.target.value })} />
                </div>
                <div>
                  <label className="field-label" htmlFor="new-scene-ratio">画面比例</label>
                  <input id="new-scene-ratio" className="field-input" value={form.aspectRatio} onChange={(event) => setForm({ ...form, aspectRatio: event.target.value })} />
                </div>
              </div>
              <p className="text-xs leading-5 text-muted">默认 9:16 / 1080×1920。允许先创建空白场景草稿，稍后再上传背景与摆放道具。</p>
            </>
          ) : tab === 'prop' ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="field-label" htmlFor="new-prop-width">默认宽（px）</label>
                  <input id="new-prop-width" className="field-input" value={form.width} onChange={(event) => setForm({ ...form, width: event.target.value })} />
                </div>
                <div>
                  <label className="field-label" htmlFor="new-prop-height">默认高（px）</label>
                  <input id="new-prop-height" className="field-input" value={form.height} onChange={(event) => setForm({ ...form, height: event.target.value })} />
                </div>
              </div>
              <p className="text-xs leading-5 text-muted">
                默认 320×180。允许先创建空白道具草稿，稍后上传 PNG / JPG / WebP 图片；上传主图后默认宽高会跟随真实图片尺寸。
              </p>
            </>
          ) : (
            <div>
              <p className="field-label">素材模式</p>
              <div className="flex gap-2">
                {(['full_image', 'layered'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setForm({ ...form, mode })}
                    className={`h-9 flex-1 rounded border px-3 text-sm ${
                      form.mode === mode ? 'border-accent bg-subtle text-ink' : 'border-line text-muted hover:text-ink'
                    }`}
                  >
                    {mode === 'full_image' ? '完整图片模式' : '分层素材模式'}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">
                完整图片模式：每个姿态一张整图，快速创建但不支持眼睛/嘴型动画。分层模式：身体、头部、眼睛、嘴巴独立变化。
              </p>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title={tab === 'scene' ? '删除场景素材' : tab === 'prop' ? '删除道具素材' : '删除人物素材'}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button variant="danger" loading={busy} onClick={() => void handleDelete()}>
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">
          确定删除「{deleteTarget?.name}」吗？该素材的描述文件与所有图片将一并删除，操作不可撤销。
        </p>
        <p className="mt-2 text-xs leading-5 text-muted">
          若素材已被项目引用或被场景复用，删除会被阻止并提示引用位置。
        </p>
      </Modal>

      <Modal
        open={impactTarget !== null}
        title="编辑共享素材"
        onClose={() => { setImpactTarget(null); setImpact(null); }}
        footer={
          <>
            <Button onClick={() => { setImpactTarget(null); setImpact(null); }}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                const target = impactTarget;
                setImpactTarget(null);
                setImpact(null);
                if (target) navigate(editorPath(target));
              }}
            >
              确认继续编辑
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-ink">
          「{impactTarget?.name}」属于素材组「{impact?.groupName ?? '未分组'}」，
          已被 {impact?.projectCount ?? 0} 个项目引用。保存修改会影响这些项目。
        </p>
        <p className="mt-2 text-xs leading-5 text-muted">
          引用项目：{impact?.usages.map((item) => item.projectName).join('、') || '无'}。
          如只想改单个项目，请先在素材组中复制素材，再让该项目改用副本。
        </p>
      </Modal>

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => void load()}
        defaultKind={tab}
        groupId={groupId || undefined}
      />
      <BackupDialog
        open={backupOpen}
        onClose={() => setBackupOpen(false)}
        onRestored={() => void load()}
      />
    </div>
  );
}

function CharacterCard({
  asset,
  health,
  state,
  busy,
  onEdit,
  onCopy,
  onDelete,
}: {
  asset: AssetRecord;
  health: AssetHealth;
  state?: CharacterEditorState;
  busy: boolean;
  onEdit: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  // 阶段三/四：姿态支持情况按动态 poses 统计，不再写死 standing / sitting。
  // 分层模式只有配置了姿态专属 body 才算可用（body 不允许共享回退）。
  const ordered = state
    ? [...state.descriptor.poses].sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const ready = (pose: (typeof ordered)[number]): boolean =>
    state?.descriptor.mode === 'full_image'
      ? Boolean(pose.assets.fullImage)
      : Boolean(pose.assets.layers.body);
  const poseSupport = ordered.filter((pose) => pose.enabled && ready(pose)).map((pose) => pose.name);
  const coverPoseId = state
    ? (ordered.find((pose) => pose.id === state.descriptor.defaultPoseId && ready(pose))
      ?? ordered.find(ready))?.id
    : undefined;

  return (
    <div className="panel-surface rounded-lg p-3">
      <div className="flex h-[150px] gap-3">
        <div className="flex w-[100px] shrink-0 items-center justify-center overflow-hidden rounded bg-page">
          {state ? (
            <CharacterThumb
              assetId={asset.id}
              descriptor={state.descriptor}
              poseId={coverPoseId}
              className="h-[140px] w-[90px]"
            />
          ) : (
            <span className="text-xs text-muted">读取中…</span>
          )}
        </div>
        <div className="min-w-0 flex-1 text-xs leading-5">
          <p className="truncate text-sm font-medium text-ink" title={asset.name}>{asset.name}</p>
          <p className="mt-1 truncate text-muted" title={asset.id}>ID：{asset.id}</p>
          <p className="mt-1 text-muted">模式：{ASSET_MODE_LABELS[asset.mode]}</p>
          <p className="mt-1 truncate text-muted" title={poseSupport.join('、')}>
            姿态：{poseSupport.length > 0
              ? `${poseSupport.slice(0, 3).join('、')}${poseSupport.length > 3 ? ` 等 ${poseSupport.length} 个` : ''}`
              : '未配置'}
          </p>
          <p className="mt-1 text-muted">分类：{asset.category}</p>
          <p className="mt-1 text-muted">版本：v{asset.version}</p>
          <p className={`mt-1 ${HEALTH_CLASS[health]}`}>
            状态：{ASSET_HEALTH_LABELS[health]}
          </p>
          <p className="mt-1 truncate text-muted" title={asset.updatedAt}>
            更新：{new Date(asset.updatedAt).toLocaleString('zh-CN')}
          </p>
        </div>
      </div>
      <div className="mt-3 flex gap-2 border-t border-line pt-3">
        <Button variant="primary" className="flex-1" onClick={onEdit}>编辑</Button>
        <Button disabled={busy} onClick={onCopy}>复制</Button>
        <Button variant="danger" disabled={busy} onClick={onDelete}>删除</Button>
      </div>
    </div>
  );
}

function SceneCard({
  asset,
  health,
  state,
  busy,
  onEdit,
  onCopy,
  onDelete,
}: {
  asset: AssetRecord;
  health: AssetHealth;
  state?: SceneEditorState;
  busy: boolean;
  onEdit: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const background = state?.descriptor.background.file;
  return (
    <div className="panel-surface rounded-lg p-3">
      <div className="flex h-[150px] gap-3">
        <div className="flex w-[100px] shrink-0 items-center justify-center overflow-hidden rounded bg-page">
          {background ? (
            <img
              src={sceneAssetUrl(asset.id, background)}
              alt="背景缩略图"
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="text-xs text-muted">无背景</span>
          )}
        </div>
        <div className="min-w-0 flex-1 text-xs leading-5">
          <p className="truncate text-sm font-medium text-ink" title={asset.name}>{asset.name}</p>
          <p className="mt-1 truncate text-muted" title={asset.id}>ID：{asset.id}</p>
          <p className="mt-1 text-muted">
            画布：{state?.descriptor.canvas.width ?? asset.width}×{state?.descriptor.canvas.height ?? asset.height}
          </p>
          <p className="mt-1 text-muted">道具：{state?.descriptor.props.length ?? 0} 个</p>
          <p className="mt-1 text-muted">适配：{state?.descriptor.background.fit ?? 'cover'}</p>
          <p className="mt-1 text-muted">版本：v{asset.version}</p>
          <p className={`mt-1 ${HEALTH_CLASS[health]}`}>状态：{ASSET_HEALTH_LABELS[health]}</p>
          <p className="mt-1 truncate text-muted" title={asset.updatedAt}>
            更新：{new Date(asset.updatedAt).toLocaleString('zh-CN')}
          </p>
        </div>
      </div>
      <div className="mt-3 flex gap-2 border-t border-line pt-3">
        <Button variant="primary" className="flex-1" onClick={onEdit}>编辑</Button>
        <Button disabled={busy} onClick={onCopy}>复制</Button>
        <Button variant="danger" disabled={busy} onClick={onDelete}>删除</Button>
      </div>
    </div>
  );
}

function PropCard({
  asset,
  health,
  state,
  busy,
  onEdit,
  onCopy,
  onDelete,
}: {
  asset: AssetRecord;
  health: AssetHealth;
  state?: PropEditorState;
  busy: boolean;
  onEdit: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const thumbnail = state?.descriptor.cover.file || state?.descriptor.image.file;
  return (
    <div className="panel-surface rounded-lg p-3">
      <div className="flex h-[150px] gap-3">
        <div className="flex w-[100px] shrink-0 items-center justify-center overflow-hidden rounded bg-page">
          {thumbnail ? (
            <img
              src={propAssetUrl(asset.id, thumbnail)}
              alt="道具封面"
              className="h-full w-full object-contain"
            />
          ) : (
            <span className="text-xs text-muted">无图片</span>
          )}
        </div>
        <div className="min-w-0 flex-1 text-xs leading-5">
          <p className="truncate text-sm font-medium text-ink" title={asset.name}>{asset.name}</p>
          <p className="mt-1 truncate text-muted" title={asset.id}>ID：{asset.id}</p>
          <p className="mt-1 text-muted">分类：{state?.descriptor.category ?? asset.category}</p>
          <p className="mt-1 text-muted">
            默认：{state?.descriptor.defaultWidth ?? asset.width}×{state?.descriptor.defaultHeight ?? asset.height}
          </p>
          <p className="mt-1 text-muted">复用场景：{state?.usages.length ?? 0} 个</p>
          <p className="mt-1 text-muted">版本：v{asset.version}</p>
          <p className={`mt-1 ${HEALTH_CLASS[health]}`}>状态：{ASSET_HEALTH_LABELS[health]}</p>
          <p className="mt-1 truncate text-muted" title={asset.updatedAt}>
            更新：{new Date(asset.updatedAt).toLocaleString('zh-CN')}
          </p>
        </div>
      </div>
      <div className="mt-3 flex gap-2 border-t border-line pt-3">
        <Button variant="primary" className="flex-1" onClick={onEdit}>编辑</Button>
        <Button disabled={busy} onClick={onCopy}>复制</Button>
        <Button variant="danger" disabled={busy} onClick={onDelete}>删除</Button>
      </div>
    </div>
  );
}
