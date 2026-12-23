import { useEffect, useState, type DragEvent as ReactDragEvent } from 'react';
import { sequenceFrameRange, sequenceTotalMs } from '@animation/animation-core';
import {
  IMAGE_MOUTH_TYPE_LABELS,
  IMAGE_MOUTH_TYPES,
  IMAGE_SEQUENCE_LOOP_LABELS,
  IMAGE_SEQUENCE_LOOP_MODES,
  POSE_CATEGORIES,
  POSE_MOUTH_VARIANTS,
  POSE_MOUTH_VARIANT_LABELS,
  createDefaultImageProfile,
  sortByNaturalName,
  type CharacterAsset,
  type ImageMouthType,
  type ImagePose,
  type ImageProfile,
  type ImageSequence,
  type ImageSequenceLoopMode,
  type InteractionAdaptation,
  type PoseMouthVariant,
  type SemanticAction,
} from '@animation/shared';
import Button from '../../components/Button';
import ConfirmDialog from '../../components/ConfirmDialog';
import InspectorSection from '../../components/InspectorSection';
import {
  CheckboxField,
  ErrorBanner,
  Field,
  FilePickButton,
  MultiFilePickButton,
  NumberField,
  NoticeBanner,
  OptionalNumberField,
  SelectField,
} from '../../components/fields';
import type { CommitOptions } from '../../lib/history';
import type { UploadedImage } from '../../lib/files';
import AdaptationsPanel from './AdaptationsPanel';
import AnchorPicker from './AnchorPicker';
import SequencePreview from './SequencePreview';
import UploadSlot from './UploadSlot';
import { DisabledBadge, MasterList, SemanticsPicker, UncalibratedBadge, nextStableId } from './common';

interface ImageProfileEditorProps {
  doc: CharacterAsset;
  fileUrl: (file: string) => string;
  update: (updater: (prev: CharacterAsset) => CharacterAsset, options?: CommitOptions) => void;
  uploadImage: (
    file: File,
    apply: (prev: CharacterAsset, uploaded: UploadedImage) => CharacterAsset,
    options?: CommitOptions,
  ) => Promise<UploadedImage | null>;
}

interface ImageProfileEditorInnerProps extends ImageProfileEditorProps {
  profile: ImageProfile;
}

const LOOP_OPTIONS = IMAGE_SEQUENCE_LOOP_MODES.map((value) => ({
  value,
  label: IMAGE_SEQUENCE_LOOP_LABELS[value],
}));

function categoryOptions(categories: ImageProfile['categories']): Array<{ value: string; label: string }> {
  const base = categories.length > 0 ? categories : POSE_CATEGORIES.map((item) => ({ id: item.id, label: item.label }));
  return base.map((item) => ({ value: item.id, label: item.label }));
}

function CategorySelect({
  value,
  categories,
  onChange,
}: {
  value: string;
  categories: ImageProfile['categories'];
  onChange: (value: string) => void;
}) {
  const options = categoryOptions(categories);
  const merged = options.some((option) => option.value === value) ? options : [{ value, label: `${value}（自定义）` }, ...options];
  return <SelectField label="姿态类别" value={value} onChange={onChange} options={merged} />;
}

function buildSequence(index: number, uploaded: UploadedImage): ImageSequence {
  return {
    sequenceId: '',
    name: `图片序列 ${index}`,
    description: '',
    enabled: true,
    sortOrder: index,
    frames: [{ image: uploaded.path }],
    loopMode: 'once',
    trimStartFrame: 0,
    trimEndFrame: null,
    defaultPoseId: null,
    endPoseId: null,
    width: uploaded.width,
    height: uploaded.height,
    anchorX: Math.round(uploaded.width / 2),
    anchorY: uploaded.height,
    anchorLabel: '待校准',
    semantics: [],
  };
}

/** 帧列表增删/重排后把裁剪索引钳制回合法范围，并把「末帧」规范化为 null。 */
function normalizeTrim(seq: ImageSequence, frames: ImageSequence['frames']): Pick<ImageSequence, 'trimStartFrame' | 'trimEndFrame'> {
  const length = frames.length;
  if (length === 0) return { trimStartFrame: 0, trimEndFrame: null };
  const start = Math.min(Math.max(0, seq.trimStartFrame), length - 1);
  const rawEnd = seq.trimEndFrame === null ? length - 1 : Math.min(Math.max(seq.trimEndFrame, start), length - 1);
  return { trimStartFrame: start, trimEndFrame: rawEnd === length - 1 ? null : rawEnd };
}

const MAX_SEQUENCE_FRAMES = 240;

/** 图片模式编辑（PRD 6）：嘴型方式 / 默认姿态 / 姿态 / 图片序列 / 交互适配。 */
function ImageProfileEditorInner({ profile, fileUrl, update, uploadImage }: ImageProfileEditorInnerProps) {
  const [subTab, setSubTab] = useState<'poses' | 'adaptations'>('poses');
  const [selection, setSelection] = useState<{ kind: 'pose' | 'sequence'; id: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'pose' | 'sequence'; id: string; name: string } | null>(null);
  const [frameWarning, setFrameWarning] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const selectedPose = selection?.kind === 'pose' ? profile.poses.find((pose) => pose.poseId === selection.id) ?? null : null;
  const selectedSequence =
    selection?.kind === 'sequence' ? profile.sequences.find((seq) => seq.sequenceId === selection.id) ?? null : null;
  const selectedRange = selectedSequence ? sequenceFrameRange(selectedSequence) : null;
  const selectedEndPose =
    selectedSequence?.endPoseId ? profile.poses.find((pose) => pose.poseId === selectedSequence.endPoseId) ?? null : null;
  const trimmedTotalMs = selectedSequence ? sequenceTotalMs(selectedSequence, 30) : 0;

  useEffect(() => {
    setFrameWarning(null);
    setDragIndex(null);
    setDragOverIndex(null);
  }, [selection?.kind, selection?.id]);

  const patchProfile = (updater: (prev: ImageProfile) => ImageProfile, fieldKey?: string): void => {
    update(
      (prev) => (prev.image ? { ...prev, image: updater(prev.image) } : prev),
      fieldKey ? { key: `image:${fieldKey}` } : undefined,
    );
  };

  const runUpload = async (
    file: File,
    key: string,
    apply: (prev: CharacterAsset, uploaded: UploadedImage) => CharacterAsset,
    after?: (uploaded: UploadedImage) => void,
    options?: CommitOptions,
  ): Promise<UploadedImage | null> => {
    if (busy) return null;
    setBusy(key);
    setHint(null);
    const uploaded = await uploadImage(file, apply, options);
    setBusy(null);
    if (uploaded && after) after(uploaded);
    return uploaded;
  };

  // ─── 姿态 ───
  const addPose = (file: File): void => {
    const poseId = nextStableId('pose', profile.poses.map((pose) => pose.poseId));
    void runUpload(
      file,
      'add-pose',
      (prev, uploaded) => {
        const image = prev.image;
        if (!image) return prev;
        const pose: ImagePose = {
          poseId,
          name: `姿态 ${image.poses.length + 1}`,
          categoryId: image.categories[0]?.id ?? POSE_CATEGORIES[0].id,
          description: '',
          enabled: true,
          sortOrder: image.poses.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
          image: uploaded.path,
          width: uploaded.width,
          height: uploaded.height,
          anchorX: Math.round(uploaded.width / 2),
          anchorY: uploaded.height,
          anchorLabel: '待校准',
          mouthImages: {},
          semantics: [],
        };
        return {
          ...prev,
          image: {
            ...image,
            poses: [...image.poses, pose],
            defaultPoseId: image.defaultPoseId ?? poseId,
          },
        };
      },
      () => setSelection({ kind: 'pose', id: poseId }),
    );
  };

  const patchPose = (poseId: string, updater: (pose: ImagePose) => ImagePose, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, poses: prev.poses.map((pose) => (pose.poseId === poseId ? updater(pose) : pose)) }),
      fieldKey ? `pose:${poseId}:${fieldKey}` : undefined,
    );
  };

  const poseReferences = (poseId: string): string[] => {
    const refs: string[] = [];
    if (profile.defaultPoseId === poseId) refs.push('默认姿态');
    for (const seq of profile.sequences) {
      if (seq.defaultPoseId === poseId) refs.push(`序列「${seq.name}」的基准姿态`);
      if (seq.endPoseId === poseId) refs.push(`序列「${seq.name}」的结束姿态`);
    }
    for (const item of profile.adaptations) {
      if (item.poseId === poseId) refs.push(`交互适配「${item.name}」`);
    }
    return refs;
  };

  const requestDeletePose = (pose: ImagePose): void => {
    const refs = poseReferences(pose.poseId);
    if (refs.length > 0) {
      setHint(`无法删除姿态「${pose.name}」：正被 ${refs.join('、')} 引用，请先解除引用。`);
      return;
    }
    setHint(null);
    setDeleteTarget({ kind: 'pose', id: pose.poseId, name: pose.name });
  };

  // ─── 图片序列 ───
  const addSequence = (file: File): void => {
    const sequenceId = nextStableId('seq', profile.sequences.map((seq) => seq.sequenceId));
    void runUpload(
      file,
      'add-sequence',
      (prev, uploaded) => {
        const image = prev.image;
        if (!image) return prev;
        const next: ImageSequence = {
          ...buildSequence(image.sequences.length + 1, uploaded),
          sequenceId,
          sortOrder: image.sequences.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
        };
        return { ...prev, image: { ...image, sequences: [...image.sequences, next] } };
      },
      () => setSelection({ kind: 'sequence', id: sequenceId }),
    );
  };

  const patchSequence = (sequenceId: string, updater: (seq: ImageSequence) => ImageSequence, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, sequences: prev.sequences.map((seq) => (seq.sequenceId === sequenceId ? updater(seq) : seq)) }),
      fieldKey ? `seq:${sequenceId}:${fieldKey}` : undefined,
    );
  };

  const frameMismatchMessage = (uploaded: UploadedImage, canvasWidth: number, canvasHeight: number): string | null => {
    if (uploaded.width === canvasWidth && uploaded.height === canvasHeight) return null;
    return `上传的图片尺寸为 ${uploaded.width}×${uploaded.height}，与序列画布 ${canvasWidth}×${canvasHeight} 不一致。请明确调整「画布宽/高」或重新上传匹配图片；系统不会自动裁切人物主体。`;
  };

  const addFrame = (file: File): void => {
    if (!selectedSequence) return;
    const sequenceId = selectedSequence.sequenceId;
    const canvasWidth = selectedSequence.width;
    const canvasHeight = selectedSequence.height;
    setFrameWarning(null);
    void runUpload(
      file,
      `seq-frame:${sequenceId}`,
      (prev, uploaded) => {
        const image = prev.image;
        if (!image) return prev;
        return {
          ...prev,
          image: {
            ...image,
            sequences: image.sequences.map((seq) => {
              if (seq.sequenceId !== sequenceId) return seq;
              if (seq.frames.length >= MAX_SEQUENCE_FRAMES) return seq;
              const frames = [...seq.frames, { image: uploaded.path }];
              return { ...seq, frames, ...normalizeTrim(seq, frames) };
            }),
          },
        };
      },
      (uploaded) => setFrameWarning(frameMismatchMessage(uploaded, canvasWidth, canvasHeight)),
    );
  };

  /** 批量添加帧（PRD 4.2）：按文件名自然排序后依次上传；尺寸与画布不一致时明确提示，不自动裁切。 */
  const addFramesBatch = async (files: File[]): Promise<void> => {
    if (!selectedSequence || busy) return;
    const sequenceId = selectedSequence.sequenceId;
    const canvasWidth = selectedSequence.width;
    const canvasHeight = selectedSequence.height;
    const remaining = MAX_SEQUENCE_FRAMES - selectedSequence.frames.length;
    if (remaining <= 0) {
      setFrameWarning(`每个图片序列最多 ${MAX_SEQUENCE_FRAMES} 帧，当前已满。请先删除不需要的帧。`);
      return;
    }
    const sorted = sortByNaturalName(files, (file) => file.name);
    const accepted = sorted.slice(0, remaining);
    const warnings: string[] = [];
    if (sorted.length > accepted.length) {
      warnings.push(`共选择 ${sorted.length} 个文件，单序列最多 ${MAX_SEQUENCE_FRAMES} 帧，仅上传按文件名自然排序后的前 ${accepted.length} 个。`);
    }
    setBusy(`seq-batch:${sequenceId}`);
    setHint(null);
    setFrameWarning(null);
    const mismatchedSizes: string[] = [];
    let uploadedCount = 0;
    try {
      for (const file of accepted) {
        const uploaded = await uploadImage(
          file,
          (prev, result) => {
            const image = prev.image;
            if (!image) return prev;
            return {
              ...prev,
              image: {
                ...image,
                sequences: image.sequences.map((seq) => {
                  if (seq.sequenceId !== sequenceId) return seq;
                  if (seq.frames.length >= MAX_SEQUENCE_FRAMES) return seq;
                  const frames = [...seq.frames, { image: result.path }];
                  return { ...seq, frames, ...normalizeTrim(seq, frames) };
                }),
              },
            };
          },
          { key: `image:seq:${sequenceId}:batch-frames`, windowMs: Number.POSITIVE_INFINITY },
        );
        if (!uploaded) break;
        uploadedCount += 1;
        if (uploaded.width !== canvasWidth || uploaded.height !== canvasHeight) {
          const label = `${uploaded.width}×${uploaded.height}`;
          if (!mismatchedSizes.includes(label)) mismatchedSizes.push(label);
        }
      }
    } finally {
      setBusy(null);
    }
    if (mismatchedSizes.length > 0) {
      warnings.push(
        `已上传 ${uploadedCount} 帧，其中有图片尺寸（${mismatchedSizes.join('、')}）与序列画布 ${canvasWidth}×${canvasHeight} 不一致。请明确调整「画布宽/高」或重新上传匹配图片；系统不会自动裁切人物主体。`,
      );
    }
    setFrameWarning(warnings.length > 0 ? warnings.join(' ') : null);
  };

  const replaceFrame = (index: number, file: File): void => {
    if (!selectedSequence) return;
    const sequenceId = selectedSequence.sequenceId;
    const canvasWidth = selectedSequence.width;
    const canvasHeight = selectedSequence.height;
    setFrameWarning(null);
    void runUpload(
      file,
      `seq-frame-replace:${sequenceId}:${index}`,
      (prev, uploaded) => {
        const image = prev.image;
        if (!image) return prev;
        return {
          ...prev,
          image: {
            ...image,
            sequences: image.sequences.map((seq) => {
              if (seq.sequenceId !== sequenceId) return seq;
              return {
                ...seq,
                frames: seq.frames.map((frame, frameIndex) =>
                  frameIndex === index ? { ...frame, image: uploaded.path } : frame,
                ),
              };
            }),
          },
        };
      },
      (uploaded) => setFrameWarning(frameMismatchMessage(uploaded, canvasWidth, canvasHeight)),
    );
  };

  const moveFrame = (sequenceId: string, from: number, to: number): void => {
    patchSequence(sequenceId, (seq) => {
      if (from === to || from < 0 || to < 0 || from >= seq.frames.length || to >= seq.frames.length) return seq;
      const frames = [...seq.frames];
      const [moved] = frames.splice(from, 1);
      if (!moved) return seq;
      frames.splice(to, 0, moved);
      return { ...seq, frames, ...normalizeTrim(seq, frames) };
    });
  };

  const resetTrim = (): void => {
    if (!selectedSequence) return;
    patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, trimStartFrame: 0, trimEndFrame: null }));
  };

  const requestDeleteSequence = (seq: ImageSequence): void => {
    const refs = profile.adaptations.filter((item) => item.sequenceId === seq.sequenceId).map((item) => `交互适配「${item.name}」`);
    if (refs.length > 0) {
      setHint(`无法删除序列「${seq.name}」：正被 ${refs.join('、')} 引用，请先解除引用。`);
      return;
    }
    setHint(null);
    setDeleteTarget({ kind: 'sequence', id: seq.sequenceId, name: seq.name });
  };

  const confirmDelete = (): void => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    if (target.kind === 'pose') {
      patchProfile((prev) => ({ ...prev, poses: prev.poses.filter((pose) => pose.poseId !== target.id) }));
      if (selection?.kind === 'pose' && selection.id === target.id) setSelection(null);
    } else {
      patchProfile((prev) => ({ ...prev, sequences: prev.sequences.filter((seq) => seq.sequenceId !== target.id) }));
      if (selection?.kind === 'sequence' && selection.id === target.id) setSelection(null);
    }
    setDeleteTarget(null);
  };

  // ─── 交互适配 commit 适配 ───
  const commitAdaptations = (
    updater: (prev: InteractionAdaptation[]) => InteractionAdaptation[],
    options?: CommitOptions,
  ): void => {
    patchProfile((prev) => ({ ...prev, adaptations: updater(prev.adaptations) }), options?.key);
  };

  const defaultPoseOptions = [
    { value: '', label: '不指定默认姿态' },
    ...profile.poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` })),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-end gap-4 border-b border-line px-4 py-3">
        <SelectField
          className="w-64"
          label="嘴型方式"
          value={profile.mouthType}
          onChange={(value) => patchProfile((prev) => ({ ...prev, mouthType: value as ImageMouthType }))}
          options={IMAGE_MOUTH_TYPES.map((value) => ({ value, label: IMAGE_MOUTH_TYPE_LABELS[value] }))}
        />
        <SelectField
          className="w-64"
          label="默认姿态"
          value={profile.defaultPoseId ?? ''}
          onChange={(value) => patchProfile((prev) => ({ ...prev, defaultPoseId: value === '' ? null : value }))}
          options={
            profile.defaultPoseId && !profile.poses.some((pose) => pose.poseId === profile.defaultPoseId)
              ? [{ value: profile.defaultPoseId, label: `（姿态不存在）${profile.defaultPoseId}` }, ...defaultPoseOptions]
              : defaultPoseOptions
          }
        />
        <div className="flex items-center gap-1 rounded border border-line p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('poses')}
            className={`rounded px-3 py-1.5 text-xs ${subTab === 'poses' ? 'bg-subtle text-ink' : 'text-muted hover:text-ink'}`}
          >
            姿态与序列（{profile.poses.length}/{profile.sequences.length}）
          </button>
          <button
            type="button"
            onClick={() => setSubTab('adaptations')}
            className={`rounded px-3 py-1.5 text-xs ${subTab === 'adaptations' ? 'bg-subtle text-ink' : 'text-muted hover:text-ink'}`}
          >
            交互适配（{profile.adaptations.length}）
          </button>
        </div>
      </div>

      {hint && (
        <div className="shrink-0 px-4 pt-3">
          <ErrorBanner message={hint} onClose={() => setHint(null)} />
        </div>
      )}

      {subTab === 'adaptations' ? (
        <AdaptationsPanel
          adaptations={profile.adaptations}
          mode="image"
          poseOptions={profile.poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` }))}
          sequenceOptions={profile.sequences.map((seq) => ({ value: seq.sequenceId, label: `${seq.name}（${seq.sequenceId}）` }))}
          commit={commitAdaptations}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="w-[236px] shrink-0 overflow-y-auto border-r border-line">
            <MasterList
              title={`姿态（${profile.poses.length}）`}
              right={
                <FilePickButton
                  label="+ 添加姿态"
                  disabled={busy !== null}
                  onPick={(file) => addPose(file)}
                  title="选择姿态整图后创建姿态"
                />
              }
              items={profile.poses.map((pose) => ({
                id: pose.poseId,
                label: pose.name,
                sublabel: `${pose.poseId} · ${pose.width}×${pose.height}`,
                badge: (
                  <span className="flex shrink-0 items-center gap-1">
                    <UncalibratedBadge label={pose.anchorLabel} />
                    <DisabledBadge disabled={!pose.enabled} />
                  </span>
                ),
              }))}
              selectedId={selection?.kind === 'pose' ? selection.id : null}
              onSelect={(id) => setSelection({ kind: 'pose', id })}
              emptyText="还没有姿态。点击「+ 添加姿态」上传整图。"
            />
            <MasterList
              title={`图片序列（${profile.sequences.length}）`}
              right={
                <FilePickButton
                  label="+ 添加序列"
                  disabled={busy !== null}
                  onPick={(file) => addSequence(file)}
                  title="选择首帧图片后创建图片序列"
                />
              }
              items={profile.sequences.map((seq) => {
                const seqRange = sequenceFrameRange(seq);
                const countText =
                  seqRange.count === seq.frames.length
                    ? `${seq.frames.length} 帧`
                    : `${seqRange.count}/${seq.frames.length} 帧（已裁剪）`;
                return {
                  id: seq.sequenceId,
                  label: seq.name,
                  sublabel: `${seq.sequenceId} · ${countText}`,
                  badge: (
                    <span className="flex shrink-0 items-center gap-1">
                      <UncalibratedBadge label={seq.anchorLabel} />
                      <DisabledBadge disabled={!seq.enabled} />
                    </span>
                  ),
                };
              })}
              selectedId={selection?.kind === 'sequence' ? selection.id : null}
              onSelect={(id) => setSelection({ kind: 'sequence', id })}
              emptyText="还没有图片序列（多帧动作，如挥手、走路）。"
            />
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto">
            {!selectedPose && !selectedSequence && (
              <div className="px-6 py-8 text-xs leading-6 text-muted">
                <p className="text-sm text-ink">选择或新建一个姿态 / 图片序列</p>
                <ul className="mt-3 list-disc space-y-1 pl-5">
                  <li>每个姿态由「整图 + 画布尺寸 + 锚点」组成，锚点决定人物实例的逻辑位置对齐到姿态的哪个参考点。</li>
                  <li>分层嘴型叠加需要为姿态上传 closed / open_small / open_large 嘴型图，并在上方选择「分层嘴型叠加」。</li>
                  <li>语义动作（如 sit_down / wave）用于剧本动作匹配；同一语义在姿态、序列、骨骼动作之间按类型选用。</li>
                </ul>
              </div>
            )}

            {selectedPose && (
              <div>
                <InspectorSection
                  title="姿态信息"
                  right={
                    <Button variant="ghost" className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10" onClick={() => requestDeletePose(selectedPose)}>
                      删除姿态
                    </Button>
                  }
                >
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <span className="field-label">名称</span>
                      <input
                        className="field-input"
                        value={selectedPose.name}
                        maxLength={80}
                        onChange={(event) =>
                          patchPose(selectedPose.poseId, (pose) => ({ ...pose, name: event.target.value }), 'name')
                        }
                      />
                    </div>
                    <CategorySelect
                      value={selectedPose.categoryId}
                      categories={profile.categories}
                      onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, categoryId: value }))}
                    />
                    <NumberField
                      label="排序号"
                      value={selectedPose.sortOrder}
                      min={0}
                      max={10000}
                      onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, sortOrder: Math.round(value) }))}
                    />
                    <div className="col-span-2">
                      <span className="field-label">说明</span>
                      <textarea
                        className="field-input min-h-[56px]"
                        value={selectedPose.description}
                        maxLength={500}
                        onChange={(event) =>
                          patchPose(selectedPose.poseId, (pose) => ({ ...pose, description: event.target.value }), 'description')
                        }
                      />
                    </div>
                    <CheckboxField
                      className="col-span-2"
                      label="启用该姿态（停用后不会出现在剧本匹配与工作台选择中）"
                      checked={selectedPose.enabled}
                      onChange={(checked) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, enabled: checked }))}
                    />
                    <p className="col-span-2 text-[11px] text-muted">稳定 ID：{selectedPose.poseId}</p>
                  </div>
                </InspectorSection>

                <InspectorSection title="整图、画布与锚点" description="点击左侧图片任意位置设置锚点；锚点是人物逻辑位置（实例坐标 x/y）对准姿态内的参考点。">
                  <div className="flex flex-wrap gap-4">
                    <AnchorPicker
                      src={fileUrl(selectedPose.image)}
                      width={selectedPose.width}
                      height={selectedPose.height}
                      anchorX={selectedPose.anchorX}
                      anchorY={selectedPose.anchorY}
                      onPick={(x, y) =>
                        patchPose(selectedPose.poseId, (pose) => ({
                          ...pose,
                          anchorX: x,
                          anchorY: y,
                          anchorLabel: '待校准',
                        }))
                      }
                    />
                    <div className="min-w-[260px] flex-1 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted">整图文件：{selectedPose.image}</span>
                        <span className="ml-auto" />
                        <FilePickButton
                          label={busy === `pose-image:${selectedPose.poseId}` ? '上传中…' : '替换整图'}
                          disabled={busy !== null}
                          onPick={(file) =>
                            void runUpload(file, `pose-image:${selectedPose.poseId}`, (prev, uploaded) => {
                              const image = prev.image;
                              if (!image) return prev;
                              return {
                                ...prev,
                                image: {
                                  ...image,
                                  poses: image.poses.map((pose) =>
                                    pose.poseId === selectedPose.poseId
                                      ? {
                                          ...pose,
                                          image: uploaded.path,
                                          width: uploaded.width,
                                          height: uploaded.height,
                                          anchorX: Math.min(pose.anchorX, uploaded.width),
                                          anchorY: Math.min(pose.anchorY, uploaded.height),
                                        }
                                      : pose,
                                  ),
                                },
                              };
                            })
                          }
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <NumberField
                          label="画布宽（px）"
                          value={selectedPose.width}
                          min={1}
                          max={10000}
                          onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, width: Math.round(value) }), 'width')}
                        />
                        <NumberField
                          label="画布高（px）"
                          value={selectedPose.height}
                          min={1}
                          max={10000}
                          onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, height: Math.round(value) }), 'height')}
                        />
                        <NumberField
                          label="锚点 X（px）"
                          value={selectedPose.anchorX}
                          min={0}
                          onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, anchorX: value }), 'anchorX')}
                        />
                        <NumberField
                          label="锚点 Y（px）"
                          value={selectedPose.anchorY}
                          min={0}
                          onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, anchorY: value }), 'anchorY')}
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <Field label="锚点状态" className="w-40">
                          <input
                            className="field-input"
                            value={selectedPose.anchorLabel}
                            maxLength={40}
                            onChange={(event) =>
                              patchPose(selectedPose.poseId, (pose) => ({ ...pose, anchorLabel: event.target.value || '待校准' }), 'anchorLabel')
                            }
                          />
                        </Field>
                        <Button
                          variant="secondary"
                          className="h-9"
                          disabled={selectedPose.anchorLabel === '已校准'}
                          onClick={() => patchPose(selectedPose.poseId, (pose) => ({ ...pose, anchorLabel: '已校准' }))}
                        >
                          标记为已校准
                        </Button>
                      </div>
                    </div>
                  </div>
                </InspectorSection>

                <InspectorSection title="分层嘴型图" description="仅在「嘴型方式 = 分层嘴型叠加」时生效；嘴型图必须与整图同画布、同尺寸，按音频/嘴型周期切换。">
                  <div className="grid grid-cols-3 gap-3">
                    {POSE_MOUTH_VARIANTS.map((variant: PoseMouthVariant) => {
                      const file = selectedPose.mouthImages[variant];
                      return (
                        <UploadSlot
                          key={variant}
                          title={POSE_MOUTH_VARIANT_LABELS[variant]}
                          src={file ? fileUrl(file) : null}
                          hint={file ?? '未上传（使用整图）'}
                          busy={busy === `mouth:${selectedPose.poseId}:${variant}`}
                          onPick={(picked) =>
                            void runUpload(picked, `mouth:${selectedPose.poseId}:${variant}`, (prev, uploaded) => {
                              const image = prev.image;
                              if (!image) return prev;
                              return {
                                ...prev,
                                image: {
                                  ...image,
                                  poses: image.poses.map((pose) =>
                                    pose.poseId === selectedPose.poseId
                                      ? { ...pose, mouthImages: { ...pose.mouthImages, [variant]: uploaded.path } }
                                      : pose,
                                  ),
                                },
                              };
                            })
                          }
                          onClear={() =>
                            patchPose(selectedPose.poseId, (pose) => {
                              const mouthImages = { ...pose.mouthImages };
                              delete mouthImages[variant];
                              return { ...pose, mouthImages };
                            })
                          }
                        />
                      );
                    })}
                  </div>
                </InspectorSection>

                <InspectorSection title="语义动作">
                  <SemanticsPicker
                    value={selectedPose.semantics}
                    onChange={(next: SemanticAction[]) =>
                      patchPose(selectedPose.poseId, (pose) => ({ ...pose, semantics: next }))
                    }
                  />
                </InspectorSection>
              </div>
            )}

            {selectedSequence && (
              <div>
                <InspectorSection
                  title="图片序列信息"
                  description="多张帧图按绝对时间选帧；画布与锚点和姿态使用同一坐标系，保证姿态与序列切换时人物不跳位。"
                  right={
                    <Button
                      variant="ghost"
                      className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                      onClick={() => requestDeleteSequence(selectedSequence)}
                    >
                      删除序列
                    </Button>
                  }
                >
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <span className="field-label">名称</span>
                      <input
                        className="field-input"
                        value={selectedSequence.name}
                        maxLength={80}
                        onChange={(event) =>
                          patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, name: event.target.value }), 'name')
                        }
                      />
                    </div>
                    <NumberField
                      label="排序号"
                      value={selectedSequence.sortOrder}
                      min={0}
                      max={10000}
                      onChange={(value) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, sortOrder: Math.round(value) }))
                      }
                    />
                    <SelectField
                      label="循环方式"
                      value={selectedSequence.loopMode}
                      onChange={(value) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, loopMode: value as ImageSequenceLoopMode }))
                      }
                      options={LOOP_OPTIONS}
                    />
                    <div className="col-span-2">
                      <span className="field-label">说明</span>
                      <textarea
                        className="field-input min-h-[56px]"
                        value={selectedSequence.description}
                        maxLength={500}
                        onChange={(event) =>
                          patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, description: event.target.value }), 'description')
                        }
                      />
                    </div>
                    <CheckboxField
                      className="col-span-2"
                      label="启用该序列"
                      checked={selectedSequence.enabled}
                      onChange={(checked) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, enabled: checked }))
                      }
                    />
                    <OptionalNumberField
                      label="序列帧率（fps，留空用帧时长或项目帧率）"
                      value={selectedSequence.fps}
                      min={0.1}
                      max={120}
                      step={0.5}
                      onChange={(value) =>
                        patchSequence(
                          selectedSequence.sequenceId,
                          (seq) => {
                            const next = { ...seq };
                            if (value === undefined) delete next.fps;
                            else next.fps = value;
                            return next;
                          },
                          'fps',
                        )
                      }
                    />
                    <SelectField
                      label="基准姿态（defaultPoseId）"
                      value={selectedSequence.defaultPoseId ?? ''}
                      onChange={(value) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, defaultPoseId: value === '' ? null : value }))
                      }
                      options={defaultPoseOptions}
                    />
                    <SelectField
                      label="结束姿态（endPoseId）"
                      value={selectedSequence.endPoseId ?? ''}
                      onChange={(value) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, endPoseId: value === '' ? null : value }))
                      }
                      options={[{ value: '', label: '播放结束后保持最后一帧' }, ...profile.poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` }))]}
                    />
                    <p className="col-span-2 text-[11px] text-muted">稳定 ID：{selectedSequence.sequenceId}</p>
                  </div>
                </InspectorSection>

                <InspectorSection title="画布与锚点" description="参考图为裁剪起始帧（未裁剪时为第 1 帧）；点击图片可设置序列锚点。">
                  <div className="flex flex-wrap gap-4">
                    <AnchorPicker
                      src={
                        selectedSequence.frames[selectedRange?.start ?? 0]
                          ? fileUrl(selectedSequence.frames[selectedRange?.start ?? 0].image)
                          : null
                      }
                      width={selectedSequence.width}
                      height={selectedSequence.height}
                      anchorX={selectedSequence.anchorX}
                      anchorY={selectedSequence.anchorY}
                      onPick={(x, y) =>
                        patchSequence(selectedSequence.sequenceId, (seq) => ({
                          ...seq,
                          anchorX: x,
                          anchorY: y,
                          anchorLabel: '待校准',
                        }))
                      }
                    />
                    <div className="min-w-[260px] flex-1 space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <NumberField
                          label="画布宽（px）"
                          value={selectedSequence.width}
                          min={1}
                          max={10000}
                          onChange={(value) =>
                            patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, width: Math.round(value) }), 'width')
                          }
                        />
                        <NumberField
                          label="画布高（px）"
                          value={selectedSequence.height}
                          min={1}
                          max={10000}
                          onChange={(value) =>
                            patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, height: Math.round(value) }), 'height')
                          }
                        />
                        <NumberField
                          label="锚点 X（px）"
                          value={selectedSequence.anchorX}
                          min={0}
                          onChange={(value) =>
                            patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, anchorX: value }), 'anchorX')
                          }
                        />
                        <NumberField
                          label="锚点 Y（px）"
                          value={selectedSequence.anchorY}
                          min={0}
                          onChange={(value) =>
                            patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, anchorY: value }), 'anchorY')
                          }
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <Field label="锚点状态" className="w-40">
                          <input
                            className="field-input"
                            value={selectedSequence.anchorLabel}
                            maxLength={40}
                            onChange={(event) =>
                              patchSequence(
                                selectedSequence.sequenceId,
                                (seq) => ({ ...seq, anchorLabel: event.target.value || '待校准' }),
                                'anchorLabel',
                              )
                            }
                          />
                        </Field>
                        <Button
                          variant="secondary"
                          disabled={selectedSequence.anchorLabel === '已校准'}
                          onClick={() =>
                            patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, anchorLabel: '已校准' }))
                          }
                        >
                          标记为已校准
                        </Button>
                      </div>
                    </div>
                  </div>
                </InspectorSection>

                <InspectorSection
                  title="播放预览与起止帧裁剪"
                  description="按裁剪范围、逐帧时长 / fps、循环方式与预览速度倍率模拟播放；裁剪只限定运行时播放范围，不会删除帧。"
                  right={
                    <Button
                      variant="ghost"
                      className="h-8 px-2.5 text-xs"
                      disabled={selectedSequence.trimStartFrame === 0 && selectedSequence.trimEndFrame === null}
                      onClick={resetTrim}
                    >
                      重置裁剪
                    </Button>
                  }
                >
                  <div className="flex flex-wrap gap-4">
                    <div className="min-w-[280px] flex-1">
                      <SequencePreview
                        sequence={selectedSequence}
                        fileUrl={fileUrl}
                        endPoseImage={selectedEndPose ? fileUrl(selectedEndPose.image) : null}
                        endPoseName={selectedEndPose?.name ?? null}
                      />
                    </div>
                    <div className="w-[260px] space-y-3">
                      <NumberField
                        label="起始帧（第几帧开始）"
                        value={selectedRange ? selectedRange.start + 1 : 1}
                        min={1}
                        max={Math.max(1, selectedSequence.frames.length)}
                        disabled={selectedSequence.frames.length === 0}
                        onChange={(value) => {
                          const sequenceId = selectedSequence.sequenceId;
                          patchSequence(
                            sequenceId,
                            (seq) => {
                              const length = seq.frames.length;
                              if (length === 0) return seq;
                              const startIndex = Math.min(Math.max(0, Math.round(value) - 1), length - 1);
                              const currentEnd =
                                seq.trimEndFrame === null
                                  ? length - 1
                                  : Math.min(Math.max(seq.trimEndFrame, startIndex), length - 1);
                              const endIndex = Math.max(currentEnd, startIndex);
                              return {
                                ...seq,
                                trimStartFrame: startIndex,
                                trimEndFrame: endIndex === length - 1 ? null : endIndex,
                              };
                            },
                            'trim-start',
                          );
                        }}
                      />
                      <NumberField
                        label="结束帧（第几帧结束）"
                        value={selectedRange ? selectedRange.end + 1 : 1}
                        min={selectedRange ? selectedRange.start + 1 : 1}
                        max={Math.max(1, selectedSequence.frames.length)}
                        disabled={selectedSequence.frames.length === 0}
                        onChange={(value) => {
                          const sequenceId = selectedSequence.sequenceId;
                          const startIndex = selectedRange ? selectedRange.start : 0;
                          patchSequence(
                            sequenceId,
                            (seq) => {
                              const length = seq.frames.length;
                              if (length === 0) return seq;
                              const endIndex = Math.min(Math.max(Math.round(value) - 1, startIndex), length - 1);
                              return { ...seq, trimEndFrame: endIndex === length - 1 ? null : endIndex };
                            },
                            'trim-end',
                          );
                        }}
                      />
                      <div className="rounded border border-line bg-panel px-3 py-2 text-[11px] leading-5 text-muted">
                        <p>
                          裁剪后帧数：<span className="text-ink">{selectedRange?.count ?? 0}</span> /{' '}
                          {selectedSequence.frames.length}
                        </p>
                        <p>
                          裁剪后总时长：<span className="text-ink">{(trimmedTotalMs / 1000).toFixed(2)}s</span>
                        </p>
                        <p>
                          {selectedSequence.loopMode === 'loop'
                            ? '循环播放：在裁剪范围内循环'
                            : selectedSequence.endPoseId
                              ? '播放一次：结束后切换到结束姿态'
                              : '播放一次：结束后保持在裁剪末帧'}
                        </p>
                      </div>
                    </div>
                  </div>
                </InspectorSection>

                <InspectorSection
                  title={`帧列表（${selectedSequence.frames.length} 帧）`}
                  description="支持批量添加（按文件名自然排序后追加）、拖动卡片排序、单帧替换与删除；每帧可选填持续毫秒（duration），全部留空时按序列 fps 或项目帧率 30fps 播放。"
                  right={
                    <div className="flex items-center gap-2">
                      <MultiFilePickButton
                        label={busy === `seq-batch:${selectedSequence.sequenceId}` ? '批量上传中…' : '+ 批量添加帧'}
                        disabled={busy !== null || selectedSequence.frames.length >= MAX_SEQUENCE_FRAMES}
                        onPick={(files) => addFramesBatch(files)}
                        title="批量选择图片：按文件名自然排序后追加到序列末尾"
                      />
                      <FilePickButton
                        label={busy === `seq-frame:${selectedSequence.sequenceId}` ? '上传中…' : '+ 添加帧'}
                        disabled={busy !== null || selectedSequence.frames.length >= MAX_SEQUENCE_FRAMES}
                        onPick={(file) => addFrame(file)}
                        title="添加单帧到序列末尾"
                      />
                    </div>
                  }
                >
                  {frameWarning && (
                    <NoticeBanner tone="warning" className="mb-3">
                      {frameWarning}
                    </NoticeBanner>
                  )}
                  <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
                    {selectedSequence.frames.map((frame, index) => {
                      const trimmedOut = selectedRange ? index < selectedRange.start || index > selectedRange.end : false;
                      const isReplacing = busy === `seq-frame-replace:${selectedSequence.sequenceId}:${index}`;
                      return (
                        <div
                          key={`${frame.image}-${index}`}
                          draggable={busy === null}
                          onDragStart={(event: ReactDragEvent<HTMLDivElement>) => {
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', String(index));
                            setDragIndex(index);
                            setDragOverIndex(null);
                          }}
                          onDragOver={(event: ReactDragEvent<HTMLDivElement>) => {
                            if (dragIndex === null || dragIndex === index) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = 'move';
                            if (dragOverIndex !== index) setDragOverIndex(index);
                          }}
                          onDragLeave={() => {
                            if (dragOverIndex === index) setDragOverIndex(null);
                          }}
                          onDrop={(event: ReactDragEvent<HTMLDivElement>) => {
                            event.preventDefault();
                            if (dragIndex !== null && dragIndex !== index) {
                              moveFrame(selectedSequence.sequenceId, dragIndex, index);
                            }
                            setDragIndex(null);
                            setDragOverIndex(null);
                          }}
                          onDragEnd={() => {
                            setDragIndex(null);
                            setDragOverIndex(null);
                          }}
                          title="拖动卡片可调整帧顺序"
                          className={`rounded border bg-panel p-2 transition-colors ${
                            dragOverIndex === index ? 'border-accent ring-1 ring-accent' : 'border-line'
                          } ${trimmedOut ? 'opacity-50' : ''} ${dragIndex === index ? 'opacity-40' : ''} ${
                            busy === null ? 'cursor-grab active:cursor-grabbing' : ''
                          }`}
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-1 text-[11px] text-muted">
                            <span className="flex min-w-0 items-center gap-1">
                              <span aria-hidden className="select-none text-[12px] leading-none text-muted">
                                ⋮⋮
                              </span>
                              <span className="truncate">
                                第 {index + 1} 帧{trimmedOut ? ' · 裁剪外' : ''}
                              </span>
                            </span>
                            <div className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                disabled={index === 0 || busy !== null}
                                className="rounded border border-line px-1 text-[10px] text-ink hover:border-accent disabled:opacity-30"
                                onClick={() => moveFrame(selectedSequence.sequenceId, index, index - 1)}
                                title="前移一帧"
                              >
                                ←
                              </button>
                              <button
                                type="button"
                                disabled={index === selectedSequence.frames.length - 1 || busy !== null}
                                className="rounded border border-line px-1 text-[10px] text-ink hover:border-accent disabled:opacity-30"
                                onClick={() => moveFrame(selectedSequence.sequenceId, index, index + 1)}
                                title="后移一帧"
                              >
                                →
                              </button>
                              <button
                                type="button"
                                disabled={selectedSequence.frames.length <= 1 || busy !== null}
                                className="rounded border border-line px-1 text-[10px] text-danger hover:border-danger disabled:opacity-30"
                                onClick={() =>
                                  patchSequence(selectedSequence.sequenceId, (seq) => {
                                    const frames = seq.frames.filter((_, frameIndex) => frameIndex !== index);
                                    return { ...seq, frames, ...normalizeTrim(seq, frames) };
                                  })
                                }
                              >
                                删除
                              </button>
                            </div>
                          </div>
                          <div className="mb-2 flex h-[92px] items-center justify-center overflow-hidden rounded border border-line bg-page">
                            <img
                              src={fileUrl(frame.image)}
                              alt={`第 ${index + 1} 帧`}
                              draggable={false}
                              className="h-full w-full select-none object-contain"
                            />
                          </div>
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate text-[10px] text-muted" title={frame.image}>
                              {frame.image}
                            </span>
                            <FilePickButton
                              label={isReplacing ? '替换中…' : '替换'}
                              disabled={busy !== null}
                              onPick={(file) => replaceFrame(index, file)}
                              title="替换该帧图片（保留持续毫秒）"
                            />
                          </div>
                          <OptionalNumberField
                            label="持续毫秒"
                            value={frame.duration}
                            min={1}
                            max={60000}
                            step={10}
                            placeholder="按 fps"
                            onChange={(value) =>
                              patchSequence(
                                selectedSequence.sequenceId,
                                (seq) => ({
                                  ...seq,
                                  frames: seq.frames.map((item, frameIndex) => {
                                    if (frameIndex !== index) return item;
                                    const next = { ...item };
                                    if (value === undefined) delete next.duration;
                                    else next.duration = value;
                                    return next;
                                  }),
                                }),
                                `frame-duration:${index}`,
                              )
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </InspectorSection>

                <InspectorSection title="语义动作">
                  <SemanticsPicker
                    value={selectedSequence.semantics}
                    onChange={(next: SemanticAction[]) =>
                      patchSequence(selectedSequence.sequenceId, (seq) => ({ ...seq, semantics: next }))
                    }
                  />
                  <NoticeBanner className="mt-3" tone="info">
                    语义动作绑定的是「图片序列」类型；同名语义在骨骼模式下应绑定 RigMotion。
                  </NoticeBanner>
                </InspectorSection>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget?.kind === 'pose' ? '删除姿态' : '删除图片序列'}
        danger
        confirmLabel="确认删除"
        message={`确定删除「${deleteTarget?.name ?? ''}」吗？删除会立即写入工作副本，可通过顶部「撤销」恢复。`}
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export default function ImageProfileEditor(props: ImageProfileEditorProps) {
  const { doc, update } = props;
  if (!doc.image) {
    return (
      <div className="px-6 py-8">
        <p className="text-sm text-ink">该人物还没有图片模式配置。</p>
        <p className="mt-1 text-xs text-muted">初始化后可添加姿态整图、嘴型图、图片序列与交互适配。</p>
        <Button className="mt-4" variant="primary" onClick={() => update((prev) => ({ ...prev, image: createDefaultImageProfile() }))}>
          初始化图片模式
        </Button>
      </div>
    );
  }
  return <ImageProfileEditorInner {...props} profile={doc.image} />;
}
