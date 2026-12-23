import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ACTION_SEMANTICS,
  ACTION_SEMANTIC_LABELS,
  CHARACTER_MODE_LABELS,
  CHARACTER_MODES,
  PARSE_ERROR_LABELS,
  PROJECT_LANGUAGE_LABELS,
  SCRIPT_MATCH_STATE_LABELS,
  matchResourceKindLabel,
  scriptResponseSchema,
  type ApplyScriptResult,
  type CharacterMode,
  type DialogueMatch,
  type MatchResource,
  type Project,
  type ScriptMatchState,
  type ScriptMatches,
  type ScriptResponse,
  type SemanticMapping,
} from '@animation/shared';
import Button from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import DraftRestoreBanner from '../components/DraftRestoreBanner';
import InspectorSection from '../components/InspectorSection';
import StatusBadge from '../components/StatusBadge';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { ErrorBanner, NoticeBanner, SelectField } from '../components/fields';
import { getErrorMessage, projectsApi, scriptApi } from '../lib/api';
import { formatDateTime } from '../lib/format';
import {
  autoMatchDialogue,
  evaluateMatchResource,
  kindsForMode,
  resourceOptions,
  type MatchResourceKind,
} from '../lib/scriptMatch';
import { clearLocalDraft, loadLocalDraft, useAutosave } from '../lib/useAutosave';
import type { LocalDraft, ResolvedProject } from '../lib/types';
import { useUnsavedChangesGuard } from '../lib/useUnsavedChangesGuard';

const STATE_TONES: Record<ScriptMatchState, string> = {
  matched: 'border-success/50 text-success',
  unmatched: 'border-line text-muted',
  invalid: 'border-danger/50 text-danger',
  disabled: 'border-warning/50 text-warning',
  needs_review: 'border-accent/50 text-accent',
};

const SEMANTIC_OPTIONS = ACTION_SEMANTICS.map((item) => ({ value: item.id, label: item.label }));
const MODE_OPTIONS = CHARACTER_MODES.map((value) => ({ value, label: CHARACTER_MODE_LABELS[value] }));
const KIND_LABELS: Record<MatchResourceKind, string> = {
  pose: '姿态',
  sequence: '图片序列',
  motion: '骨骼动作',
};

function StateBadge({ state }: { state: ScriptMatchState }) {
  return (
    <span className={`inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 text-[10px] leading-none ${STATE_TONES[state]}`}>
      {SCRIPT_MATCH_STATE_LABELS[state]}
    </span>
  );
}

const SCRIPT_PLACEHOLDER = `# 场景：客厅
# 角色：老王、小李
老王（自然站立）：你回来了？
小李（坐着）：我在等你。
老王：我不知道啊。`;

/**
 * 剧本与匹配页（PRD 11）：固定格式剧本编辑 → 解析 → 匹配结果（角色 / 对白）人工确认 →
 * 语义映射 → 应用到舞台。所有修改自动保存为项目剧本草稿（防抖），解析与应用由用户显式触发。
 */
export default function ScriptPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const localKey = projectId ? `script:${projectId}` : undefined;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [resolved, setResolved] = useState<ResolvedProject | null>(null);
  const [doc, setDoc] = useState<ScriptResponse | null>(null);
  const [localDraft, setLocalDraft] = useState<LocalDraft<ScriptResponse> | null>(null);
  const [parsing, setParsing] = useState(false);

  const [applyOpen, setApplyOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyScriptResult | null>(null);

  const [editing, setEditing] = useState<number | null>(null);
  const [editMode, setEditMode] = useState<CharacterMode>('image');
  const [editKind, setEditKind] = useState<MatchResourceKind>('pose');
  const [editResourceId, setEditResourceId] = useState('');

  const [mapCharacterId, setMapCharacterId] = useState('');
  const [mapSemantic, setMapSemantic] = useState<SemanticMapping['semantic']>('sit_down');
  const [mapModeOverride, setMapModeOverride] = useState<CharacterMode | null>(null);
  const [mapKindOverride, setMapKindOverride] = useState<MatchResourceKind | null>(null);
  const [mapResourceOverride, setMapResourceOverride] = useState('');

  const save = useAutosave<ScriptResponse>({
    value: doc,
    enabled: Boolean(projectId) && doc !== null,
    ...(localKey ? { localKey } : {}),
    onSave: async (value) => {
      if (!projectId) return;
      await scriptApi.save(projectId, value);
    },
  });
  const { markSaved } = save;

  const guard = useUnsavedChangesGuard({
    when: save.status !== 'saved' && !loading && doc !== null,
    onSave: save.saveNow,
  });

  useEffect(() => {
    if (!projectId) {
      setLoading(false);
      setLoadError('缺少项目 ID。');
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setLocalDraft(null);
    setApplyResult(null);
    Promise.all([projectsApi.get(projectId), scriptApi.get(projectId), projectsApi.resolved(projectId)])
      .then(([nextProject, script, nextResolved]) => {
        if (!active) return;
        // markSaved 会清掉本地草稿，必须先读出草稿再标记已保存
        const key = `script:${projectId}`;
        const draft = loadLocalDraft<ScriptResponse>(key);
        setProject(nextProject);
        setResolved(nextResolved);
        setDoc(script);
        markSaved(script);
        setLoading(false);
        if (draft) {
          if (JSON.stringify(draft.value) === JSON.stringify(script)) {
            clearLocalDraft(key);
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
  }, [projectId, markSaved]);

  const resolvedCharacters = useMemo(() => {
    if (!resolved) return [];
    return Object.values(resolved.characters).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }, [resolved]);

  const draftPoseById = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const scene of doc?.draft?.scenes ?? []) {
      for (const dialogue of scene.dialogues) {
        map.set(dialogue.id, dialogue.poseId);
      }
    }
    return map;
  }, [doc?.draft]);

  useEffect(() => {
    if (!resolved) return;
    const chars = Object.values(resolved.characters);
    if (chars.length === 0) return;
    setMapCharacterId((prev) => (prev && resolved.characters[prev] ? prev : chars[0].assetId));
  }, [resolved]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1200px] px-6 py-10 text-sm text-muted">正在加载剧本…</div>
    );
  }

  if (loadError || !projectId || !project || !doc) {
    return (
      <div className="mx-auto max-w-[720px] px-6 py-10">
        <ErrorBanner message={loadError ?? '项目不存在或已被删除。'} />
        <Button className="mt-4" onClick={() => navigate('/')}>
          返回项目首页
        </Button>
      </div>
    );
  }

  const draft = doc.draft;
  const matches = doc.matches;
  const characterOptions = [
    { value: '', label: '（未匹配人物）' },
    ...resolvedCharacters.map((asset) => ({ value: asset.assetId, label: `${asset.name}（${asset.assetId}）` })),
  ];

  const updateOriginal = (text: string): void => {
    setDoc((prev) => (prev ? { ...prev, original: text } : prev));
  };

  const patchMatches = (updater: (prev: ScriptMatches) => ScriptMatches): void => {
    setDoc((prev) => {
      if (!prev || !prev.matches) return prev;
      return { ...prev, matches: updater(prev.matches) };
    });
  };

  const patchDialogueAt = (index: number, updater: (row: DialogueMatch) => DialogueMatch): void => {
    patchMatches((prev) => ({
      ...prev,
      dialogues: prev.dialogues.map((row, i) => (i === index ? updater(row) : row)),
    }));
  };

  const charMatchOf = (characterName: string) => matches?.characters.find((item) => item.name === characterName);
  const assetOf = (characterId: string | null | undefined) =>
    characterId && resolved ? resolved.characters[characterId] : undefined;
  const filesOf = (characterId: string | null | undefined): string[] =>
    characterId && resolved ? resolved.files[characterId] ?? [] : [];

  const handleParse = async (): Promise<void> => {
    if (parsing) return;
    setParsing(true);
    setActionError(null);
    setHint(null);
    setEditing(null);
    try {
      const response = await scriptApi.parse(projectId, doc.original);
      setDoc(response);
      markSaved(response);
      setLocalDraft(null);
      setApplyResult(null);
      const nextResolved = await projectsApi.resolved(projectId).catch(() => null);
      if (nextResolved) setResolved(nextResolved);
    } catch (cause) {
      setActionError(getErrorMessage(cause));
    } finally {
      setParsing(false);
    }
  };

  const restoreScriptDraft = (): void => {
    if (!localDraft) return;
    const parsed = scriptResponseSchema.safeParse(localDraft.value);
    if (!parsed.success) {
      setActionError('本地草稿格式无效，已丢弃。');
      if (localKey) clearLocalDraft(localKey);
      setLocalDraft(null);
      return;
    }
    setDoc(parsed.data);
    setLocalDraft(null);
    setActionError(null);
  };

  const discardScriptDraft = (): void => {
    if (localKey) clearLocalDraft(localKey);
    setLocalDraft(null);
  };

  const changeCharacterMatch = (index: number, value: string): void => {
    const current = matches?.characters[index];
    if (!current) return;
    const nextId = value === '' ? null : value;
    const asset = assetOf(nextId);
    const files = filesOf(nextId);
    patchMatches((prev) => ({
      ...prev,
      characters: prev.characters.map((item, i) =>
        i === index
          ? {
              ...item,
              characterId: nextId,
              state: nextId ? (asset ? 'matched' : 'invalid') : 'unmatched',
              reason: nextId
                ? asset
                  ? '已手动指定人物素材。'
                  : '该人物素材在项目中不可用。'
                : '已手动清除人物匹配。',
            }
          : item,
      ),
      dialogues: prev.dialogues.map((dialogue) => {
        if (dialogue.characterName !== current.name || dialogue.manual) return dialogue;
        const result = autoMatchDialogue({
          characterName: dialogue.characterName,
          characterId: asset ? asset.assetId : null,
          asset,
          poseId: draftPoseById.get(dialogue.dialogueId),
          semanticMappings: prev.semanticMappings,
          files,
        });
        return { ...dialogue, ...result };
      }),
    }));
    setActionError(null);
  };

  const openResourceEditor = (index: number): void => {
    const row = matches?.dialogues[index];
    if (!row) return;
    const asset = assetOf(charMatchOf(row.characterName)?.characterId);
    const mode: CharacterMode = row.resource?.mode ?? asset?.defaultAnimationMode ?? 'image';
    const kinds = kindsForMode(mode);
    const kind: MatchResourceKind =
      row.resource && kinds.includes(row.resource.kind) ? row.resource.kind : kinds[0];
    const options = resourceOptions(asset, mode, kind);
    const resourceId = row.resource?.resourceId ?? options[0]?.value ?? '';
    setEditing(index);
    setEditMode(mode);
    setEditKind(kind);
    setEditResourceId(resourceId);
    setHint(null);
  };

  const confirmManualResource = (index: number): void => {
    const row = matches?.dialogues[index];
    if (!row) return;
    const characterId = charMatchOf(row.characterName)?.characterId ?? null;
    const asset = assetOf(characterId);
    if (!characterId || !asset) {
      setHint(`请先在上方「角色匹配」中为「${row.characterName}」指定可用的人物素材，再手动指定匹配资源。`);
      return;
    }
    if (!editResourceId) {
      setHint('请选择要指定的资源。');
      return;
    }
    const resource: MatchResource = { mode: editMode, kind: editKind, resourceId: editResourceId, semantic: '' };
    const check = evaluateMatchResource(asset, resource, filesOf(characterId));
    patchDialogueAt(index, (item) => ({
      ...item,
      characterId,
      resource,
      state: check.state,
      reason: check.state === 'matched' ? '已手动指定匹配资源。' : check.reason,
      manual: true,
    }));
    setEditing(null);
    setHint(null);
  };

  const disableDialogue = (index: number): void => {
    patchDialogueAt(index, (item) => ({ ...item, state: 'disabled', reason: '已手动停用该句对白。', manual: true }));
    setEditing(null);
  };

  const clearDialogue = (index: number): void => {
    patchDialogueAt(index, (item) => ({
      ...item,
      state: 'unmatched',
      reason: '已手动清除匹配。',
      resource: null,
      manual: true,
    }));
    setEditing(null);
  };

  const restoreAutoMatch = (index: number): void => {
    const row = matches?.dialogues[index];
    if (!row) return;
    const characterId = charMatchOf(row.characterName)?.characterId ?? null;
    const asset = assetOf(characterId);
    const result = autoMatchDialogue({
      characterName: row.characterName,
      characterId,
      asset,
      poseId: draftPoseById.get(row.dialogueId),
      semanticMappings: matches?.semanticMappings ?? [],
      files: filesOf(characterId),
    });
    patchDialogueAt(index, (item) => ({ ...item, ...result, manual: false }));
    setEditing(null);
    setHint(null);
  };

  // 语义映射新增表单的派生值（未显式选择时跟随所人物默认模式与第一个可用资源）
  const effectiveMapCharId =
    mapCharacterId && resolved?.characters[mapCharacterId] ? mapCharacterId : resolvedCharacters[0]?.assetId ?? '';
  const mapAsset = assetOf(effectiveMapCharId);
  const mapMode: CharacterMode = mapModeOverride ?? mapAsset?.defaultAnimationMode ?? 'image';
  const mapKindChoices = kindsForMode(mapMode);
  const mapKind: MatchResourceKind =
    mapKindOverride && mapKindChoices.includes(mapKindOverride) ? mapKindOverride : mapKindChoices[0];
  const mapResourceChoices = resourceOptions(mapAsset, mapMode, mapKind);
  const mapResourceId = mapResourceChoices.some((option) => option.value === mapResourceOverride)
    ? mapResourceOverride
    : mapResourceChoices[0]?.value ?? '';

  const addSemanticMapping = (): void => {
    if (!matches) return;
    if (!effectiveMapCharId) {
      setHint('项目中没有可用人物素材，无法添加语义映射。');
      return;
    }
    if (!mapResourceId) {
      setHint('请选择映射到的资源。');
      return;
    }
    if (
      matches.semanticMappings.some(
        (item) => item.characterId === effectiveMapCharId && item.semantic === mapSemantic && item.mode === mapMode,
      )
    ) {
      setHint('已存在同一人物、语义动作与模式的映射，请先删除旧映射。');
      return;
    }
    const entry: SemanticMapping = {
      semantic: mapSemantic,
      characterId: effectiveMapCharId,
      mode: mapMode,
      kind: mapKind,
      resourceId: mapResourceId,
    };
    patchMatches((prev) => ({ ...prev, semanticMappings: [...prev.semanticMappings, entry] }));
    setHint(null);
  };

  const removeSemanticMapping = (index: number): void => {
    patchMatches((prev) => ({
      ...prev,
      semanticMappings: prev.semanticMappings.filter((_, i) => i !== index),
    }));
  };

  const errorCount = draft?.errors.length ?? 0;
  const canApply = Boolean(draft && errorCount === 0 && draft.scenes.length > 0 && matches);

  const handleApply = async (): Promise<void> => {
    if (!projectId || applying) return;
    setApplying(true);
    setActionError(null);
    try {
      const savedOk = await save.saveNow();
      if (!savedOk) {
        setApplyOpen(false);
        setActionError('剧本草稿保存失败，未应用到舞台。请先解决保存问题后再试。');
        return;
      }
      const result = await scriptApi.apply(projectId);
      setApplyOpen(false);
      setApplyResult(result);
    } catch (cause) {
      setApplyOpen(false);
      setActionError(getErrorMessage(cause));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1200px] px-6 py-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" onClick={() => navigate('/')}>
          ← 项目首页
        </Button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold text-ink">{project.name} · 剧本与匹配</h1>
          <p className="text-[11px] text-muted">
            {PROJECT_LANGUAGE_LABELS[project.language]} · {project.width}×{project.height} · 更新时间 {formatDateTime(project.updatedAt)}
          </p>
        </div>
        <StatusBadge status={save.status} />
        {save.lastSavedAt && <span className="text-[11px] text-muted">上次保存 {formatDateTime(save.lastSavedAt)}</span>}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="secondary" onClick={() => navigate(`/projects/${projectId}`)}>
            打开工作台
          </Button>
          <Button variant="secondary" loading={parsing} disabled={parsing} onClick={() => void handleParse()}>
            解析剧本
          </Button>
          <Button
            variant="primary"
            disabled={!canApply}
            title={canApply ? undefined : '需要先解析剧本且没有解析错误'}
            onClick={() => {
              setApplyResult(null);
              setApplyOpen(true);
            }}
          >
            应用到舞台
          </Button>
        </div>
      </div>

      {localDraft && (
        <div className="mt-4">
          <DraftRestoreBanner
            savedAt={localDraft.savedAt}
            onRestore={restoreScriptDraft}
            onDiscard={discardScriptDraft}
            label="检测到本地有尚未保存到服务器的剧本草稿"
          />
        </div>
      )}
      {actionError && (
        <div className="mt-4">
          <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
        </div>
      )}
      {save.status === 'error' && save.error && (
        <div className="mt-4 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <ErrorBanner message={`剧本草稿保存失败：${save.error}`} />
          </div>
          <Button variant="secondary" className="h-9 shrink-0 px-3 text-xs" onClick={save.retry}>
            重试保存
          </Button>
        </div>
      )}
      {applyResult && (
        <div className="mt-4 space-y-2">
          <NoticeBanner tone="success">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                已应用 {applyResult.appliedCount} 句对白到舞台
                {applyResult.skipped.length > 0 ? `，跳过 ${applyResult.skipped.length} 句。` : '。'}
              </span>
              <Button variant="secondary" className="h-7 px-2 text-[11px]" onClick={() => navigate(`/projects/${projectId}`)}>
                打开工作台查看
              </Button>
            </div>
          </NoticeBanner>
          {applyResult.skipped.length > 0 && (
            <div className="rounded border border-warning/40 bg-warning/5 px-3 py-2 text-[11px] leading-5 text-warning">
              <p className="font-medium">跳过的对白：</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {applyResult.skipped.map((item, index) => (
                  <li key={`${item.dialogueId}-${index}`}>
                    {item.dialogueId}：{item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {applyResult.warnings.length > 0 && (
            <div className="rounded border border-warning/40 bg-warning/5 px-3 py-2 text-[11px] leading-5 text-warning">
              <p className="font-medium">提示：</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {applyResult.warnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="mt-5 space-y-4">
        <InspectorSection
          title="剧本原文（固定格式）"
          description="支持中文/泰文/英文关键字；格式：# 场景：名称 / # 角色：角色A、角色B / 角色名（姿态）：对白内容（姿态省略时继承上一句）。"
        >
          <textarea
            className="field-input min-h-[220px] font-mono text-xs leading-5"
            value={doc.original}
            placeholder={SCRIPT_PLACEHOLDER}
            spellCheck={false}
            onChange={(event) => updateOriginal(event.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted">
            <span>修改后自动保存草稿（防抖 1.2 秒）；点击「解析剧本」才会重新生成解析结果与匹配建议。</span>
            {draft && (
              <span>
                当前草稿：{draft.scenes.length} 个场景，
                {draft.scenes.reduce((sum, scene) => sum + scene.dialogues.length, 0)} 句对白
              </span>
            )}
          </div>
        </InspectorSection>

        {draft && draft.errors.length > 0 && (
          <div className="rounded border border-danger/40 bg-danger/5 px-3 py-2 text-[11px] leading-5 text-danger">
            <p className="font-medium">解析错误（{draft.errors.length} 条），修正后需重新解析：</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {draft.errors.map((error, index) => (
                <li key={index}>
                  第 {error.line} 行{error.column ? ` 第 ${error.column} 列` : ''} · {PARSE_ERROR_LABELS[error.type]}：{error.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {draft && draft.warnings.length > 0 && (
          <div className="rounded border border-warning/40 bg-warning/5 px-3 py-2 text-[11px] leading-5 text-warning">
            <p className="font-medium">解析提示：</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {draft.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {draft && (
          <InspectorSection title={`解析结果（${draft.scenes.length} 个场景）`}>
            {draft.scenes.length === 0 && <p className="text-xs text-muted">尚未解析出场景。</p>}
            <div className="space-y-2">
              {draft.scenes.map((scene) => (
                <div key={scene.id} className="rounded border border-line bg-panel px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{scene.name}</span>
                    <span className="text-[11px] text-muted">
                      {scene.id} · 角色 {scene.characters.map((character) => `${character.name}（${character.initialPoseId ?? character.initialPosture}）`).join('、') || '无'} ·{' '}
                      {scene.dialogues.length} 句对白
                    </span>
                  </div>
                  {scene.dialogues.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 text-[11px] leading-5 text-muted">
                      {scene.dialogues.map((dialogue) => {
                        const speaker = scene.characters.find((character) => character.id === dialogue.characterId);
                        return (
                          <li key={dialogue.id} className="truncate">
                            <span className="text-ink">{speaker?.name ?? dialogue.characterId}</span>
                            <span>（{dialogue.poseId ?? dialogue.posture}）：</span>
                            <span>{dialogue.text}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </InspectorSection>
        )}

        {!draft && (
          <NoticeBanner tone="info">
            还没有解析剧本。粘贴或编写固定格式剧本后，点击右上角「解析剧本」生成解析结果与匹配建议。
          </NoticeBanner>
        )}

        {matches && (
          <>
            <InspectorSection
              title={`角色匹配（${matches.characters.length}）`}
              description="角色名 → 项目内已启用的人物素材。手动改绑后，该角色未手动确认的对白会按新人物即时重算自动匹配。"
            >
              {resolvedCharacters.length === 0 && (
                <NoticeBanner tone="warning" className="mb-3">
                  项目内尚无可用人物素材：请在项目首页关联素材组并发布人物素材后重新解析。
                </NoticeBanner>
              )}
              {matches.characters.length === 0 && <p className="text-xs text-muted">剧本中没有识别到角色。</p>}
              <div className="space-y-1.5">
                {matches.characters.map((item, index) => (
                  <div key={item.name} className="grid grid-cols-[120px_260px_84px_1fr] items-center gap-3 rounded border border-line bg-panel px-3 py-2 text-xs">
                    <span className="truncate font-medium text-ink" title={item.name}>
                      {item.name}
                    </span>
                    <SelectField
                      value={item.characterId ?? ''}
                      onChange={(value) => changeCharacterMatch(index, value)}
                      options={
                        item.characterId && !resolved?.characters[item.characterId]
                          ? [{ value: item.characterId, label: `${item.characterId}（项目内不可用）` }, ...characterOptions]
                          : characterOptions
                      }
                    />
                    <StateBadge state={item.state} />
                    <span className="min-w-0 truncate text-[11px] text-muted" title={item.reason}>
                      {item.reason || '自动匹配：角色名与人物素材名完全一致。'}
                    </span>
                  </div>
                ))}
              </div>
            </InspectorSection>

            <InspectorSection
              title={`对白匹配（${matches.dialogues.length} 句）`}
              description="每句对白显示匹配状态与原因；可手动指定资源、恢复自动、停用或清除。只有状态为「已匹配」的对白会在应用剧本时写入舞台。"
            >
              {hint && <ErrorBanner className="mb-3" message={hint} onClose={() => setHint(null)} />}
              {matches.dialogues.length === 0 && <p className="text-xs text-muted">没有对白匹配记录。</p>}
              <div className="space-y-2">
                {matches.dialogues.map((row, index) => {
                  const charMatch = charMatchOf(row.characterName);
                  const targetCharacterId = charMatch?.characterId ?? null;
                  const targetAsset = assetOf(targetCharacterId);
                  const isEditing = editing === index;
                  const editKinds = kindsForMode(editMode);
                  const editOptions = resourceOptions(targetAsset, editMode, editKind);
                  return (
                    <div key={`${row.dialogueId}-${index}`} className="rounded border border-line bg-panel p-2.5">
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <StateBadge state={row.state} />
                          {row.manual && (
                            <span className="rounded border border-accent/50 px-1 text-[10px] leading-4 text-accent">手动</span>
                          )}
                          <span className="text-[11px] text-muted">
                            {row.sceneName} · 第 {row.sourceLine} 行
                          </span>
                          <span className="font-medium text-ink">{row.characterName}</span>
                          <span className="min-w-0 max-w-full truncate text-ink" title={row.text}>
                            {row.text}
                          </span>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditing(null) : openResourceEditor(index))}
                            className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                          >
                            {isEditing ? '收起指定' : '手动指定'}
                          </button>
                          <button
                            type="button"
                            onClick={() => restoreAutoMatch(index)}
                            className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                          >
                            恢复自动
                          </button>
                          <button
                            type="button"
                            onClick={() => disableDialogue(index)}
                            className="h-6 rounded border border-line px-2 text-[11px] text-warning hover:border-warning"
                          >
                            停用
                          </button>
                          <button
                            type="button"
                            onClick={() => clearDialogue(index)}
                            className="h-6 rounded border border-line px-2 text-[11px] text-muted hover:border-danger hover:text-danger"
                          >
                            清除
                          </button>
                        </div>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                        <span>
                          资源：
                          {row.resource
                            ? `${CHARACTER_MODE_LABELS[row.resource.mode]} · ${matchResourceKindLabel(row.resource.kind)} · ${row.resource.resourceId}${row.resource.semantic ? ` · 语义 ${row.resource.semantic}` : ''}`
                            : '无'}
                        </span>
                        {row.characterId && (
                          <span>人物：{resolved?.characters[row.characterId]?.name ?? `${row.characterId}（不可用）`}</span>
                        )}
                        {row.reason && <span className={row.state === 'matched' ? 'text-success' : 'text-warning'}>原因：{row.reason}</span>}
                      </div>
                      {isEditing && (
                        <div className="mt-2 rounded border border-accent/40 bg-page p-2.5">
                          {!targetCharacterId || !targetAsset ? (
                            <p className="text-[11px] leading-5 text-warning">
                              角色「{row.characterName}」尚未匹配到项目内可用的人物素材。请先在「角色匹配」中选择人物。
                            </p>
                          ) : (
                            <div className="grid grid-cols-[120px_130px_1fr_auto] items-end gap-2">
                              <SelectField
                                label="模式"
                                value={editMode}
                                onChange={(value) => {
                                  const nextMode = value as CharacterMode;
                                  const kinds = kindsForMode(nextMode);
                                  setEditMode(nextMode);
                                  setEditKind(kinds[0]);
                                  setEditResourceId(resourceOptions(targetAsset, nextMode, kinds[0])[0]?.value ?? '');
                                }}
                                options={MODE_OPTIONS}
                              />
                              <SelectField
                                label="资源类型"
                                value={editKind}
                                onChange={(value) => {
                                  const nextKind = value as MatchResourceKind;
                                  setEditKind(nextKind);
                                  setEditResourceId(resourceOptions(targetAsset, editMode, nextKind)[0]?.value ?? '');
                                }}
                                options={editKinds.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                              />
                              <SelectField
                                label={`资源（人物：${targetAsset.name}）`}
                                value={editOptions.some((option) => option.value === editResourceId) ? editResourceId : ''}
                                onChange={(value) => setEditResourceId(value)}
                                options={
                                  editOptions.length > 0
                                    ? editOptions
                                    : [{ value: '', label: `该人物${CHARACTER_MODE_LABELS[editMode]}下没有此类资源` }]
                                }
                              />
                              <div className="flex items-center gap-1.5">
                                <Button variant="primary" className="h-9 px-3 text-xs" onClick={() => confirmManualResource(index)}>
                                  确认指定
                                </Button>
                                <Button variant="ghost" className="h-9 px-2 text-xs" onClick={() => setEditing(null)}>
                                  取消
                                </Button>
                              </div>
                            </div>
                          )}
                          <p className="mt-1.5 text-[10px] leading-4 text-muted">
                            手动指定会覆盖该句的自动匹配结果并标记为「手动」，后续重新解析时若该句内容未变化将保留此指定。
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </InspectorSection>

            <InspectorSection
              title={`语义映射（${matches.semanticMappings.length}）`}
              description="自动匹配在「姿态 ID 直接匹配」失败后，先查这里声明的语义映射，再查资源自身声明的语义动作。修改映射后，可对未手动确认的对白点击「恢复自动」按最新映射重算。"
            >
              {matches.semanticMappings.length === 0 && <p className="text-xs text-muted">还没有语义映射。</p>}
              <div className="space-y-1.5">
                {matches.semanticMappings.map((item, index) => (
                  <div key={`${item.characterId}-${item.semantic}-${item.mode}-${index}`} className="flex items-center justify-between gap-3 rounded border border-line bg-panel px-3 py-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium text-ink">{ACTION_SEMANTIC_LABELS[item.semantic]}</span>
                      <span className="text-muted">→ {resolved?.characters[item.characterId]?.name ?? item.characterId}</span>
                      <span className="text-muted">
                        {CHARACTER_MODE_LABELS[item.mode]} · {matchResourceKindLabel(item.kind)} · {item.resourceId}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeSemanticMapping(index)}
                      className="h-6 shrink-0 rounded border border-line px-2 text-[11px] text-danger hover:border-danger"
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
              <div className="mt-3 rounded border border-line bg-page p-2.5">
                <div className="grid grid-cols-[140px_1fr_120px_130px_1fr_auto] items-end gap-2">
                  <SelectField
                    label="语义动作"
                    value={mapSemantic}
                    onChange={(value) => setMapSemantic(value as SemanticMapping['semantic'])}
                    options={SEMANTIC_OPTIONS}
                  />
                  <SelectField
                    label="人物素材"
                    value={effectiveMapCharId}
                    onChange={(value) => {
                      setMapCharacterId(value);
                      setMapModeOverride(null);
                      setMapKindOverride(null);
                      setMapResourceOverride('');
                    }}
                    options={
                      resolvedCharacters.length > 0
                        ? resolvedCharacters.map((asset) => ({ value: asset.assetId, label: `${asset.name}（${asset.assetId}）` }))
                        : [{ value: '', label: '（项目内暂无可用人物）' }]
                    }
                  />
                  <SelectField
                    label="模式"
                    value={mapMode}
                    onChange={(value) => {
                      setMapModeOverride(value as CharacterMode);
                      setMapKindOverride(null);
                      setMapResourceOverride('');
                    }}
                    options={MODE_OPTIONS}
                  />
                  <SelectField
                    label="资源类型"
                    value={mapKind}
                    onChange={(value) => {
                      setMapKindOverride(value as MatchResourceKind);
                      setMapResourceOverride('');
                    }}
                    options={mapKindChoices.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                  />
                  <SelectField
                    label="资源"
                    value={mapResourceId}
                    onChange={(value) => setMapResourceOverride(value)}
                    options={
                      mapResourceChoices.length > 0
                        ? mapResourceChoices
                        : [{ value: '', label: `该人物${CHARACTER_MODE_LABELS[mapMode]}下没有此类资源` }]
                    }
                  />
                  <Button variant="secondary" className="h-9 px-3 text-xs" onClick={addSemanticMapping}>
                    + 添加映射
                  </Button>
                </div>
              </div>
            </InspectorSection>
          </>
        )}
      </div>

      <ConfirmDialog
        open={applyOpen}
        title="应用到舞台"
        danger
        confirmLabel="确认覆盖并应用"
        busy={applying}
        message={
          <div className="space-y-2 text-xs leading-5">
            <p>
              将按当前解析草稿与匹配结果重建舞台场景：保留已有场景背景、道具对象与交互，使用本次角色与匹配结果重写各场景的人物实例、对白/姿态/序列/动作 Clip。
            </p>
            <p>
              已匹配且可用的对白：{(matches?.dialogues ?? []).filter((item) => item.state === 'matched').length} 句；
              将被跳过的对白：{(matches?.dialogues ?? []).filter((item) => item.state !== 'matched').length} 句。
            </p>
          </div>
        }
        onConfirm={() => void handleApply()}
        onClose={() => {
          if (!applying) setApplyOpen(false);
        }}
      />

      <UnsavedChangesDialog
        open={guard.blocked}
        saving={guard.saving}
        error={guard.saveError}
        status={save.status}
        title="离开剧本编辑器？"
        message="当前剧本、匹配或语义映射修改尚未保存到服务器。选择「保存并继续」会先写入服务器再离开；选择「不保存继续」将离开当前页面并放弃本次未保存的修改。"
        onStay={guard.stay}
        onDiscard={guard.discard}
        onSave={() => void guard.saveAndLeave()}
      />
    </div>
  );
}
