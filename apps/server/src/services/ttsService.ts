import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { sceneDurationFrames } from '@animation/animation-core';
import {
  DRAFT_TIMING,
  PROJECT_DEFAULTS,
  PROJECT_LANGUAGE_LABELS,
  TTS_AUDIO,
  resolveDialogueLanguage,
  ttsGenerateResponseSchema,
  ttsPlanSchema,
  type AudioAsset,
  type AudioAssetFile,
  type DialogueClip,
  type ProjectLanguage,
  type ProjectStage,
  type StageClip,
  type StageScene,
  type TtsGenerateRequest,
  type TtsGenerateResult,
  type TtsPlan,
  type TtsPlanRequest,
  type TtsRoutingEntry,
} from '@animation/shared';
import { errors } from '../errors';
import { atomicWriteBuffer, atomicWriteJson } from '../utils/atomicWrite';
import type { ProjectStore } from './projectStore';
import type { TtsProviderRegistry, TtsSynthesisProvider, TtsSynthesisResult } from './tts/provider';

/** 场景内的一条对白 Clip；带上所属场景，便于按场景独立串排与定位角色。 */
interface DialogueTarget {
  scene: StageScene;
  dialogue: DialogueClip;
}

interface RoutedParams {
  provider: TtsSynthesisProvider;
  voiceId: string;
  speed: number;
  language: ProjectLanguage;
}

interface DialogueUpdate {
  assetId: string;
  durationFrames: number;
  language?: ProjectLanguage;
  /** null 表示清除对白上已保存的逐句手动覆盖，恢复自动路由。 */
  providerId?: string | null;
  voiceId?: string | null;
}

function flattenDialogues(stage: ProjectStage): DialogueTarget[] {
  return stage.scenes.flatMap((scene) => {
    const dialogues: DialogueTarget[] = [];
    for (const clip of scene.clips) {
      if (clip.type === 'dialogue') dialogues.push({ scene, dialogue: clip });
    }
    return dialogues;
  });
}

/**
 * TTS 编排服务（PRD 12.3 / 13）：对白位于时间轴 Clip（type = dialogue）内，
 * 以 clipId 作为 dialogueId；音频文件与元数据放项目文件系统，不进 SQLite。
 * plan 只读预览影响，generate 仅在 confirmed=true 时写入新音频资产并回写真实时长。
 */
export class TtsService {
  constructor(
    private readonly providers: TtsProviderRegistry,
    private readonly store: ProjectStore,
  ) {}

  async listProviders() {
    return this.providers.listWithAvailability();
  }

  /** 供前端构建音频包络索引与音频轨道；文件缺失不影响读取元数据。 */
  listAudio(projectId: string): AudioAssetFile {
    this.store.requireDir(projectId);
    return this.store.readAudio(projectId);
  }

  /** 试听：只暴露 assets.json 中已登记且真实存在的 wav，避免路径穿越。 */
  readAudio(projectId: string, assetId: string): { buffer: Buffer; asset: AudioAsset } {
    const dir = this.store.requireDir(projectId);
    const asset = this.store.readAudio(projectId).assets.find((item) => item.id === assetId);
    if (!asset) throw errors.assetNotFound('音频资产不存在或已被移除。');
    const filePath = path.resolve(dir, asset.filePath);
    if (!filePath.startsWith(path.resolve(dir, 'audio') + path.sep)) {
      throw errors.validation('非法的音频文件路径。');
    }
    try {
      return { buffer: readFileSync(filePath), asset };
    } catch (cause) {
      throw errors.io('音频文件缺失或无法读取。', cause);
    }
  }

  /** 只读影响预览：不生成音频、不写盘、不改动舞台数据。 */
  async plan(projectId: string, request: TtsPlanRequest): Promise<TtsPlan> {
    await this.providers.refreshAvailability();
    const project = this.store.readProject(projectId);
    const stage = this.store.readStage(projectId);
    if (stage.scenes.length === 0) {
      throw errors.validation('项目还没有舞台场景，请先创建场景或应用剧本。');
    }
    const targets = this.selectTargets(stage, project.language, request);
    const assets = this.store.readAudio(projectId);
    const readyIds = new Set(assets.assets.filter((item) => item.status === 'ready').map((item) => item.id));

    const dialogues = targets.map(({ scene, dialogue }) => {
      const routed = this.resolveForDialogue(scene, dialogue, project.language, request);
      return {
        dialogueId: dialogue.clipId,
        sceneId: scene.sceneId,
        sceneName: scene.name,
        characterName:
          scene.characters.find((item) => item.characterInstanceId === dialogue.characterInstanceId)?.name ??
          (dialogue.speakerName || '未绑定角色'),
        text: dialogue.text,
        language: routed.language,
        providerId: routed.provider.descriptor.id,
        providerName: routed.provider.descriptor.name,
        voiceId: routed.voiceId,
        voiceName:
          routed.provider.descriptor.voices.find((voice) => voice.id === routed.voiceId)?.name ?? routed.voiceId,
        ...(dialogue.providerId ? { savedProviderId: dialogue.providerId } : {}),
        ...(dialogue.voiceId ? { savedVoiceId: dialogue.voiceId } : {}),
        currentStartFrame: dialogue.startFrame,
        currentDurationFrames: dialogue.durationFrames,
        manuallyTimed: Boolean(dialogue.manuallyTimed),
        hasAudio: Boolean(dialogue.audioAssetId && readyIds.has(dialogue.audioAssetId)),
      };
    });
    const routing = this.buildRouting(dialogues);
    const protectedCount = dialogues.filter((item) => item.manuallyTimed).length;

    return ttsPlanSchema.parse({
      projectId,
      projectDurationFrames: stage.scenes.reduce((total, scene) => total + sceneDurationFrames(scene), 0),
      sceneCount: new Set(targets.map((item) => item.scene.sceneId)).size,
      dialogues,
      routing,
      protectedCount,
      replacingCount: dialogues.filter((item) => item.hasAudio).length,
      warning: this.warningText(protectedCount, stage.scenes.length, routing),
    });
  }

  /**
   * 生成配音并回写真实时长。单句失败只跳过该句，不阻断其他对白（PRD 13「每句独立生成」）。
   * 未手动调整的对白按真实时长重设并重新串排；手动调整过的只延长不缩短且起始帧不动。
   */
  async generate(projectId: string, request: TtsGenerateRequest): Promise<TtsGenerateResult> {
    await this.providers.refreshAvailability();
    const dir = this.store.requireDir(projectId);
    const project = this.store.readProject(projectId);
    const stage = this.store.readStage(projectId);
    if (stage.scenes.length === 0) {
      throw errors.validation('项目还没有舞台场景，请先创建场景或应用剧本。');
    }
    const targets = this.selectTargets(stage, project.language, request);
    if (targets.length === 0) {
      const result = {
        stage,
        audio: this.store.readAudio(projectId),
        generated: [],
        skipped: [{ dialogueId: '-', reason: '项目中没有符合当前语言筛选的可生成对白。' }],
        sceneDurations: stage.scenes.map((scene) => ({
          sceneId: scene.sceneId,
          durationFrames: sceneDurationFrames(scene),
        })),
        projectDurationFrames: stage.scenes.reduce((total, scene) => total + sceneDurationFrames(scene), 0),
      };
      return ttsGenerateResponseSchema.parse({ data: result }).data;
    }

    const audioDir = path.join(dir, 'audio');
    mkdirSync(audioDir, { recursive: true });
    const assetsPath = path.join(audioDir, 'assets.json');
    const hadIndex = existsSync(assetsPath);
    const previousFile = this.store.readAudio(projectId);
    const nextAssets = previousFile.assets.map((asset) => ({ ...asset }));
    const generated: TtsGenerateResult['generated'] = [];
    const skipped: TtsGenerateResult['skipped'] = [];
    const createdFiles: string[] = [];
    const updatesByScene = new Map<string, Map<string, DialogueUpdate>>(
      stage.scenes.map((scene) => [scene.sceneId, new Map()]),
    );

    for (const [index, { scene, dialogue }] of targets.entries()) {
      let synthesis: TtsSynthesisResult | undefined;
      let routed: RoutedParams | undefined;
      try {
        routed = this.resolveForDialogue(scene, dialogue, project.language, request);
        synthesis = await routed.provider.synthesize({
          text: dialogue.text,
          voiceId: routed.voiceId,
          speed: routed.speed,
          fps: PROJECT_DEFAULTS.fps,
          language: routed.language,
        });
      } catch (cause) {
        skipped.push({
          dialogueId: dialogue.clipId,
          reason: cause instanceof Error ? cause.message : '该句配音生成失败，已跳过。',
        });
        continue;
      }

      const audioFrames = Math.ceil((synthesis.durationMs / 1000) * PROJECT_DEFAULTS.fps);
      const floorFrames = Math.max(audioFrames + TTS_AUDIO.tailFrames, TTS_AUDIO.minDialogueFrames);
      const durationFrames = dialogue.manuallyTimed
        ? Math.max(floorFrames, dialogue.durationFrames)
        : floorFrames;
      const assetId = `audio-${synthesis.textHash}-${String(previousFile.assets.length + index + 1).padStart(3, '0')}`;
      const filePath = `audio/${assetId}.wav`;
      const absolute = path.join(audioDir, `${assetId}.wav`);

      const asset: AudioAsset = {
        id: assetId,
        filePath,
        durationMs: synthesis.durationMs,
        sampleRate: synthesis.sampleRate,
        channels: synthesis.channels,
        format: synthesis.format,
        providerId: routed.provider.descriptor.id,
        voiceId: routed.voiceId,
        speed: routed.speed,
        language: routed.language,
        sourceDialogueId: dialogue.clipId,
        textHash: synthesis.textHash,
        createdAt: new Date().toISOString(),
        status: 'ready',
        envelope: synthesis.envelope,
        envelopeFps: synthesis.envelopeFps,
      };

      try {
        atomicWriteBuffer(absolute, synthesis.audio);
      } catch (cause) {
        throw errors.tts(`写入配音文件失败：${cause instanceof Error ? cause.message : '未知错误'}`);
      }
      createdFiles.push(absolute);

      // 同一对白的旧资产标记替换，不删除文件；新资产立即登记，不留悬空引用。
      for (const existing of nextAssets) {
        if (existing.sourceDialogueId === dialogue.clipId && existing.status === 'ready') {
          existing.status = 'superseded';
        }
      }
      nextAssets.push(asset);
      // 逐句设置：显式改过的语言 / 引擎 / 音色写回该句；条目存在但字段为空表示恢复自动并清除旧的逐句覆盖。
      const explicit = this.settingFor(dialogue.clipId, request);
      const update: DialogueUpdate = { assetId, durationFrames };
      if (explicit?.language) update.language = explicit.language;
      if (explicit) {
        update.providerId = explicit.providerId ?? null;
        update.voiceId = explicit.voiceId ?? null;
      }
      updatesByScene.get(scene.sceneId)?.set(dialogue.clipId, update);
      generated.push({
        dialogueId: dialogue.clipId,
        audioAssetId: assetId,
        startFrame: dialogue.startFrame,
        durationFrames,
        durationMs: synthesis.durationMs,
        providerId: routed.provider.descriptor.id,
        voiceId: routed.voiceId,
        language: routed.language,
      });
    }

    if (generated.length === 0) {
      this.rollback(createdFiles, assetsPath, previousFile, hadIndex);
      throw errors.tts(`所有对白配音生成失败：${skipped[0]?.reason ?? '未知原因'}`);
    }

    const nextScenes = stage.scenes.map((scene) => {
      const updates = updatesByScene.get(scene.sceneId);
      if (!updates || updates.size === 0) return scene;
      return { ...scene, clips: this.reflowClips(scene.clips, updates) };
    });
    const nextStage: ProjectStage = { ...stage, scenes: nextScenes };
    const nextFile: AudioAssetFile = {
      version: previousFile.version + 1,
      assets: nextAssets,
    };

    let savedStage: ProjectStage;
    try {
      atomicWriteJson(assetsPath, nextFile);
      savedStage = this.store.writeStage(projectId, nextStage);
    } catch (cause) {
      // 舞台保存失败：回滚元数据与新建音频文件，绝不留下「引用了写坏的数据」。
      this.rollback(createdFiles, assetsPath, previousFile, hadIndex);
      throw errors.io('配音已生成但舞台数据保存失败，原有舞台数据未被修改，请重试。', cause);
    }

    const startById = new Map<string, number>();
    for (const scene of savedStage.scenes) {
      for (const clip of scene.clips) {
        if (clip.type === 'dialogue') startById.set(clip.clipId, clip.startFrame);
      }
    }
    const result = {
      stage: savedStage,
      audio: nextFile,
      generated: generated.map((item) => ({
        ...item,
        startFrame: startById.get(item.dialogueId) ?? item.startFrame,
      })),
      skipped,
      sceneDurations: savedStage.scenes.map((scene) => ({
        sceneId: scene.sceneId,
        durationFrames: sceneDurationFrames(scene),
      })),
      projectDurationFrames: savedStage.scenes.reduce((total, scene) => total + sceneDurationFrames(scene), 0),
    };
    return ttsGenerateResponseSchema.parse({ data: result }).data;
  }

  /** 仅对白 Clip 按既定间隔串排；手动调整过的对白不移动起始帧（PRD 12.3 保护策略）。 */
  private reflowClips(clips: readonly StageClip[], updates: ReadonlyMap<string, DialogueUpdate>): StageClip[] {
    const withUpdates: StageClip[] = clips.map((clip) => {
      if (clip.type !== 'dialogue') return clip;
      const update = updates.get(clip.clipId);
      if (!update) return { ...clip };
      const merged: DialogueClip = {
        ...clip,
        audioAssetId: update.assetId,
        durationFrames: update.durationFrames,
        ...(update.language ? { language: update.language } : {}),
      };
      if (update.providerId !== undefined) {
        if (update.providerId === null) delete merged.providerId;
        else merged.providerId = update.providerId;
      }
      if (update.voiceId !== undefined) {
        if (update.voiceId === null) delete merged.voiceId;
        else merged.voiceId = update.voiceId;
      }
      return merged;
    });
    const ordered = withUpdates
      .filter((clip): clip is DialogueClip => clip.type === 'dialogue')
      .sort((a, b) => a.startFrame - b.startFrame || a.clipId.localeCompare(b.clipId));
    let cursor = 0;
    const reflowed = new Map<string, DialogueClip>();
    for (const clip of ordered) {
      const gap = DRAFT_TIMING.gapFrames;
      if (clip.manuallyTimed) {
        cursor = Math.max(cursor, clip.startFrame + clip.durationFrames + gap);
        reflowed.set(clip.clipId, clip);
        continue;
      }
      const startFrame = cursor;
      cursor = startFrame + clip.durationFrames + gap;
      reflowed.set(clip.clipId, { ...clip, startFrame });
    }
    return withUpdates.map((clip) => (clip.type === 'dialogue' ? reflowed.get(clip.clipId) ?? clip : clip));
  }

  /**
   * 单句路由：语言 → 支持该语言的引擎 → 该语言的音色 → 语速夹取。
   * 优先级：本次请求的逐句设置 > 本次显式请求（含音色所属引擎） > 对白已保存的语言 / 引擎 > 角色默认引擎 > 自动路由。
   * 音色优先级：逐句音色 > 本次显式请求 > 角色按语言覆盖 > 角色默认音色 > 对白音色 > 引擎语言默认。
   * 语速优先级：本次显式请求 > 角色语速 > 引擎默认语速。
   * 逐句设置条目存在但未填引擎 / 音色时表示该句恢复自动，不再沿用对白上旧的逐句覆盖。
   */
  private resolveForDialogue(
    scene: StageScene,
    dialogue: DialogueClip,
    projectLanguage: ProjectLanguage,
    request: TtsPlanRequest,
  ): RoutedParams {
    const setting = this.settingFor(dialogue.clipId, request);
    const language = resolveDialogueLanguage(setting?.language ?? dialogue.language, projectLanguage);
    const findVoice = (voiceId?: string) => {
      if (!voiceId) return undefined;
      for (const descriptor of this.providers.list()) {
        const voice = descriptor.voices.find((item) => item.id === voiceId);
        if (voice) return { providerId: descriptor.id, voice };
      }
      return undefined;
    };
    const settingVoice = findVoice(setting?.voiceId);
    if (setting?.voiceId && !settingVoice) {
      throw errors.tts(`声音「${setting.voiceId}」不属于当前 TTS 引擎。`);
    }
    const requestedVoice = findVoice(request.voiceId);
    if (request.voiceId && !requestedVoice) {
      throw errors.tts(`声音「${request.voiceId}」不属于当前 TTS 引擎。`);
    }
    const character = scene.characters.find((item) => item.characterInstanceId === dialogue.characterInstanceId);
    const preferredProviderId =
      setting?.providerId ??
      settingVoice?.providerId ??
      request.providerId ??
      requestedVoice?.providerId ??
      (setting ? undefined : dialogue.providerId) ??
      character?.providerId;
    const provider = this.providers.resolveFor(language, preferredProviderId);
    const voices = provider.descriptor.voices;
    if (settingVoice && settingVoice.providerId !== provider.descriptor.id) {
      throw errors.tts(`声音「${settingVoice.voice.id}」不属于 TTS 引擎「${provider.descriptor.name}」。`);
    }
    const rowOverridesRequest = Boolean(setting?.providerId || settingVoice);
    if (
      requestedVoice &&
      request.providerId &&
      !rowOverridesRequest &&
      requestedVoice.providerId !== provider.descriptor.id
    ) {
      throw errors.tts(`声音「${request.voiceId}」不属于 TTS 引擎「${provider.descriptor.name}」。`);
    }
    const usable = (voiceId?: string): string | undefined =>
      voiceId && voices.some((voice) => voice.id === voiceId && voice.language === language) ? voiceId : undefined;

    const voiceId =
      (settingVoice ? setting?.voiceId : undefined) ??
      usable(request.voiceId) ??
      usable(character?.voiceByLanguage?.[language]) ??
      usable(character?.voiceId) ??
      (setting ? undefined : usable(dialogue.voiceId)) ??
      this.providers.defaultVoiceFor(provider, language);
    const speed = request.speed ?? character?.speed ?? provider.descriptor.defaultSpeed;
    const normalized = this.providers.normalize(provider, voiceId, speed, language);
    return {
      provider,
      voiceId: normalized.voiceId,
      speed: normalized.speed,
      language,
    };
  }

  /** 按「语言 + 引擎 + 音色」汇总路由明细，供前端展示双语配音方案。 */
  private buildRouting(
    dialogues: ReadonlyArray<{ language: ProjectLanguage; providerId: string; providerName: string; voiceId: string; voiceName: string }>,
  ): TtsRoutingEntry[] {
    const groups = new Map<string, TtsRoutingEntry>();
    for (const item of dialogues) {
      const key = `${item.language}|${item.providerId}|${item.voiceId}`;
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        continue;
      }
      groups.set(key, {
        language: item.language,
        providerId: item.providerId,
        providerName: item.providerName,
        voiceId: item.voiceId,
        voiceName: item.voiceName,
        count: 1,
      });
    }
    return [...groups.values()];
  }

  private settingFor(dialogueId: string, request: TtsPlanRequest) {
    return request.dialogueSettings?.find((item) => item.dialogueId === dialogueId);
  }

  private selectTargets(stage: ProjectStage, projectLanguage: ProjectLanguage, request: TtsPlanRequest): DialogueTarget[] {
    const all = flattenDialogues(stage);
    const selected = this.selectDialogues(all, request.dialogueIds);
    if (!request.language) return selected;
    return selected.filter(({ dialogue }) => {
      const setting = this.settingFor(dialogue.clipId, request);
      return (
        resolveDialogueLanguage(setting?.language ?? dialogue.language, projectLanguage) === request.language
      );
    });
  }

  private selectDialogues(all: readonly DialogueTarget[], ids?: readonly string[]): DialogueTarget[] {
    if (!ids) return [...all];
    const known = new Set(all.map((item) => item.dialogue.clipId));
    for (const id of ids) {
      if (!known.has(id)) {
        throw errors.validation(`对白「${id}」不存在，无法生成配音。`);
      }
    }
    const wanted = new Set(ids);
    return all.filter((item) => wanted.has(item.dialogue.clipId));
  }

  private rollback(
    createdFiles: readonly string[],
    assetsPath: string,
    previous: AudioAssetFile,
    hadIndex: boolean,
  ): void {
    for (const file of createdFiles) {
      try {
        rmSync(file, { force: true });
      } catch {
        // 回滚清理失败不覆盖主错误，后续由人工检查
      }
    }
    try {
      if (hadIndex) {
        atomicWriteJson(assetsPath, previous);
      } else {
        rmSync(assetsPath, { force: true });
      }
    } catch {
      // 同上
    }
  }

  private warningText(
    protectedCount: number,
    sceneCount: number,
    routing: readonly TtsRoutingEntry[],
  ): string {
    const routingText = routing.length
      ? `本次按语言路由：${routing
          .map(
            (item) =>
              `${PROJECT_LANGUAGE_LABELS[item.language]} ${item.count} 句 → ${item.providerName} / ${item.voiceName}`,
          )
          .join('；')}。`
      : '本次没有可生成配音的对白。';
    return [
      routingText,
      `生成后按音频真实时长重设对白时长：向上取整并追加 ${TTS_AUDIO.tailFrames} 帧余量，保证配音不会被提前截断。`,
      `未手动调整的对白会按新时长重新串排；${protectedCount > 0 ? `其中 ${protectedCount} 句已手动调整时间，起始位置不会被自动移动，时长只延长不缩短。` : '当前没有手动调整过的对白。'}`,
      `重新生成会创建新音频资产并更新引用，旧文件保留但标记为已替换，不会留下悬空引用。本次按场景顺序处理全部 ${sceneCount} 个场景，各场景分别串排时间轴，多场景导出时配音不会跨场景错位。`,
    ].join(' ');
  }
}
