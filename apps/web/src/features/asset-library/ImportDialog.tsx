import {
  IMPORT_ACTION_LABELS,
  IMPORT_MAPPING_ROLE_LABELS,
  IMPORT_MAPPING_ROLES,
  poseRoleLabel,
  type AssetImportConfirmRequest,
  type AssetKind,
  type ImportAction,
  type ImportCandidate,
  type ImportDecision,
  type ImportManualMapping,
  type ImportMappingRole,
  type ImportResult,
  type ImportSession,
  type ImportUnrecognizedFile,
  type AssetGroupSummary,
} from '@animation/shared';
import { useEffect, useState, type ChangeEvent } from 'react';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { assetGroupApi, getErrorMessage, libraryApi, projectsApi } from '../../lib/api';

type Phase = 'select' | 'preview' | 'result';
type KindChoice = AssetKind | 'auto';

interface ProjectOption {
  id: string;
  name: string;
}

interface MappingChoice {
  target: string;
  role: ImportMappingRole;
  name: string;
}

const KIND_LABELS: Record<AssetKind, string> = {
  character: '人物',
  scene: '场景',
  prop: '道具',
};

const RECOGNITION_LABELS: Record<ImportCandidate['recognition'], string> = {
  standard: '标准目录',
  directory: '目录识别',
  filename: '文件名识别',
  manual: '手动映射',
};

/** 内置角色 + 阶段八按 ZIP 目录结构生成的动态姿态角色，去重后供手动映射下拉。 */
function rolesFor(session: ImportSession): string[] {
  const base: string[] =
    session.kind === 'scene'
      ? ['auto', 'background']
      : session.kind === 'prop'
        ? ['auto', 'image', 'cover']
        : IMPORT_MAPPING_ROLES.filter((role) => role !== 'background' && role !== 'image' && role !== 'cover');
  const dynamic = session.candidates.flatMap((candidate) => candidate.poseRoleOptions);
  return [...base, ...dynamic].filter((role, index, list) => list.indexOf(role) === index);
}

/** V1.2 阶段五：ZIP 选择 → 映射预览 → 确认导入 → 结果（PRD 10.2 / 10.6 / 15.4）。 */
export default function ImportDialog({
  open,
  onClose,
  onImported,
  defaultKind,
  defaultTarget,
  fixedProjectId,
  groupId,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  defaultKind?: AssetKind;
  /** 阶段六：工作台「导入新素材」直接进当前项目素材库。 */
  defaultTarget?: 'global' | 'project';
  fixedProjectId?: string;
  /** V1.2.2：导入目标素材组；用户可在预览阶段改选。 */
  groupId?: string;
}) {
  const [phase, setPhase] = useState<Phase>('select');
  const [kind, setKind] = useState<KindChoice>(defaultKind ?? 'auto');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<ImportSession | null>(null);
  const [target, setTarget] = useState<'global' | 'project'>(defaultTarget ?? 'global');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState(fixedProjectId ?? '');
  const [groups, setGroups] = useState<AssetGroupSummary[]>([]);
  const [targetGroupId, setTargetGroupId] = useState(groupId ?? '');
  const [decisions, setDecisions] = useState<Record<string, ImportDecision>>({});
  const [mappings, setMappings] = useState<Record<string, MappingChoice>>({});
  const [result, setResult] = useState<ImportResult | null>(null);

  useEffect(() => {
    if (!open) return;
    void projectsApi.list()
      .then((list) => {
        setProjects(list.map((item) => ({ id: item.id, name: item.name })));
        setProjectId((current) => fixedProjectId || current || list[0]?.id || '');
      })
      .catch(() => setProjects([]));
    void assetGroupApi.list()
      .then((list) => {
        setGroups(list);
        setTargetGroupId((current) => groupId || current || list.find((item) => item.isDefault)?.groupId || list[0]?.groupId || '');
      })
      .catch(() => setGroups([]));
  }, [open, groupId]);

  useEffect(() => {
    if (!open) {
      setPhase('select');
      setFile(null);
      setError(null);
      setSession(null);
      setResult(null);
      setDecisions({});
      setMappings({});
    } else {
      setKind(defaultKind ?? 'auto');
    }
  }, [open, defaultKind]);

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setFile(event.target.files?.[0] ?? null);
    setError(null);
  };

  const readAsBase64 = async (selected: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(new Error('读取 ZIP 文件失败。'));
      reader.readAsDataURL(selected);
    });

  const handleAnalyze = async (): Promise<void> => {
    if (!file) {
      setError('请先选择 ZIP 文件。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const base64 = await readAsBase64(file);
      const next = await libraryApi.analyzeZip(file.name, base64, kind === 'auto' ? undefined : kind);
      setSession(next);
      setTarget(fixedProjectId ? 'project' : next.target);
      setDecisions(Object.fromEntries(next.candidates.map((candidate) => [
        candidate.key,
        { key: candidate.key, action: candidate.defaultAction, name: candidate.name, category: candidate.category },
      ])));
      setMappings({});
      setPhase('preview');
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const buildRequest = (onlyKeys?: string[]): AssetImportConfirmRequest => ({
    sessionId: session!.sessionId,
    target,
    ...(target === 'project' ? { projectId } : {}),
    ...(targetGroupId ? { groupId: targetGroupId } : {}),
    ...(onlyKeys ? { onlyKeys } : {
      decisions: Object.values(decisions),
      mappings: Object.entries(mappings)
        .filter(([, choice]) => choice.target !== 'skip')
        .map(([path, choice]) => ({
          path,
          candidateKey: choice.target === 'new' ? '' : choice.target,
          ...(choice.target === 'new' && choice.name.trim() ? { name: choice.name.trim() } : {}),
          role: choice.role,
        })) as ImportManualMapping[],
    }),
  });

  const handleConfirm = async (onlyKeys?: string[]): Promise<void> => {
    if (!session) return;
    if (target === 'project' && !projectId) {
      setError('导入到项目素材库时必须选择项目。');
      return;
    }
    if (!targetGroupId) {
      setError('请先选择目标素材组。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await libraryApi.confirmImport(buildRequest(onlyKeys));
      setResult(next);
      setPhase('result');
      if (next.imported.length > 0) onImported();
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async (): Promise<void> => {
    if (session) {
      try {
        await libraryApi.discardImport(session.sessionId);
      } catch {
        // 会话可能已结束，放弃失败不阻塞关闭
      }
    }
    onClose();
  };

  const updateDecision = (key: string, patch: Partial<ImportDecision>): void => {
    setDecisions((current) => ({
      ...current,
      [key]: { ...(current[key] ?? { key, action: 'import' }), ...patch },
    }));
  };

  const roles = session ? rolesFor(session) : ([] as string[]);
  const failedKeys = result?.failed.map((item) => item.key) ?? [];

  return (
    <Modal
      open={open}
      title={phase === 'select' ? '导入 ZIP 素材包' : phase === 'preview' ? '导入映射预览' : '导入结果'}
      widthClass="w-[800px]"
      onClose={() => void handleDiscard()}
      footer={
        phase === 'select' ? (
          <>
            <Button onClick={onClose}>取消</Button>
            <Button variant="primary" loading={busy} onClick={() => void handleAnalyze()}>解析 ZIP</Button>
          </>
        ) : phase === 'preview' ? (
          <>
            <Button onClick={() => void handleDiscard()}>放弃</Button>
            <Button variant="primary" loading={busy} onClick={() => void handleConfirm()}>确认导入</Button>
          </>
        ) : (
          <>
            {failedKeys.length > 0 && result?.sessionRetained && (
              <Button loading={busy} onClick={() => void handleConfirm(failedKeys)}>重试失败项</Button>
            )}
            <Button variant="primary" onClick={onClose}>完成</Button>
          </>
        )
      }
    >
      {error && (
        <div className="mb-4 rounded border border-danger bg-panel px-3 py-2 text-sm text-danger">{error}</div>
      )}

      {phase === 'select' && (
        <div className="space-y-4">
          <p className="text-xs leading-5 text-muted">
            支持人物（character.json + standing/ sitting/）、场景（scene.json + background.png）、道具（目录内直接放图片）标准 ZIP。
            解析只会生成预览，不会写入素材库。
          </p>
          <div>
            <label className="field-label" htmlFor="import-kind">素材类型</label>
            <select
              id="import-kind"
              className="field-input"
              value={kind}
              onChange={(event) => setKind(event.target.value as KindChoice)}
            >
              <option value="auto">自动识别</option>
              <option value="character">人物 ZIP</option>
              <option value="scene">场景 ZIP</option>
              <option value="prop">道具 ZIP</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="import-file">ZIP 文件</label>
            <input id="import-file" type="file" accept=".zip,application/zip" className="field-input" onChange={onFileChange} />
            {file && <p className="mt-1 text-xs text-muted">已选择：{file.name}（{(file.size / 1024).toFixed(1)} KB）</p>}
          </div>
          <p className="text-xs text-muted">限制：最多 500 个文件、解压后 60 MB、单文件 10 MB；拒绝路径穿越与加密压缩包。</p>
        </div>
      )}

      {phase === 'preview' && session && (
        <div className="space-y-4">
          <div className="rounded border border-line bg-subtle px-3 py-2 text-xs leading-6 text-muted">
            <div>文件：{session.filename} · 识别类型：{KIND_LABELS[session.kind]}{session.autoDetectedKind ? '（自动）' : '（指定）'}</div>
            <div>识别素材 {session.candidates.length} 个 · 文件 {session.totalFiles} 个 · 图片 {session.imageFiles} 个 · 总大小 {(session.totalBytes / 1024).toFixed(1)} KB</div>
            <div>缺失文件 {session.missingFiles.length} 个 · 无法识别文件 {session.unrecognized.length} 个 · 警告 {session.warnings.length} 条</div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label" htmlFor="import-group">目标素材组</label>
              <select
                id="import-group"
                className="field-input"
                value={targetGroupId}
                onChange={(event) => setTargetGroupId(event.target.value)}
                data-testid="import-group-select"
              >
                {groups.length === 0 && <option value="">暂无素材组</option>}
                {groups.map((item) => (
                  <option key={item.groupId} value={item.groupId}>{item.name}</option>
                ))}
              </select>
            </div>
            {fixedProjectId && (
              <div>
                <label className="field-label">目标项目</label>
                <p className="field-input flex items-center text-sm text-muted">
                  {projects.find((item) => item.id === projectId)?.name ?? projectId}
                </p>
              </div>
            )}
          </div>
          {fixedProjectId && (
            <p className="text-xs leading-5 text-muted">由工作台发起的导入，素材归属上面选定的素材组；导入完成后可在资源选择器中使用。</p>
          )}

          <div>
            <p className="field-label">素材映射（可改名、分类、处理重名）</p>
            {session.candidates.length === 0 ? (
              <p className="text-xs text-muted">未识别到可直接导入的素材，请在下方手动映射无法识别的图片。</p>
            ) : (
              <div className="space-y-2">
                {session.candidates.map((candidate) => {
                  const decision = decisions[candidate.key];
                  return (
                    <div key={candidate.key} className="rounded border border-line px-3 py-2">
                      <div className="flex items-center gap-2">
                        <input
                          aria-label={`导入名称 ${candidate.key}`}
                          className="field-input flex-1"
                          value={decision?.name ?? candidate.name}
                          onChange={(event) => updateDecision(candidate.key, { name: event.target.value })}
                        />
                        <input
                          aria-label={`导入分类 ${candidate.key}`}
                          className="field-input w-[100px]"
                          value={decision?.category ?? candidate.category}
                          onChange={(event) => updateDecision(candidate.key, { category: event.target.value })}
                        />
                        <select
                          aria-label={`导入动作 ${candidate.key}`}
                          className="field-input w-[150px]"
                          value={decision?.action ?? candidate.defaultAction}
                          onChange={(event) => updateDecision(candidate.key, { action: event.target.value as ImportAction })}
                        >
                          {(['import', 'skip', 'rename', 'copy'] as const).map((action) => (
                            <option key={action} value={action}>{IMPORT_ACTION_LABELS[action]}</option>
                          ))}
                        </select>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {RECOGNITION_LABELS[candidate.recognition]} · {candidate.files.length} 个图片
                        {candidate.duplicate && <span className="text-warning"> · 重名：{candidate.duplicate.name}（不会覆盖）</span>}
                        {candidate.missing.length > 0 && <span className="text-warning"> · 缺失：{candidate.missing.join('、')}</span>}
                        {candidate.issues.length > 0 && <span className="text-warning"> · {candidate.issues.join('；')}</span>}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {session.unrecognized.length > 0 && (
            <div>
              <p className="field-label">无法识别的图片（可手动映射，不会丢弃）</p>
              <div className="space-y-2">
                {session.unrecognized.map((item: ImportUnrecognizedFile) => {
                  const choice = mappings[item.path];
                  return (
                    <div key={item.path} className="rounded border border-dashed border-line px-3 py-2">
                      <p className="mb-1 truncate text-xs text-muted" title={item.reason}>{item.path}（{(item.size / 1024).toFixed(1)} KB）</p>
                      <div className="flex items-center gap-2">
                        <select
                          aria-label={`映射目标 ${item.path}`}
                          className="field-input flex-1"
                          value={choice?.target ?? 'skip'}
                          onChange={(event) => setMappings((current) => ({
                            ...current,
                            [item.path]: { target: event.target.value, role: choice?.role ?? 'auto', name: choice?.name ?? '' },
                          }))}
                        >
                          <option value="skip">跳过此文件</option>
                          <option value="new">新建素材</option>
                          {session.candidates.map((candidate) => (
                            <option key={candidate.key} value={candidate.key}>归入：{candidate.name}</option>
                          ))}
                        </select>
                        <select
                          aria-label={`映射角色 ${item.path}`}
                          className="field-input w-[170px]"
                          value={choice?.role ?? 'auto'}
                          onChange={(event) => setMappings((current) => ({
                            ...current,
                            [item.path]: { target: choice?.target ?? 'skip', role: event.target.value as ImportMappingRole, name: choice?.name ?? '' },
                          }))}
                        >
                          {roles.map((role) => <option key={role} value={role}>{IMPORT_MAPPING_ROLE_LABELS[role] ?? poseRoleLabel(role)}</option>)}
                        </select>
                        {choice?.target === 'new' && (
                          <input
                            aria-label={`新素材名称 ${item.path}`}
                            className="field-input w-[130px]"
                            placeholder="新素材名称"
                            value={choice.name}
                            onChange={(event) => setMappings((current) => ({
                              ...current,
                              [item.path]: { ...current[item.path], name: event.target.value },
                            }))}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {(session.missingFiles.length > 0 || session.warnings.length > 0) && (
            <div className="rounded border border-warning px-3 py-2 text-xs leading-6 text-warning">
              {session.missingFiles.length > 0 && <div>缺失文件：{session.missingFiles.join('、')}</div>}
              {session.warnings.slice(0, 6).map((warning) => <div key={warning}>{warning}</div>)}
            </div>
          )}
        </div>
      )}

      {phase === 'result' && result && (
        <div className="space-y-4">
          <p className="text-sm text-ink">
            成功 {result.imported.length} 个 · 跳过 {result.skipped.length} 个 · 失败 {result.failed.length} 个
          </p>
          <ResultList title="成功导入" items={result.imported.map((item) => `${item.name}（${item.files} 个文件）`)} />
          <ResultList title="已跳过" items={result.skipped.map((item) => `${item.name}${item.reason ? `：${item.reason}` : ''}`)} />
          <ResultList title="失败（可重试）" items={result.failed.map((item) => `${item.name}：${item.reason ?? '未知原因'}`)} />
          {result.warnings.length > 0 && <ResultList title="提示" items={result.warnings} />}
          {result.sessionRetained && <p className="text-xs text-muted">会话已保留，可点击「重试失败项」。</p>}
        </div>
      )}
    </Modal>
  );
}

function ResultList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="field-label">{title}</p>
      <ul className="space-y-1 text-xs text-muted">
        {items.map((item, index) => <li key={`${index}-${item}`} className="rounded bg-subtle px-2 py-1">{item}</li>)}
      </ul>
    </div>
  );
}
