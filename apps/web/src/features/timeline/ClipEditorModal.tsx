import { useEffect, useMemo, useState } from 'react';
import {
  CHARACTER_MODE_LABELS,
  CLIP_TYPE_LABELS,
  PROJECT_LANGUAGE_LABELS,
  PROJECT_LANGUAGES,
  TIMELINE_VIEW,
  TRANSFORM_TARGET_KINDS,
  TRANSFORM_TARGET_KIND_LABELS,
  type AudioAsset,
  type CharacterAsset,
  type CharacterMode,
  type ClipType,
  type ProjectLanguage,
  type StageClip,
  type StageScene,
  type TransformKeyframe,
  type TransformTargetKind,
} from '@animation/shared';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { CheckboxField, ErrorBanner, NumberField, SelectField } from '../../components/fields';
import TransformKeyframeEditor from './TransformKeyframeEditor';
import { starterDepthKeyframes, transformDefaultsFor, type TransformTargetRef } from './transformPresets';

const CLIP_TYPES: ClipType[] = ['dialogue', 'pose', 'sequence', 'rig_motion', 'transform', 'interaction', 'subtitle', 'audio'];
const CHARACTER_BOUND_TYPES: ReadonlySet<ClipType> = new Set(['pose', 'sequence', 'rig_motion', 'interaction', 'dialogue']);

const TYPE_OPTIONS = CLIP_TYPES.map((value) => ({ value, label: CLIP_TYPE_LABELS[value] }));
const LANGUAGE_OPTIONS = [
  { value: '', label: '自动（按文字检测）' },
  ...PROJECT_LANGUAGES.map((value) => ({ value, label: PROJECT_LANGUAGE_LABELS[value] })),
];

function nextClipId(clips: readonly StageClip[]): string {
  const used = new Set(clips.map((clip) => clip.clipId));
  for (let index = 1; index < 100000; index += 1) {
    const id = `clip-${index}`;
    if (!used.has(id)) return id;
  }
  return `clip-${Date.now()}`;
}

function pickValue(value: string, entries: ReadonlyArray<{ id: string }>): string {
  if (value && entries.some((item) => item.id === value)) return value;
  return entries[0]?.id ?? '';
}

export interface ClipEditorModalProps {
  open: boolean;
  scene: StageScene;
  presetType: ClipType;
  /** 人物轨道打开时传该人物实例 ID；旁白/字幕/音频轨道传 ''。 */
  presetCharacterInstanceId: string;
  presetStartFrame: number;
  /** 道具轨道打开时预设变换目标。 */
  presetTransformTarget?: TransformTargetRef | null;
  characters: Readonly<Record<string, CharacterAsset>>;
  audioAssets: readonly AudioAsset[];
  onClose: () => void;
  onSubmit: (clip: StageClip) => void;
}

/** 新增时间轴 Clip 的弹窗表单：按类型切换字段，提交时生成唯一 clipId 交给工作台写入场景。 */
export default function ClipEditorModal({
  open,
  scene,
  presetType,
  presetCharacterInstanceId,
  presetStartFrame,
  presetTransformTarget = null,
  characters,
  audioAssets,
  onClose,
  onSubmit,
}: ClipEditorModalProps) {
  const presetTargetKind = presetTransformTarget?.kind ?? null;
  const presetTargetId = presetTransformTarget?.id ?? null;
  const [type, setType] = useState<ClipType>(presetType);
  const [characterInstanceId, setCharacterInstanceId] = useState(presetCharacterInstanceId);
  const [startFrame, setStartFrame] = useState(presetStartFrame);
  const [durationFrames, setDurationFrames] = useState(45);
  const [poseId, setPoseId] = useState('');
  const [poseMode, setPoseMode] = useState<'' | CharacterMode>('');
  const [sequenceId, setSequenceId] = useState('');
  const [motionId, setMotionId] = useState('');
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [interactionId, setInteractionId] = useState('');
  const [speakerName, setSpeakerName] = useState('');
  const [text, setText] = useState('');
  const [language, setLanguage] = useState<'' | ProjectLanguage>('');
  const [dialoguePoseId, setDialoguePoseId] = useState('');
  const [audioAssetId, setAudioAssetId] = useState('');
  const [manuallyTimed, setManuallyTimed] = useState(false);
  const [audioName, setAudioName] = useState('');
  const [volume, setVolume] = useState(1);
  const [transformKind, setTransformKind] = useState<TransformTargetKind>('character');
  const [transformTargetId, setTransformTargetId] = useState('');
  const [transformKeyframes, setTransformKeyframes] = useState<TransformKeyframe[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setType(presetType);
    setCharacterInstanceId(presetCharacterInstanceId);
    setStartFrame(Math.max(0, Math.round(presetStartFrame)));
    setDurationFrames(presetType === 'dialogue' ? 45 : 30);
    setPoseId('');
    setPoseMode('');
    setSequenceId('');
    setMotionId('');
    setSpeed(1);
    setLoop(false);
    setInteractionId('');
    setSpeakerName('');
    setText(presetType === 'dialogue' ? '新对白' : presetType === 'subtitle' ? '新字幕' : '');
    setLanguage('');
    setDialoguePoseId('');
    setAudioAssetId('');
    setManuallyTimed(false);
    setAudioName('');
    setVolume(1);
    const defaultKind: TransformTargetKind =
      presetTargetKind ?? (scene.characters.length === 0 && scene.objects.length > 0 ? 'object' : 'character');
    const defaultTargetId =
      presetTargetId ??
      (defaultKind === 'character'
        ? presetCharacterInstanceId || scene.characters[0]?.characterInstanceId || ''
        : scene.objects[0]?.objectInstanceId || '');
    setTransformKind(defaultKind);
    setTransformTargetId(defaultTargetId);
    setTransformKeyframes(null);
    setError(null);
    // 仅在弹窗打开或预设变化时重置表单，避免场景快照变化覆盖用户输入
  }, [open, presetType, presetCharacterInstanceId, presetStartFrame, presetTargetKind, presetTargetId]);

  const readyAudio = useMemo(() => audioAssets.filter((asset) => asset.status === 'ready'), [audioAssets]);
  const firstCharacterId = scene.characters[0]?.characterInstanceId ?? '';
  const effectiveCharacterId = CHARACTER_BOUND_TYPES.has(type)
    ? type === 'dialogue'
      ? characterInstanceId
      : characterInstanceId || firstCharacterId
    : '';
  const instance = scene.characters.find((item) => item.characterInstanceId === effectiveCharacterId) ?? null;
  const asset = instance ? characters[instance.characterId] : undefined;

  const poseModeEffective: CharacterMode = poseMode || instance?.defaultAnimationMode || 'image';
  const poseOptions = useMemo(() => {
    if (!asset) return [];
    if (poseModeEffective === 'image') {
      return (asset.image?.poses ?? []).map((pose) => ({ id: pose.poseId, label: `${pose.name}（${pose.poseId}）${pose.enabled ? '' : ' · 已停用'}` }));
    }
    return (asset.rig?.poses ?? []).map((pose) => ({ id: pose.poseId, label: `${pose.name}（${pose.poseId}）${pose.enabled ? '' : ' · 已停用'}` }));
  }, [asset, poseModeEffective]);

  const dialoguePoseOptions = useMemo(() => {
    if (!asset) return [];
    const mode = instance?.defaultAnimationMode ?? asset.defaultAnimationMode ?? 'image';
    const poses = mode === 'image' ? (asset.image?.poses ?? []) : (asset.rig?.poses ?? []);
    return poses.map((pose) => ({ id: pose.poseId, label: `${pose.name}（${pose.poseId}）` }));
  }, [asset, instance]);

  const sequenceOptions = useMemo(
    () => (asset?.image?.sequences ?? []).map((item) => ({ id: item.sequenceId, label: `${item.name}（${item.sequenceId}）` })),
    [asset],
  );
  const motionOptions = useMemo(
    () => (asset?.rig?.motions ?? []).map((item) => ({ id: item.motionId, label: `${item.name}（${item.motionId}）` })),
    [asset],
  );
  const interactionOptions = useMemo(
    () =>
      scene.interactions
        .filter((item) => item.characterInstanceId === effectiveCharacterId)
        .map((item) => ({ id: item.interactionId, label: item.interactionId })),
    [scene.interactions, effectiveCharacterId],
  );

  const characterOptions = scene.characters.map((item) => ({
    value: item.characterInstanceId,
    label: `${item.name}（${item.characterInstanceId}）`,
  }));

  const transformTargetOptions =
    transformKind === 'character'
      ? scene.characters.map((item) => ({
          value: item.characterInstanceId,
          label: `${item.name}（${item.characterInstanceId}）`,
        }))
      : scene.objects.map((item) => ({
          value: item.objectInstanceId,
          label: `${item.name}（${item.objectInstanceId}）`,
        }));
  const effectiveTransformTargetId = transformTargetOptions.some((option) => option.value === transformTargetId)
    ? transformTargetId
    : transformTargetOptions[0]?.value ?? '';
  const transformTargetInstance =
    transformKind === 'character'
      ? scene.characters.find((item) => item.characterInstanceId === effectiveTransformTargetId) ?? null
      : scene.objects.find((item) => item.objectInstanceId === effectiveTransformTargetId) ?? null;
  const transformDefaults = transformDefaultsFor(transformTargetInstance);
  const baseDurationFrames = Math.max(1, Math.round(durationFrames));
  const shownTransformKeyframes = transformKeyframes ?? starterDepthKeyframes(baseDurationFrames, transformDefaults.depth);

  if (!open) return null;

  const pickDefaultTransformTarget = (kind: TransformTargetKind): string =>
    kind === 'character'
      ? scene.characters[0]?.characterInstanceId ?? ''
      : scene.objects[0]?.objectInstanceId ?? '';

  const handleTypeChange = (next: ClipType) => {
    setType(next);
    setError(null);
    if (CHARACTER_BOUND_TYPES.has(next) && !characterInstanceId && firstCharacterId) {
      setCharacterInstanceId(firstCharacterId);
    }
    if (next === 'transform' && !transformTargetId && !presetTargetId) {
      const nextKind: TransformTargetKind =
        presetTargetKind ?? (scene.characters.length === 0 && scene.objects.length > 0 ? 'object' : 'character');
      setTransformKind(nextKind);
      setTransformTargetId(
        nextKind === 'character' ? characterInstanceId || pickDefaultTransformTarget('character') : pickDefaultTransformTarget('object'),
      );
      setTransformKeyframes(null);
    }
  };

  const handleSubmit = () => {
    const base = {
      clipId: nextClipId(scene.clips),
      startFrame: Math.max(0, Math.round(startFrame)),
      durationFrames: Math.max(1, Math.round(durationFrames)),
    };
    let clip: StageClip;
    if (type === 'pose') {
      if (!effectiveCharacterId) return setError('请先在工作台添加人物实例。');
      const id = pickValue(poseId, poseOptions);
      if (!id) return setError('该人物在所选模式下没有可用姿态。');
      clip = {
        ...base,
        type: 'pose',
        characterInstanceId: effectiveCharacterId,
        poseId: id,
        ...(poseMode ? { mode: poseMode } : {}),
      };
    } else if (type === 'sequence') {
      if (!effectiveCharacterId) return setError('请先在工作台添加人物实例。');
      const id = pickValue(sequenceId, sequenceOptions);
      if (!id) return setError('该人物的图片模式中没有图片序列。');
      clip = { ...base, type: 'sequence', characterInstanceId: effectiveCharacterId, sequenceId: id, speed };
    } else if (type === 'rig_motion') {
      if (!effectiveCharacterId) return setError('请先在工作台添加人物实例。');
      const id = pickValue(motionId, motionOptions);
      if (!id) return setError('该人物的骨骼模式中没有骨骼动作。');
      clip = {
        ...base,
        type: 'rig_motion',
        characterInstanceId: effectiveCharacterId,
        motionId: id,
        speed,
        ...(loop ? { loop: true } : {}),
      };
    } else if (type === 'transform') {
      if (!effectiveTransformTargetId) {
        return setError(transformKind === 'character' ? '请先在工作台添加人物实例。' : '请先在工作台添加对象实例。');
      }
      if (shownTransformKeyframes.some((item) => item.property === 'scale' && !(item.value > 0))) {
        return setError('缩放关键帧的值必须大于 0。');
      }
      clip = {
        ...base,
        type: 'transform',
        targetKind: transformKind,
        targetId: effectiveTransformTargetId,
        keyframes: shownTransformKeyframes,
      };
    } else if (type === 'interaction') {
      if (!effectiveCharacterId) return setError('请先在工作台添加人物实例。');
      const id = pickValue(interactionId, interactionOptions);
      if (!id) return setError('该人物在当前场景还没有交互实例，请先在右侧「交互」中创建。');
      clip = { ...base, type: 'interaction', characterInstanceId: effectiveCharacterId, interactionId: id };
    } else if (type === 'dialogue') {
      const trimmed = text.trim();
      if (!trimmed) return setError('请填写对白文本。');
      const target = scene.characters.find((item) => item.characterInstanceId === effectiveCharacterId) ?? null;
      const speaker = speakerName.trim() || target?.name || '旁白';
      clip = {
        ...base,
        type: 'dialogue',
        characterInstanceId: effectiveCharacterId || null,
        speakerName: speaker,
        text: trimmed,
        ...(language ? { language } : {}),
        ...(dialoguePoseId ? { poseId: dialoguePoseId } : {}),
        ...(audioAssetId ? { audioAssetId } : {}),
        manuallyTimed,
      };
    } else if (type === 'subtitle') {
      const trimmed = text.trim();
      if (!trimmed) return setError('请填写字幕文本。');
      clip = { ...base, type: 'subtitle', text: trimmed };
    } else {
      const id = pickValue(audioAssetId, readyAudio);
      if (!id) return setError('还没有可用的配音音频，请先点击顶部「配音」生成。');
      const found = readyAudio.find((item) => item.id === id);
      clip = { ...base, type: 'audio', audioAssetId: id, name: audioName.trim() || found?.textHash.slice(0, 8) || '', volume };
    }
    onSubmit(clip);
  };

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose}>
        取消
      </Button>
      <Button variant="primary" onClick={handleSubmit}>
        添加 Clip
      </Button>
    </>
  );

  const noCharacters = scene.characters.length === 0;

  return (
    <Modal open={open} title="添加 Clip" onClose={onClose} widthClass="w-[560px]" footer={footer}>
      <div className="space-y-3">
        {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
        <div className="grid grid-cols-3 gap-3">
          <SelectField label="Clip 类型" value={type} onChange={(value) => handleTypeChange(value as ClipType)} options={TYPE_OPTIONS} />
          <NumberField label="起始帧" value={startFrame} min={0} step={1} onChange={(value) => setStartFrame(Math.round(value))} />
          <NumberField
            label="时长（帧）"
            value={durationFrames}
            min={1}
            step={1}
            hint={type === 'dialogue' ? `配音对白建议 ≥ ${TIMELINE_VIEW.minDialogueFrames} 帧` : undefined}
            onChange={(value) => setDurationFrames(Math.round(value))}
          />
        </div>

        {CHARACTER_BOUND_TYPES.has(type) && (
          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label={type === 'dialogue' ? '人物实例（可选旁白）' : '人物实例'}
              value={effectiveCharacterId}
              disabled={noCharacters && type !== 'dialogue'}
              onChange={(value) => {
                setCharacterInstanceId(value);
                setPoseId('');
                setSequenceId('');
                setMotionId('');
                setInteractionId('');
                setDialoguePoseId('');
              }}
              options={
                type === 'dialogue'
                  ? [{ value: '', label: '旁白（不对应人物实例）' }, ...characterOptions]
                  : noCharacters
                    ? [{ value: '', label: '（暂无人物实例）' }]
                    : characterOptions
              }
            />
            {type === 'dialogue' && (
              <SelectField
                label="说话姿态（可覆盖姿态 Clip）"
                value={pickValue(dialoguePoseId, dialoguePoseOptions)}
                disabled={!asset || dialoguePoseOptions.length === 0}
                onChange={setDialoguePoseId}
                options={[{ value: '', label: '不指定（跟随基础姿态）' }, ...dialoguePoseOptions.map((item) => ({ value: item.id, label: item.label }))]}
              />
            )}
          </div>
        )}

        {type === 'pose' && (
          <>
            <SelectField
              label="姿态所在模式"
              value={poseMode}
              onChange={(value) => {
                setPoseMode(value as '' | CharacterMode);
                setPoseId('');
              }}
              options={[
                { value: '', label: `跟随实例默认模式（${CHARACTER_MODE_LABELS[instance?.defaultAnimationMode ?? 'image']}）` },
                { value: 'image', label: CHARACTER_MODE_LABELS.image },
                { value: 'rig', label: CHARACTER_MODE_LABELS.rig },
              ]}
            />
            <SelectField
              label="姿态"
              value={pickValue(poseId, poseOptions)}
              disabled={poseOptions.length === 0}
              onChange={setPoseId}
              options={
                poseOptions.length > 0
                  ? poseOptions.map((item) => ({ value: item.id, label: item.label }))
                  : [{ value: '', label: '该模式下没有姿态' }]
              }
            />
          </>
        )}

        {type === 'sequence' && (
          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label="图片序列"
              value={pickValue(sequenceId, sequenceOptions)}
              disabled={sequenceOptions.length === 0}
              onChange={setSequenceId}
              options={
                sequenceOptions.length > 0
                  ? sequenceOptions.map((item) => ({ value: item.id, label: item.label }))
                  : [{ value: '', label: '没有图片序列（仅图片模式）' }]
              }
            />
            <NumberField label="播放速度（倍）" value={speed} min={0.1} max={8} step={0.1} onChange={setSpeed} />
          </div>
        )}

        {type === 'rig_motion' && (
          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label="骨骼动作"
              value={pickValue(motionId, motionOptions)}
              disabled={motionOptions.length === 0}
              onChange={setMotionId}
              options={
                motionOptions.length > 0
                  ? motionOptions.map((item) => ({ value: item.id, label: item.label }))
                  : [{ value: '', label: '没有骨骼动作（仅骨骼模式）' }]
              }
            />
            <NumberField label="播放速度（倍）" value={speed} min={0.1} max={8} step={0.1} onChange={setSpeed} />
            <div className="col-span-2">
              <CheckboxField label="循环播放（播满 Clip 时长前循环采样）" checked={loop} onChange={setLoop} />
            </div>
          </div>
        )}

        {type === 'transform' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <SelectField
                label="变换目标类型"
                value={transformKind}
                onChange={(value) => {
                  const nextKind = value as TransformTargetKind;
                  setTransformKind(nextKind);
                  setTransformTargetId(pickDefaultTransformTarget(nextKind));
                  setTransformKeyframes(null);
                }}
                options={TRANSFORM_TARGET_KINDS.map((value) => ({
                  value,
                  label: TRANSFORM_TARGET_KIND_LABELS[value],
                }))}
              />
              <SelectField
                label={transformKind === 'character' ? '人物实例' : '对象实例'}
                value={effectiveTransformTargetId}
                disabled={transformTargetOptions.length === 0}
                onChange={(value) => {
                  setTransformTargetId(value);
                  setTransformKeyframes(null);
                }}
                options={
                  transformTargetOptions.length > 0
                    ? transformTargetOptions
                    : [{ value: '', label: transformKind === 'character' ? '（暂无人物实例）' : '（暂无对象实例）' }]
                }
              />
            </div>
            <TransformKeyframeEditor
              keyframes={shownTransformKeyframes}
              defaults={transformDefaults}
              maxFrameHint={Math.max(0, baseDurationFrames - 1)}
              onChange={setTransformKeyframes}
            />
            <p className="text-[11px] leading-4 text-muted">
              已按目标当前深度预置首尾深度关键帧；可点击上方快速预设（由远到近 / 由近到远 / 左右平移），或直接修改末帧值；深度经 2.5D 折算为缩放、纵向位置与排序偏移。
            </p>
          </>
        )}

        {type === 'interaction' && (
          <SelectField
            label="交互实例"
            value={pickValue(interactionId, interactionOptions)}
            disabled={interactionOptions.length === 0}
            onChange={setInteractionId}
            options={
              interactionOptions.length > 0
                ? interactionOptions.map((item) => ({ value: item.id, label: item.label }))
                : [{ value: '', label: '当前人物还没有交互实例' }]
            }
          />
        )}

        {type === 'dialogue' && (
          <>
            <div>
              <span className="field-label">对白文本（1..2000 字符）</span>
              <textarea
                className="field-input min-h-[72px]"
                value={text}
                maxLength={2000}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="field-label">说话人名称（留空取人物实例名）</span>
                <input
                  className="field-input"
                  value={speakerName}
                  maxLength={80}
                  placeholder={instance?.name ?? '旁白'}
                  onChange={(event) => setSpeakerName(event.target.value)}
                />
              </div>
              <SelectField
                label="配音语言"
                value={language}
                onChange={(value) => setLanguage(value as '' | ProjectLanguage)}
                options={LANGUAGE_OPTIONS}
              />
              <SelectField
                label="绑定配音音频（可选）"
                value={pickValue(audioAssetId, readyAudio)}
                disabled={readyAudio.length === 0}
                onChange={setAudioAssetId}
                options={
                  readyAudio.length > 0
                    ? [
                        { value: '', label: '暂不绑定（可由配音生成回写）' },
                        ...readyAudio.map((item) => ({ value: item.id, label: `${item.id} · ${item.providerId}/${item.voiceId}` })),
                      ]
                    : [{ value: '', label: '暂无可用音频' }]
                }
              />
              <div className="flex items-end pb-2">
                <CheckboxField label="手动定时（配音时保护起始帧与时长）" checked={manuallyTimed} onChange={setManuallyTimed} />
              </div>
            </div>
          </>
        )}

        {type === 'subtitle' && (
          <div>
            <span className="field-label">字幕文本（1..2000 字符）</span>
            <textarea
              className="field-input min-h-[72px]"
              value={text}
              maxLength={2000}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        )}

        {type === 'audio' && (
          <>
            {readyAudio.length === 0 && (
              <p className="text-[11px] leading-4 text-warning">还没有可用的配音音频，请先点击顶部「配音」生成。</p>
            )}
            <SelectField
              label="音频资产"
              value={pickValue(audioAssetId, readyAudio)}
              disabled={readyAudio.length === 0}
              onChange={setAudioAssetId}
              options={
                readyAudio.length > 0
                  ? readyAudio.map((item) => ({
                      value: item.id,
                      label: `${item.id} · ${(item.durationMs / 1000).toFixed(1)}s · ${item.providerId}`,
                    }))
                  : [{ value: '', label: '暂无可用音频' }]
              }
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="field-label">显示名称</span>
                <input className="field-input" value={audioName} maxLength={80} onChange={(event) => setAudioName(event.target.value)} />
              </div>
              <NumberField label="音量（0..2）" value={volume} min={0} max={2} step={0.05} onChange={setVolume} />
            </div>
          </>
        )}

        <p className="text-[11px] leading-4 text-muted">
          Clip ID 将自动生成（当前场景已有 {scene.clips.length} 个 Clip）。同一人物同一帧只能有一种有效动画模式，同一目标同一时刻只能有一个「变换」Clip，冲突会在舞台下方提示。
        </p>
      </div>
    </Modal>
  );
}
