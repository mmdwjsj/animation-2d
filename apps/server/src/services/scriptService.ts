import {
  CHARACTER_MODE_LABELS,
  DRAFT_CHARACTER_ANCHORS,
  DRAFT_TIMING,
  SCRIPT_MATCH_STATE_LABELS,
  applyScriptRequestSchema,
  projectStageSchema,
  saveScriptRequestSchema,
  scriptMatchesSchema,
  scriptPoseCatalogEntryOf,
  type ApplyScriptRequest,
  type ApplyScriptResult,
  type CharacterAsset,
  type CharacterInstance,
  type CharacterMode,
  type DialogueMatch,
  type DraftCharacter,
  type DraftDialogue,
  type DraftScene,
  type MatchResource,
  type ProjectStage,
  type SaveScriptRequest,
  type ScriptCharacterMatch,
  type ScriptDraft,
  type ScriptMatchState,
  type ScriptMatches,
  type ScriptPoseCatalog,
  type ScriptResponse,
  type SemanticMapping,
  type StageClip,
  type StageScene,
} from '@animation/shared';
import { parseScript } from '@animation/script-parser';
import { errors } from '../errors';
import { nowIso } from '../utils/ids';
import { parseOrThrow } from '../utils/parse';
import { sha256Hex } from './contentStore';
import type { MaterialService, ResolvedProject } from './materialService';
import type { ProjectStore } from './projectStore';

interface FreshMatchResult {
  characterId: string | null;
  state: ScriptMatchState;
  reason: string;
  resource: MatchResource | null;
}

interface ResourceCheck {
  state: 'matched' | 'disabled' | 'invalid';
  reason: string;
  resource: MatchResource | null;
}

interface PlannedDialogue {
  dialogue: DraftDialogue;
  characterInstanceId: string;
  characterName: string;
  durationFrames: number;
  startFrame: number;
  resource: MatchResource;
}

/**
 * 剧本解析与匹配（PRD 11）：
 * - 解析器只使用项目内已启用的人物素材姿态目录；
 * - 匹配结果保存稳定 ID，自动匹配只是建议；增量匹配只重算新增或变更节点；
 * - 用户手动指定/确认过的节点（manual）不被覆盖，变更后标记 needs_review；
 * - 应用剧本时以匹配结果生成舞台数据，跳过不可用节点并给出原因。
 */
export class ScriptService {
  constructor(
    private readonly store: ProjectStore,
    private readonly material: MaterialService,
  ) {}

  getScript(projectId: string): ScriptResponse {
    this.store.requireDir(projectId);
    return {
      original: this.store.readScriptOriginal(projectId) ?? '',
      draft: this.store.readScriptDraft(projectId),
      matches: this.store.readScriptMatches(projectId),
    };
  }

  saveScript(projectId: string, request: SaveScriptRequest): ScriptResponse {
    this.store.requireDir(projectId);
    const parsed = parseOrThrow(saveScriptRequestSchema, request, '剧本数据不合法');
    this.store.writeScriptOriginal(projectId, parsed.original);
    this.store.writeScriptDraft(projectId, parsed.draft);
    const matches = parsed.matches ? scriptMatchesSchema.parse({ ...parsed.matches, updatedAt: nowIso() }) : null;
    this.store.writeScriptMatches(projectId, matches);
    return { original: parsed.original, draft: parsed.draft, matches };
  }

  parseScript(projectId: string, text: string): ScriptResponse {
    this.store.requireDir(projectId);
    const resolved = this.material.resolveProject(projectId);
    const charMap = this.charactersByName(resolved);
    const poseCatalog: ScriptPoseCatalog = {};
    for (const [name, asset] of charMap) {
      if (asset.image && asset.image.poses.length > 0) poseCatalog[name] = scriptPoseCatalogEntryOf(asset);
    }
    const draft: ScriptDraft = parseScript(text, { poseCatalog });
    const previous = this.store.readScriptMatches(projectId);
    const matches = this.computeMatches(draft, resolved, charMap, previous, text);
    this.store.writeScriptOriginal(projectId, text);
    this.store.writeScriptDraft(projectId, draft);
    this.store.writeScriptMatches(projectId, matches);
    return { original: text, draft, matches };
  }

  applyScript(projectId: string, request: ApplyScriptRequest): ApplyScriptResult {
    this.store.requireDir(projectId);
    parseOrThrow(applyScriptRequestSchema, request, '应用剧本请求不合法');
    const resolved = this.material.resolveProject(projectId);
    const draft = this.store.readScriptDraft(projectId);
    const matches = this.store.readScriptMatches(projectId);
    if (!draft) throw errors.validation('尚无剧本解析草稿，请先解析剧本。');
    if (draft.errors.length > 0) {
      throw errors.validation(`剧本存在 ${draft.errors.length} 条解析错误，请先修正后再应用。`);
    }
    if (draft.scenes.length === 0) throw errors.validation('剧本没有任何场景，无法应用到舞台。');
    if (!matches) throw errors.validation('缺少剧本匹配结果，请先解析或保存匹配结果。');

    const existingStage = this.store.readStage(projectId);
    const existingScenes = new Map(existingStage.scenes.map((scene) => [scene.sceneId, scene]));
    const matchByDialogueId = new Map(matches.dialogues.map((match) => [match.dialogueId, match]));
    const warnings = [...draft.warnings];
    const skipped: Array<{ dialogueId: string; reason: string }> = [];
    let appliedCount = 0;

    const scenes: StageScene[] = draft.scenes.map((draftScene) => {
      const existing = existingScenes.get(draftScene.id);
      const { characters, instanceByCharacter, characterByDraftId } = this.buildSceneCharacters(
        draftScene,
        matches.characters,
        resolved,
        existing,
        warnings,
      );
      const planned: PlannedDialogue[] = [];
      let cursor = 0;
      for (const dialogue of draftScene.dialogues) {
        const draftCharacter = characterByDraftId.get(dialogue.characterId);
        const characterName = draftCharacter?.name ?? dialogue.characterId;
        const characterInstanceId = instanceByCharacter.get(dialogue.characterId);
        if (!draftCharacter || !characterInstanceId) {
          skipped.push({ dialogueId: dialogue.id, reason: `角色「${characterName}」未匹配到已启用的人物素材。` });
          continue;
        }
        const match = matchByDialogueId.get(dialogue.id);
        if (!match) {
          skipped.push({ dialogueId: dialogue.id, reason: '该句对白缺少匹配结果，请重新解析剧本。' });
          continue;
        }
        if (match.state !== 'matched' || !match.resource) {
          skipped.push({
            dialogueId: dialogue.id,
            reason: match.reason || `匹配状态为「${SCRIPT_MATCH_STATE_LABELS[match.state]}」。`,
          });
          continue;
        }
        const asset = match.characterId ? resolved.characters[match.characterId] : undefined;
        if (!asset) {
          skipped.push({ dialogueId: dialogue.id, reason: '匹配的人物素材未在项目中启用或版本无法解析。' });
          continue;
        }
        const check = this.evaluateResource({
          asset,
          mode: match.resource.mode,
          kind: match.resource.kind,
          resourceId: match.resource.resourceId,
          semantic: match.resource.semantic,
          files: resolved.files[asset.assetId] ?? [],
        });
        if (check.state !== 'matched') {
          skipped.push({ dialogueId: dialogue.id, reason: check.reason });
          continue;
        }
        const durationFrames = Math.min(
          DRAFT_TIMING.maxFrames,
          Math.max(DRAFT_TIMING.minFrames, DRAFT_TIMING.baseFrames + dialogue.text.length * DRAFT_TIMING.framesPerCharacter),
        );
        planned.push({
          dialogue,
          characterInstanceId,
          characterName,
          durationFrames,
          startFrame: cursor,
          resource: check.resource ?? match.resource,
        });
        cursor += durationFrames + DRAFT_TIMING.gapFrames;
        appliedCount += 1;
      }
      const clips = this.buildSceneClips(planned);
      const scene: StageScene = {
        sceneId: draftScene.id,
        name: draftScene.name,
        backgroundAssetId: existing?.backgroundAssetId ?? null,
        objects: [...(existing?.objects ?? [])],
        characters,
        clips,
        interactions: [...(existing?.interactions ?? [])],
        transition: existing?.transition ?? null,
      };
      return scene;
    });

    const sceneIds = new Set(scenes.map((scene) => scene.sceneId));
    const activeSceneId =
      existingStage.activeSceneId && sceneIds.has(existingStage.activeSceneId)
        ? existingStage.activeSceneId
        : scenes[0]?.sceneId ?? null;
    const stage: ProjectStage = parseOrThrow(
      projectStageSchema,
      { version: 1, activeSceneId, scenes },
      '应用剧本后的舞台数据不合法',
    );
    this.store.writeStage(projectId, stage);
    return { stage, appliedCount, skipped, warnings };
  }

  private buildSceneCharacters(
    draftScene: DraftScene,
    characterMatches: ScriptCharacterMatch[],
    resolved: ResolvedProject,
    existing: StageScene | undefined,
    warnings: string[],
  ): {
    characters: CharacterInstance[];
    instanceByCharacter: Map<string, string>;
    characterByDraftId: Map<string, DraftCharacter>;
  } {
    const characters: CharacterInstance[] = [];
    const instanceByCharacter = new Map<string, string>();
    const characterByDraftId = new Map<string, DraftCharacter>();
    draftScene.characters.forEach((draftChar, index) => {
      characterByDraftId.set(draftChar.id, draftChar);
      const charMatch = characterMatches.find((item) => item.name === draftChar.name);
      const asset = charMatch?.characterId ? resolved.characters[charMatch.characterId] : undefined;
      if (!charMatch?.characterId || !asset) {
        warnings.push(`场景「${draftScene.name}」的角色「${draftChar.name}」未匹配到已启用的人物素材，已跳过。`);
        return;
      }
      const instanceId = `ci-${draftChar.id}`;
      instanceByCharacter.set(draftChar.id, instanceId);
      const anchor = DRAFT_CHARACTER_ANCHORS[Math.min(index, DRAFT_CHARACTER_ANCHORS.length - 1)];
      const defaultAnimationMode: CharacterMode = asset.defaultAnimationMode ?? 'image';
      const previous = existing?.characters.find((character) => character.characterInstanceId === instanceId);
      if (previous) {
        characters.push({
          ...previous,
          characterId: asset.assetId,
          name: draftChar.name,
          defaultAnimationMode,
          x: previous.x,
          y: previous.y,
          scale: previous.scale,
          rotation: previous.rotation,
          zIndex: previous.zIndex,
          visible: previous.visible,
          ...(previous.voiceId !== undefined ? { voiceId: previous.voiceId } : {}),
          ...(previous.voiceByLanguage !== undefined ? { voiceByLanguage: previous.voiceByLanguage } : {}),
          ...(previous.speed !== undefined ? { speed: previous.speed } : {}),
        });
      } else {
        characters.push({
          characterInstanceId: instanceId,
          characterId: asset.assetId,
          name: draftChar.name,
          defaultAnimationMode,
          x: anchor.x,
          y: anchor.y,
          scale: 1,
          rotation: 0,
          depth: 0,
          flipX: false,
          zIndex: 20 + index,
          visible: true,
        });
      }
    });
    return { characters, instanceByCharacter, characterByDraftId };
  }

  private buildSceneClips(planned: PlannedDialogue[]): StageClip[] {
    const clips: StageClip[] = [];
    if (planned.length === 0) return clips;
    const sceneEndFrame = Math.max(...planned.map((item) => item.startFrame + item.durationFrames));
    planned.forEach((item, index) => {
      const { dialogue, resource } = item;
      clips.push({
        type: 'dialogue',
        clipId: dialogue.id,
        startFrame: item.startFrame,
        durationFrames: item.durationFrames,
        characterInstanceId: item.characterInstanceId,
        speakerName: item.characterName,
        text: dialogue.text,
        ...(resource.kind === 'pose' ? { poseId: resource.resourceId } : {}),
        manuallyTimed: false,
      });
      if (resource.kind === 'pose') {
        // 姿态基线持续到同一角色下一句对白（或场景末尾），保证两句之间姿态不跳回默认。
        const next = planned.slice(index + 1).find((entry) => entry.characterInstanceId === item.characterInstanceId);
        const endFrame = next ? next.startFrame : sceneEndFrame;
        clips.push({
          type: 'pose',
          clipId: `pose-${dialogue.id}`,
          startFrame: item.startFrame,
          durationFrames: Math.max(item.durationFrames, endFrame - item.startFrame),
          characterInstanceId: item.characterInstanceId,
          poseId: resource.resourceId,
          mode: resource.mode,
        });
      } else if (resource.kind === 'sequence') {
        clips.push({
          type: 'sequence',
          clipId: `seq-${dialogue.id}`,
          startFrame: item.startFrame,
          durationFrames: item.durationFrames,
          characterInstanceId: item.characterInstanceId,
          sequenceId: resource.resourceId,
          speed: 1,
        });
      } else {
        clips.push({
          type: 'rig_motion',
          clipId: `mot-${dialogue.id}`,
          startFrame: item.startFrame,
          durationFrames: item.durationFrames,
          characterInstanceId: item.characterInstanceId,
          motionId: resource.resourceId,
          speed: 1,
        });
      }
    });
    return clips;
  }

  private charactersByName(resolved: ResolvedProject): Map<string, CharacterAsset> {
    const map = new Map<string, CharacterAsset>();
    for (const asset of Object.values(resolved.characters)) {
      if (!map.has(asset.name)) map.set(asset.name, asset);
    }
    return map;
  }

  private dialogueKey(sceneName: string, characterName: string, text: string): string {
    const raw = `${sceneName}|${characterName}|${text}`;
    if (raw.length <= 600) return raw;
    return `${sceneName.slice(0, 80)}|${characterName.slice(0, 80)}|#${sha256Hex(text)}`;
  }

  private computeMatches(
    draft: ScriptDraft,
    resolved: ResolvedProject,
    charMap: Map<string, CharacterAsset>,
    previous: ScriptMatches | null,
    sourceText: string,
  ): ScriptMatches {
    const characters: ScriptCharacterMatch[] = [];
    const seenCharacterNames = new Set<string>();
    for (const scene of draft.scenes) {
      for (const character of scene.characters) {
        if (seenCharacterNames.has(character.name)) continue;
        seenCharacterNames.add(character.name);
        const asset = charMap.get(character.name);
        if (asset) {
          characters.push({ name: character.name, characterId: asset.assetId, state: 'matched', reason: '' });
        } else {
          characters.push({
            name: character.name,
            characterId: null,
            state: 'unmatched',
            reason: `未在已启用的人物素材中找到「${character.name}」。`,
          });
        }
      }
    }

    const semanticMappings: SemanticMapping[] = previous?.semanticMappings ?? [];
    const previousByDialogueId = new Map((previous?.dialogues ?? []).map((match) => [match.dialogueId, match]));
    const dialogues: DialogueMatch[] = [];
    for (const scene of draft.scenes) {
      const draftCharacterName = (characterId: string): string =>
        scene.characters.find((character) => character.id === characterId)?.name ?? characterId;
      for (const dialogue of scene.dialogues) {
        const characterName = draftCharacterName(dialogue.characterId);
        const key = this.dialogueKey(scene.name, characterName, dialogue.text);
        const prev = previousByDialogueId.get(dialogue.id) ?? null;
        if (prev && prev.key === key) {
          // 未变化节点：完整保留上次匹配结果（含手动匹配与待确认状态）。
          dialogues.push({
            ...prev,
            sceneId: scene.id,
            sceneName: scene.name,
            characterName,
            text: dialogue.text,
            sourceLine: dialogue.sourceLine,
          });
          continue;
        }
        const fresh = this.resolveFreshMatch(characterName, dialogue.poseId, resolved, charMap, semanticMappings);
        if (prev && prev.manual) {
          dialogues.push({
            key,
            dialogueId: dialogue.id,
            sceneId: scene.id,
            sceneName: scene.name,
            characterName,
            text: dialogue.text,
            sourceLine: dialogue.sourceLine,
            characterId: prev.characterId ?? fresh.characterId,
            state: 'needs_review',
            reason: '对应台词、场景或角色已变化，请确认原手动匹配是否仍然适用。',
            resource: prev.resource,
            manual: true,
          });
        } else {
          dialogues.push({
            key,
            dialogueId: dialogue.id,
            sceneId: scene.id,
            sceneName: scene.name,
            characterName,
            text: dialogue.text,
            sourceLine: dialogue.sourceLine,
            characterId: fresh.characterId,
            state: fresh.state,
            reason: fresh.reason,
            resource: fresh.resource,
            manual: false,
          });
        }
      }
    }

    return scriptMatchesSchema.parse({
      version: 1,
      updatedAt: nowIso(),
      sourceTextHash: sha256Hex(sourceText),
      characters,
      dialogues,
      semanticMappings,
    });
  }

  private resolveFreshMatch(
    characterName: string,
    poseId: string | undefined,
    resolved: ResolvedProject,
    charMap: Map<string, CharacterAsset>,
    semanticMappings: SemanticMapping[],
  ): FreshMatchResult {
    const asset = charMap.get(characterName);
    if (!asset) {
      return {
        characterId: null,
        state: 'unmatched',
        reason: `未在已启用的人物素材中找到「${characterName}」。`,
        resource: null,
      };
    }
    const mode: CharacterMode = asset.defaultAnimationMode ?? 'image';
    const files = resolved.files[asset.assetId] ?? [];
    const profileExists = mode === 'image' ? Boolean(asset.image) : Boolean(asset.rig);
    if (!profileExists) {
      return {
        characterId: asset.assetId,
        state: 'invalid',
        reason: `人物「${asset.name}」缺少${CHARACTER_MODE_LABELS[mode]}配置。`,
        resource: null,
      };
    }
    if (!poseId) {
      return {
        characterId: asset.assetId,
        state: 'invalid',
        reason: `剧本中的姿态无法映射到人物「${asset.name}」（缺少姿态标识）。`,
        resource: null,
      };
    }

    // A. 姿态 ID 直接匹配
    const directPose =
      mode === 'image'
        ? asset.image?.poses.find((pose) => pose.poseId === poseId)
        : asset.rig?.poses.find((pose) => pose.poseId === poseId);
    if (directPose) {
      const check = this.evaluateResource({ asset, mode, kind: 'pose', resourceId: poseId, semantic: '', files });
      return { characterId: asset.assetId, ...check };
    }

    const semantic = poseId.length <= 40 ? poseId : null;
    if (semantic) {
      // B. 用户显式语义映射
      const mapping = semanticMappings.find(
        (item) => item.characterId === asset.assetId && item.semantic === semantic && item.mode === mode,
      );
      if (mapping) {
        const check = this.evaluateResource({
          asset,
          mode,
          kind: mapping.kind,
          resourceId: mapping.resourceId,
          semantic,
          files,
        });
        return { characterId: asset.assetId, ...check };
      }

      // C. 资源自身的 semantics 声明
      const candidates: Array<{ kind: 'pose' | 'sequence' | 'motion'; resourceId: string; enabled: boolean }> = [];
      if (mode === 'image') {
        for (const pose of asset.image?.poses ?? []) {
          if ((pose.semantics as readonly string[]).includes(semantic)) {
            candidates.push({ kind: 'pose', resourceId: pose.poseId, enabled: pose.enabled });
          }
        }
        for (const sequence of asset.image?.sequences ?? []) {
          if ((sequence.semantics as readonly string[]).includes(semantic)) {
            candidates.push({ kind: 'sequence', resourceId: sequence.sequenceId, enabled: sequence.enabled });
          }
        }
      } else {
        for (const pose of asset.rig?.poses ?? []) {
          if ((pose.semantics as readonly string[]).includes(semantic)) {
            candidates.push({ kind: 'pose', resourceId: pose.poseId, enabled: pose.enabled });
          }
        }
        for (const motion of asset.rig?.motions ?? []) {
          if ((motion.semantics as readonly string[]).includes(semantic)) {
            candidates.push({ kind: 'motion', resourceId: motion.motionId, enabled: motion.enabled });
          }
        }
      }
      const candidate = candidates.find((item) => item.enabled) ?? candidates[0];
      if (candidate) {
        const check = this.evaluateResource({
          asset,
          mode,
          kind: candidate.kind,
          resourceId: candidate.resourceId,
          semantic,
          files,
        });
        return { characterId: asset.assetId, ...check };
      }
    }

    // D. 无任何可用匹配
    return {
      characterId: asset.assetId,
      state: 'invalid',
      reason: `人物「${asset.name}」的${CHARACTER_MODE_LABELS[mode]}中没有姿态或动作「${poseId}」。`,
      resource: null,
    };
  }

  private evaluateResource(params: {
    asset: CharacterAsset;
    mode: CharacterMode;
    kind: MatchResource['kind'];
    resourceId: string;
    semantic: string;
    files: readonly string[];
  }): ResourceCheck {
    const { asset, mode, kind, resourceId, semantic, files } = params;
    const resource: MatchResource = { mode, kind, resourceId, semantic };
    if (kind === 'pose') {
      if (mode === 'image') {
        const pose = asset.image?.poses.find((item) => item.poseId === resourceId);
        if (!pose) {
          return {
            state: 'invalid',
            reason: `人物「${asset.name}」的图片模式中不存在姿态「${resourceId}」。`,
            resource: null,
          };
        }
        if (!pose.enabled) {
          return { state: 'disabled', reason: `人物「${asset.name}」的姿态「${pose.name}」已停用。`, resource };
        }
        if (!pose.image || !files.includes(pose.image)) {
          return {
            state: 'invalid',
            reason: `人物「${asset.name}」的姿态「${pose.name}」缺少图片文件。`,
            resource: null,
          };
        }
        return { state: 'matched', reason: '', resource };
      }
      const pose = asset.rig?.poses.find((item) => item.poseId === resourceId);
      if (!pose) {
        return {
          state: 'invalid',
          reason: `人物「${asset.name}」的骨骼模式中不存在姿态「${resourceId}」。`,
          resource: null,
        };
      }
      if (!pose.enabled) {
        return { state: 'disabled', reason: `人物「${asset.name}」的骨骼姿态「${pose.name}」已停用。`, resource };
      }
      return { state: 'matched', reason: '', resource };
    }
    if (kind === 'sequence') {
      if (mode !== 'image') {
        return {
          state: 'invalid',
          reason: `人物「${asset.name}」当前为骨骼模式，不能使用图片序列「${resourceId}」。`,
          resource: null,
        };
      }
      const sequence = asset.image?.sequences.find((item) => item.sequenceId === resourceId);
      if (!sequence) {
        return {
          state: 'invalid',
          reason: `人物「${asset.name}」的图片模式中不存在图片序列「${resourceId}」。`,
          resource: null,
        };
      }
      if (!sequence.enabled) {
        return { state: 'disabled', reason: `人物「${asset.name}」的图片序列「${sequence.name}」已停用。`, resource };
      }
      if (sequence.frames.some((frame) => !files.includes(frame.image))) {
        return {
          state: 'invalid',
          reason: `人物「${asset.name}」的图片序列「${sequence.name}」缺少帧图片文件。`,
          resource: null,
        };
      }
      return { state: 'matched', reason: '', resource };
    }
    if (mode !== 'rig') {
      return {
        state: 'invalid',
        reason: `人物「${asset.name}」当前为图片模式，不能使用骨骼动作「${resourceId}」。`,
        resource: null,
      };
    }
    const motion = asset.rig?.motions.find((item) => item.motionId === resourceId);
    if (!motion) {
      return {
        state: 'invalid',
        reason: `人物「${asset.name}」的骨骼模式中不存在骨骼动作「${resourceId}」。`,
        resource: null,
      };
    }
    if (!motion.enabled) {
      return { state: 'disabled', reason: `人物「${asset.name}」的骨骼动作「${motion.name}」已停用。`, resource };
    }
    return { state: 'matched', reason: '', resource };
  }
}
