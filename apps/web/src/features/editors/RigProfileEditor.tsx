import { useEffect, useMemo, useRef, useState } from 'react';
import { sampleMotion, validateRigProfile } from '@animation/animation-core';
import {
  BONE_PROPERTIES,
  LAYER_PROPERTIES,
  MOTION_EASINGS,
  MOTION_EASING_LABELS,
  MOTION_PROPERTY_LABELS,
  POSE_CATEGORIES,
  POSE_MOUTH_VARIANTS,
  POSE_MOUTH_VARIANT_LABELS,
  RIG_LAYER_ROLE_LABELS,
  buildRigBoneTemplate,
  createDefaultRigProfile,
  type CharacterAsset,
  type InteractionAdaptation,
  type MotionEasing,
  type MotionProperty,
  type PoseMouthVariant,
  type RigBone,
  type RigLayer,
  type RigLayerRole,
  type RigMotion,
  type RigMotionKeyframe,
  type RigPose,
  type RigPoseOverride,
  type RigProfile,
  type SemanticAction,
} from '@animation/shared';
import Button from '../../components/Button';
import ConfirmDialog from '../../components/ConfirmDialog';
import InspectorSection from '../../components/InspectorSection';
import {
  CheckboxField,
  ErrorBanner,
  FilePickButton,
  NumberField,
  OptionalNumberField,
  SelectField,
} from '../../components/fields';
import type { UploadedImage } from '../../lib/files';
import type { CommitOptions } from '../../lib/history';
import AdaptationsPanel from './AdaptationsPanel';
import CopyMotionDialog from './CopyMotionDialog';
import RigCanvasPreview from './RigCanvasPreview';
import UploadSlot from './UploadSlot';
import { DisabledBadge, MasterList, SemanticsPicker, nextStableId } from './common';

interface RigProfileEditorProps {
  assetId: string;
  doc: CharacterAsset;
  fileUrl: (file: string) => string;
  update: (updater: (prev: CharacterAsset) => CharacterAsset, options?: CommitOptions) => void;
  uploadImage: (
    file: File,
    apply: (prev: CharacterAsset, uploaded: UploadedImage) => CharacterAsset,
    options?: CommitOptions,
  ) => Promise<UploadedImage | null>;
}

interface RigProfileEditorInnerProps extends RigProfileEditorProps {
  profile: RigProfile;
}

const CATEGORY_OPTIONS = POSE_CATEGORIES.map((item) => ({ value: item.id, label: item.label }));
const EASING_OPTIONS = MOTION_EASINGS.map((value) => ({ value, label: MOTION_EASING_LABELS[value] }));
const LAYER_ROLE_OPTIONS = (Object.keys(RIG_LAYER_ROLE_LABELS) as RigLayerRole[]).map((value) => ({
  value,
  label: RIG_LAYER_ROLE_LABELS[value],
}));
const MOUTH_SLOT_OPTIONS = [
  { value: '', label: '非嘴型层' },
  ...POSE_MOUTH_VARIANTS.map((variant) => ({ value: variant, label: POSE_MOUTH_VARIANT_LABELS[variant] })),
];

function collectSubtree(bones: RigBone[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const bone of bones) {
      if (bone.parentId && result.has(bone.parentId) && !result.has(bone.boneId)) {
        result.add(bone.boneId);
        changed = true;
      }
    }
  }
  return result;
}

function skinLabel(value: string | null | undefined): string {
  return value ? value : '—';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const MOTION_PREVIEW_FPS = 30;

/** 骨骼模式编辑（PRD 5 / 6 / 7）：统一画布、骨骼、图层、骨骼姿态、骨骼动作、交互适配。 */
function RigProfileEditorInner({ assetId, doc, profile, fileUrl, update, uploadImage }: RigProfileEditorInnerProps) {
  const [subTab, setSubTab] = useState<'structure' | 'poses' | 'motions' | 'adaptations'>('structure');
  const [selectedBoneId, setSelectedBoneId] = useState<string | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [selectedPoseId, setSelectedPoseId] = useState<string | null>(null);
  const [selectedMotionId, setSelectedMotionId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'bone' | 'layer' | 'pose' | 'motion';
    id: string;
    name: string;
  } | null>(null);
  const [motionPreviewFrame, setMotionPreviewFrame] = useState(0);
  const [motionPreviewPlaying, setMotionPreviewPlaying] = useState(false);
  const [copyMotionId, setCopyMotionId] = useState<string | null>(null);
  const dragKeyRef = useRef(0);
  const dragKeyActiveRef = useRef<string | null>(null);

  const selectedBone = profile.bones.find((bone) => bone.boneId === selectedBoneId) ?? profile.bones[0] ?? null;
  const selectedLayer = profile.layers.find((layer) => layer.layerId === selectedLayerId) ?? profile.layers[0] ?? null;
  const selectedPose = profile.poses.find((pose) => pose.poseId === selectedPoseId) ?? profile.poses[0] ?? null;
  const selectedMotion = profile.motions.find((motion) => motion.motionId === selectedMotionId) ?? profile.motions[0] ?? null;
  const copyMotion = copyMotionId ? profile.motions.find((motion) => motion.motionId === copyMotionId) ?? null : null;

  const rigIssues = useMemo(
    () =>
      validateRigProfile({
        bones: profile.bones,
        layers: profile.layers,
        poses: profile.poses,
        motions: profile.motions,
      }),
    [profile.bones, profile.layers, profile.poses, profile.motions],
  );

  const defaultPreviewPose = useMemo(() => {
    const byDefault = profile.poses.find((pose) => pose.poseId === profile.defaultPoseId && pose.enabled !== false);
    if (byDefault) return byDefault;
    return profile.poses.find((pose) => pose.enabled !== false) ?? null;
  }, [profile.poses, profile.defaultPoseId]);

  const previewDuration = selectedMotion ? Math.max(1, selectedMotion.durationFrames) : 1;
  const safePreviewFrame = Math.min(Math.max(0, motionPreviewFrame), previewDuration - 1);
  const previewMotionValues = useMemo(
    () => (selectedMotion ? sampleMotion(selectedMotion, { localFrame: safePreviewFrame, loop: selectedMotion.loop }).values : null),
    [selectedMotion, safePreviewFrame],
  );

  useEffect(() => {
    setMotionPreviewFrame(0);
    setMotionPreviewPlaying(false);
  }, [selectedMotion?.motionId, subTab]);

  useEffect(() => {
    if (motionPreviewFrame > previewDuration - 1) setMotionPreviewFrame(previewDuration - 1);
  }, [previewDuration, motionPreviewFrame]);

  useEffect(() => {
    if (!motionPreviewPlaying || subTab !== 'motions' || !selectedMotion) return;
    const timer = window.setTimeout(() => {
      const next = safePreviewFrame + 1;
      if (next >= previewDuration) {
        if (selectedMotion.loop) {
          setMotionPreviewFrame(0);
        } else {
          setMotionPreviewFrame(previewDuration - 1);
          setMotionPreviewPlaying(false);
        }
      } else {
        setMotionPreviewFrame(next);
      }
    }, 1000 / MOTION_PREVIEW_FPS);
    return () => window.clearTimeout(timer);
  }, [motionPreviewPlaying, subTab, selectedMotion, safePreviewFrame, previewDuration]);

  const commitRig = (updater: (prev: RigProfile) => RigProfile, options?: CommitOptions): void => {
    update((prev) => (prev.rig ? { ...prev, rig: updater(prev.rig) } : prev), options);
  };

  const patchProfile = (updater: (prev: RigProfile) => RigProfile, fieldKey?: string): void => {
    commitRig(updater, fieldKey ? { key: `rig:${fieldKey}` } : undefined);
  };

  const handleDragStateChange = (dragging: boolean): void => {
    if (dragging) {
      dragKeyRef.current += 1;
      dragKeyActiveRef.current = `rig:drag:${dragKeyRef.current}`;
    } else {
      dragKeyActiveRef.current = null;
    }
  };

  const dragOptions = (): CommitOptions | undefined => {
    const key = dragKeyActiveRef.current;
    return key ? { key, windowMs: Number.POSITIVE_INFINITY } : undefined;
  };

  const dragBoneRest = (boneId: string, dx: number, dy: number): void => {
    commitRig(
      (prev) => ({
        ...prev,
        bones: prev.bones.map((bone) =>
          bone.boneId === boneId ? { ...bone, x: round2(bone.x + dx), y: round2(bone.y + dy) } : bone,
        ),
      }),
      dragOptions(),
    );
  };

  const dragLayerRest = (layerId: string, dx: number, dy: number): void => {
    commitRig(
      (prev) => ({
        ...prev,
        layers: prev.layers.map((layer) =>
          layer.layerId === layerId ? { ...layer, x: round2(layer.x + dx), y: round2(layer.y + dy) } : layer,
        ),
      }),
      dragOptions(),
    );
  };

  const dragPoseBone = (poseId: string, boneId: string, dx: number, dy: number): void => {
    commitRig(
      (prev) => ({
        ...prev,
        poses: prev.poses.map((pose) => {
          if (pose.poseId !== poseId) return pose;
          const baseBone = prev.bones.find((bone) => bone.boneId === boneId);
          if (!baseBone) return pose;
          const existing = pose.overrides.find((item) => item.boneId === boneId);
          const nextX = round2((existing?.x ?? baseBone.x) + dx);
          const nextY = round2((existing?.y ?? baseBone.y) + dy);
          if (existing) {
            return {
              ...pose,
              overrides: pose.overrides.map((item) =>
                item.boneId === boneId ? { ...item, x: nextX, y: nextY } : item,
              ),
            };
          }
          return { ...pose, overrides: [...pose.overrides, { boneId, x: nextX, y: nextY }] };
        }),
      }),
      dragOptions(),
    );
  };

  const runUpload = async (
    file: File,
    key: string,
    apply: (prev: CharacterAsset, uploaded: UploadedImage) => CharacterAsset,
    after?: () => void,
  ): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setHint(null);
    const uploaded = await uploadImage(file, apply);
    setBusy(null);
    if (uploaded && after) after();
  };

  // ─── 骨骼 ───
  const addBone = (): void => {
    const boneId = nextStableId('bone', profile.bones.map((bone) => bone.boneId));
    const bone: RigBone = {
      boneId,
      name: `骨骼 ${profile.bones.length + 1}`,
      parentId: null,
      x: Math.round(profile.base.width / 2),
      y: Math.round(profile.base.height),
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    };
    patchProfile((prev) => ({ ...prev, bones: [...prev.bones, bone] }));
    setSelectedBoneId(boneId);
    setHint(null);
  };

  /** 追加常用骨骼模板中缺失的骨骼（不覆盖已有骨骼）。 */
  const applyBoneTemplate = (): void => {
    const additions = buildRigBoneTemplate(profile.base, profile.bones);
    if (additions.length === 0) {
      setHint('常用骨骼模板（根 / 躯干 / 颈部 / 头 / 左右手臂 / 左右腿）中的骨骼已全部存在，无需重复添加。');
      return;
    }
    patchProfile((prev) => {
      const nextBones = buildRigBoneTemplate(prev.base, prev.bones);
      if (nextBones.length === 0) return prev;
      return { ...prev, bones: [...prev.bones, ...nextBones] };
    });
    const firstAdded = additions[0];
    if (firstAdded) setSelectedBoneId(firstAdded.boneId);
    setHint(null);
  };

  const patchBone = (boneId: string, updater: (bone: RigBone) => RigBone, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, bones: prev.bones.map((bone) => (bone.boneId === boneId ? updater(bone) : bone)) }),
      fieldKey ? `bone:${boneId}:${fieldKey}` : undefined,
    );
  };

  const requestDeleteBone = (bone: RigBone): void => {
    const refs: string[] = [];
    const layerCount = profile.layers.filter((layer) => layer.boneId === bone.boneId).length;
    if (layerCount > 0) refs.push(`${layerCount} 个图层`);
    const poseCount = profile.poses.filter((pose) => pose.overrides.some((item) => item.boneId === bone.boneId)).length;
    if (poseCount > 0) refs.push(`${poseCount} 个姿态覆盖`);
    const motionCount = profile.motions.filter((motion) =>
      motion.keyframes.some((frame) => frame.targetType === 'bone' && frame.targetId === bone.boneId),
    ).length;
    if (motionCount > 0) refs.push(`${motionCount} 个动作关键帧`);
    const childCount = profile.bones.filter((item) => item.parentId === bone.boneId).length;
    if (childCount > 0) refs.push(`${childCount} 个子骨骼`);
    if (refs.length > 0) {
      setHint(`无法删除骨骼「${bone.name}」：正被 ${refs.join('、')} 引用，请先解除引用。`);
      return;
    }
    setHint(null);
    setDeleteTarget({ kind: 'bone', id: bone.boneId, name: bone.name });
  };

  // ─── 图层 ───
  const addLayer = (file: File): void => {
    const layerId = nextStableId('layer', profile.layers.map((layer) => layer.layerId));
    void runUpload(
      file,
      'add-layer',
      (prev, uploaded) => {
        const rig = prev.rig;
        if (!rig) return prev;
        const layer: RigLayer = {
          layerId,
          name: `图层 ${rig.layers.length + 1}`,
          file: uploaded.path,
          width: uploaded.width,
          height: uploaded.height,
          x: Math.round(rig.base.width / 2),
          y: Math.round(rig.base.height / 2),
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          boneId: null,
          zIndex: rig.layers.reduce((max, item) => Math.max(max, item.zIndex), 0) + 1,
          visible: true,
          role: 'body',
          mouthSlot: null,
        };
        return { ...prev, rig: { ...rig, layers: [...rig.layers, layer] } };
      },
      () => setSelectedLayerId(layerId),
    );
  };

  const patchLayer = (layerId: string, updater: (layer: RigLayer) => RigLayer, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, layers: prev.layers.map((layer) => (layer.layerId === layerId ? updater(layer) : layer)) }),
      fieldKey ? `layer:${layerId}:${fieldKey}` : undefined,
    );
  };

  const requestDeleteLayer = (layer: RigLayer): void => {
    const motionCount = profile.motions.filter((motion) =>
      motion.keyframes.some((frame) => frame.targetType === 'layer' && frame.targetId === layer.layerId),
    ).length;
    if (motionCount > 0) {
      setHint(`无法删除图层「${layer.name}」：被 ${motionCount} 个动作的关键帧引用，请先调整关键帧。`);
      return;
    }
    setHint(null);
    setDeleteTarget({ kind: 'layer', id: layer.layerId, name: layer.name });
  };

  // ─── 骨骼姿态 ───
  const addRigPose = (): void => {
    const existingIds = [
      ...profile.poses.map((pose) => pose.poseId),
      ...profile.motions.flatMap((motion) => [motion.startPoseId, motion.endPoseId].filter((id): id is string => Boolean(id))),
    ];
    const poseId = nextStableId('rigpose', existingIds);
    const pose: RigPose = {
      poseId,
      name: `骨骼姿态 ${profile.poses.length + 1}`,
      categoryId: 'standing',
      description: '',
      enabled: true,
      sortOrder: profile.poses.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
      overrides: [],
      layerVisibility: {},
      semantics: [],
    };
    patchProfile((prev) => ({
      ...prev,
      poses: [...prev.poses, pose],
      defaultPoseId: prev.defaultPoseId ?? poseId,
    }));
    setSelectedPoseId(poseId);
    setHint(null);
  };

  const patchPose = (poseId: string, updater: (pose: RigPose) => RigPose, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, poses: prev.poses.map((pose) => (pose.poseId === poseId ? updater(pose) : pose)) }),
      fieldKey ? `pose:${poseId}:${fieldKey}` : undefined,
    );
  };

  const patchOverride = (
    poseId: string,
    boneId: string,
    updater: (override: RigPoseOverride) => RigPoseOverride,
    fieldKey?: string,
  ): void => {
    patchPose(
      poseId,
      (pose) => ({
        ...pose,
        overrides: pose.overrides.map((item) => (item.boneId === boneId ? updater(item) : item)),
      }),
      `override:${boneId}:${fieldKey ?? ''}`,
    );
  };

  const requestDeletePose = (pose: RigPose): void => {
    const refs: string[] = [];
    if (profile.defaultPoseId === pose.poseId) refs.push('默认姿态');
    for (const motion of profile.motions) {
      if (motion.startPoseId === pose.poseId) refs.push(`动作「${motion.name}」的起始姿态`);
      if (motion.endPoseId === pose.poseId) refs.push(`动作「${motion.name}」的结束姿态`);
    }
    for (const item of profile.adaptations) {
      if (item.poseId === pose.poseId) refs.push(`交互适配「${item.name}」`);
    }
    if (refs.length > 0) {
      setHint(`无法删除骨骼姿态「${pose.name}」：正被 ${refs.join('、')} 引用，请先解除引用。`);
      return;
    }
    setHint(null);
    setDeleteTarget({ kind: 'pose', id: pose.poseId, name: pose.name });
  };

  // ─── 骨骼动作 ───
  const addMotion = (): void => {
    const motionId = nextStableId('motion', profile.motions.map((motion) => motion.motionId));
    const motion: RigMotion = {
      motionId,
      name: `骨骼动作 ${profile.motions.length + 1}`,
      description: '',
      enabled: true,
      sortOrder: profile.motions.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
      durationFrames: 30,
      loop: false,
      startPoseId: null,
      endPoseId: null,
      keyframes: [],
      semantics: [],
    };
    patchProfile((prev) => ({ ...prev, motions: [...prev.motions, motion] }));
    setSelectedMotionId(motionId);
    setHint(null);
  };

  const patchMotion = (motionId: string, updater: (motion: RigMotion) => RigMotion, fieldKey?: string): void => {
    patchProfile(
      (prev) => ({ ...prev, motions: prev.motions.map((motion) => (motion.motionId === motionId ? updater(motion) : motion)) }),
      fieldKey ? `motion:${motionId}:${fieldKey}` : undefined,
    );
  };

  const patchKeyframe = (
    motionId: string,
    index: number,
    updater: (frame: RigMotionKeyframe) => RigMotionKeyframe,
    fieldKey?: string,
  ): void => {
    patchMotion(
      motionId,
      (motion) => ({
        ...motion,
        keyframes: motion.keyframes.map((frame, frameIndex) => (frameIndex === index ? updater(frame) : frame)),
      }),
      `kf:${index}:${fieldKey ?? ''}`,
    );
  };

  const addKeyframe = (motion: RigMotion): void => {
    const firstBone = profile.bones[0];
    const firstLayer = profile.layers[0];
    if (!firstBone && !firstLayer) {
      setHint('请先在「骨骼与图层」中添加骨骼或图层，再添加关键帧。');
      return;
    }
    const next: RigMotionKeyframe = firstBone
      ? { frame: 0, targetType: 'bone', targetId: firstBone.boneId, property: 'rotation', value: 0, easing: 'linear' }
      : { frame: 0, targetType: 'layer', targetId: firstLayer ? firstLayer.layerId : '', property: 'opacity', value: 1, easing: 'linear' };
    patchMotion(motion.motionId, (prev) => ({ ...prev, keyframes: [...prev.keyframes, next] }));
    setHint(null);
  };

  /** 同人物复制动作（PRD 6.2）：保留全部关键帧与姿态/语义引用，仅生成新 ID 与名称。 */
  const duplicateMotion = (motion: RigMotion): void => {
    const motionId = nextStableId('motion', profile.motions.map((item) => item.motionId));
    const copy: RigMotion = {
      ...motion,
      motionId,
      name: `${motion.name} 副本`.slice(0, 80),
      sortOrder: profile.motions.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
      keyframes: motion.keyframes.map((frame) => ({ ...frame })),
      semantics: [...motion.semantics],
    };
    patchProfile((prev) => ({ ...prev, motions: [...prev.motions, copy] }));
    setSelectedMotionId(motionId);
    setHint(null);
  };

  const togglePreviewPlay = (): void => {
    if (motionPreviewPlaying) {
      setMotionPreviewPlaying(false);
      return;
    }
    if (safePreviewFrame >= previewDuration - 1) setMotionPreviewFrame(0);
    setMotionPreviewPlaying(true);
  };

  // ─── 删除确认 ───
  const confirmDelete = (): void => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    if (target.kind === 'bone') {
      patchProfile((prev) => ({ ...prev, bones: prev.bones.filter((bone) => bone.boneId !== target.id) }));
    } else if (target.kind === 'layer') {
      patchProfile((prev) => ({
        ...prev,
        layers: prev.layers.filter((layer) => layer.layerId !== target.id),
        poses: prev.poses.map((pose) => {
          if (!(target.id in pose.layerVisibility)) return pose;
          const layerVisibility = { ...pose.layerVisibility };
          delete layerVisibility[target.id];
          return { ...pose, layerVisibility };
        }),
      }));
      if (selectedLayer?.layerId === target.id) setSelectedLayerId(null);
    } else if (target.kind === 'pose') {
      patchProfile((prev) => ({ ...prev, poses: prev.poses.filter((pose) => pose.poseId !== target.id) }));
      if (selectedPose?.poseId === target.id) setSelectedPoseId(null);
    } else {
      patchProfile((prev) => ({ ...prev, motions: prev.motions.filter((motion) => motion.motionId !== target.id) }));
      if (selectedMotion?.motionId === target.id) setSelectedMotionId(null);
    }
    if (target.kind === 'bone' && selectedBone?.boneId === target.id) setSelectedBoneId(null);
    setDeleteTarget(null);
  };

  const commitAdaptations = (
    updater: (prev: InteractionAdaptation[]) => InteractionAdaptation[],
    options?: CommitOptions,
  ): void => {
    patchProfile((prev) => ({ ...prev, adaptations: updater(prev.adaptations) }), options?.key);
  };

  const poseSelectOptions = [
    { value: '', label: '不指定' },
    ...profile.poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` })),
  ];

  const deleteLabels: Record<'bone' | 'layer' | 'pose' | 'motion', string> = {
    bone: '删除骨骼',
    layer: '删除图层',
    pose: '删除骨骼姿态',
    motion: '删除骨骼动作',
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-1 rounded border border-line p-0.5">
          {(
            [
              { id: 'structure', label: '骨骼与图层' },
              { id: 'poses', label: `姿态（${profile.poses.length}）` },
              { id: 'motions', label: `动作（${profile.motions.length}）` },
              { id: 'adaptations', label: `交互适配（${profile.adaptations.length}）` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id);
                setHint(null);
              }}
              className={`rounded px-3 py-1.5 text-xs ${subTab === tab.id ? 'bg-subtle text-ink' : 'text-muted hover:text-ink'}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <SelectField
          className="w-60"
          label="默认骨骼姿态"
          value={profile.defaultPoseId ?? ''}
          onChange={(value) => patchProfile((prev) => ({ ...prev, defaultPoseId: value === '' ? null : value }))}
          options={
            profile.defaultPoseId && !profile.poses.some((pose) => pose.poseId === profile.defaultPoseId)
              ? [{ value: profile.defaultPoseId, label: `（姿态不存在）${profile.defaultPoseId}` }, ...poseSelectOptions]
              : poseSelectOptions
          }
        />
        <p className="ml-auto max-w-[420px] text-[11px] leading-4 text-muted">
          骨骼与图层互不覆盖图片模式；运行时由人物实例的默认动画模式或时间轴上的动画 Clip 明确决定使用哪种模式。
        </p>
      </div>

      {hint && (
        <div className="shrink-0 px-4 pt-3">
          <ErrorBanner message={hint} onClose={() => setHint(null)} />
        </div>
      )}

      {rigIssues.length > 0 && (
        <div className="shrink-0 px-4 pt-3">
          <div role="alert" className="rounded border border-danger/50 bg-danger/10 px-3 py-2 text-xs leading-5 text-danger">
            <p className="font-medium">实时校验发现 {rigIssues.length} 个问题（循环依赖 / 无效绑定 / 缺失引用）：</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {rigIssues.map((issue, index) => (
                <li key={`${issue.code}:${issue.targetId ?? ''}:${index}`}>{issue.message}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {subTab === 'adaptations' && (
        <AdaptationsPanel
          adaptations={profile.adaptations}
          mode="rig"
          poseOptions={profile.poses.map((pose) => ({ value: pose.poseId, label: `${pose.name}（${pose.poseId}）` }))}
          sequenceOptions={[]}
          commit={commitAdaptations}
        />
      )}

      {subTab === 'structure' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <InspectorSection title="统一画布（rig.base）" description="接触点归一化与人物实例锚点都基于该逻辑画布；图层坐标以画布左上角为原点。">
            <div className="grid grid-cols-4 gap-3">
              <NumberField
                label="画布宽"
                value={profile.base.width}
                min={1}
                max={10000}
                onChange={(value) => patchProfile((prev) => ({ ...prev, base: { ...prev.base, width: value } }), 'base:width')}
              />
              <NumberField
                label="画布高"
                value={profile.base.height}
                min={1}
                max={10000}
                onChange={(value) => patchProfile((prev) => ({ ...prev, base: { ...prev.base, height: value } }), 'base:height')}
              />
              <NumberField
                label="锚点 X（px）"
                value={profile.base.anchorX}
                onChange={(value) => patchProfile((prev) => ({ ...prev, base: { ...prev.base, anchorX: value } }), 'base:anchorX')}
              />
              <NumberField
                label="锚点 Y（px）"
                value={profile.base.anchorY}
                onChange={(value) => patchProfile((prev) => ({ ...prev, base: { ...prev.base, anchorY: value } }), 'base:anchorY')}
              />
            </div>
          </InspectorSection>

          <InspectorSection
            title="画布预览（rest 状态）"
            description="图层按 zIndex / 顺序合成，骨骼显示关节点、方向与父子连线（虚线）；拖动画布中的骨骼或图层可调整位置，点击可切换选中。"
          >
            <RigCanvasPreview
              profile={profile}
              fileUrl={fileUrl}
              selectedBoneId={selectedBone?.boneId ?? null}
              selectedLayerId={selectedLayer?.layerId ?? null}
              onSelectBone={(id) => setSelectedBoneId(id)}
              onSelectLayer={(id) => setSelectedLayerId(id)}
              onDragBone={dragBoneRest}
              onDragLayer={dragLayerRest}
              onDragStateChange={handleDragStateChange}
            />
          </InspectorSection>

          <InspectorSection title={`骨骼（${profile.bones.length}）`} description="每根骨骼保存相对父骨骼（无父则为 rig 空间）的局部变换；姿态只保存对这些 rest 值的覆盖。">
            <div className="flex min-h-[160px] gap-4">
              <div className="w-[220px] shrink-0 overflow-y-auto rounded border border-line">
                <MasterList
                  title="骨骼列表"
                  right={
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={applyBoneTemplate}
                        title="补齐常用骨骼模板：根 / 躯干 / 颈部 / 头 / 左右上臂-前臂-手 / 左右大腿-小腿-脚"
                        className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                      >
                        + 模板
                      </button>
                      <button
                        type="button"
                        onClick={addBone}
                        className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                      >
                        + 添加骨骼
                      </button>
                    </span>
                  }
                  items={profile.bones.map((bone) => ({
                    id: bone.boneId,
                    label: bone.name,
                    sublabel: `${bone.boneId} · 父：${bone.parentId ?? '无'}`,
                  }))}
                  selectedId={selectedBone?.boneId ?? null}
                  onSelect={(id) => setSelectedBoneId(id)}
                  emptyText="还没有骨骼。"
                />
              </div>
              <div className="min-w-0 flex-1">
                {!selectedBone && <p className="text-xs text-muted">选择或添加一根骨骼。</p>}
                {selectedBone && (
                  <div className="space-y-3">
                    <div className="flex items-end justify-between gap-3">
                      <div>
                        <p className="text-xs text-ink">{selectedBone.name}</p>
                        <p className="text-[11px] text-muted">稳定 ID：{selectedBone.boneId}</p>
                      </div>
                      <Button
                        variant="ghost"
                        className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                        onClick={() => requestDeleteBone(selectedBone)}
                      >
                        删除骨骼
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <span className="field-label">名称</span>
                        <input
                          className="field-input"
                          value={selectedBone.name}
                          maxLength={80}
                          onChange={(event) =>
                            patchBone(selectedBone.boneId, (bone) => ({ ...bone, name: event.target.value }), 'name')
                          }
                        />
                      </div>
                      <SelectField
                        label="父骨骼"
                        value={selectedBone.parentId ?? ''}
                        onChange={(value) =>
                          patchBone(selectedBone.boneId, (bone) => ({ ...bone, parentId: value === '' ? null : value }))
                        }
                        options={(() => {
                          const subtree = collectSubtree(profile.bones, selectedBone.boneId);
                          const options = [
                            { value: '', label: '无父骨骼（rig 空间）' },
                            ...profile.bones
                              .filter((bone) => !subtree.has(bone.boneId))
                              .map((bone) => ({ value: bone.boneId, label: `${bone.name}（${bone.boneId}）` })),
                          ];
                          if (selectedBone.parentId && !options.some((option) => option.value === selectedBone.parentId)) {
                            options.push({ value: selectedBone.parentId, label: `（不存在）${selectedBone.parentId}` });
                          }
                          return options;
                        })()}
                      />
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      <NumberField
                        label="X"
                        value={selectedBone.x}
                        onChange={(value) => patchBone(selectedBone.boneId, (bone) => ({ ...bone, x: value }), 'x')}
                      />
                      <NumberField
                        label="Y"
                        value={selectedBone.y}
                        onChange={(value) => patchBone(selectedBone.boneId, (bone) => ({ ...bone, y: value }), 'y')}
                      />
                      <NumberField
                        label="旋转（度）"
                        value={selectedBone.rotation}
                        onChange={(value) => patchBone(selectedBone.boneId, (bone) => ({ ...bone, rotation: value }), 'rotation')}
                      />
                      <NumberField
                        label="缩放 X"
                        value={selectedBone.scaleX}
                        step={0.05}
                        onChange={(value) => patchBone(selectedBone.boneId, (bone) => ({ ...bone, scaleX: value }), 'scaleX')}
                      />
                      <NumberField
                        label="缩放 Y"
                        value={selectedBone.scaleY}
                        step={0.05}
                        onChange={(value) => patchBone(selectedBone.boneId, (bone) => ({ ...bone, scaleY: value }), 'scaleY')}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </InspectorSection>

          <InspectorSection title={`图层（${profile.layers.length}）`} description="图层坐标为图层中心点（rig 空间，rest 状态）；绑定骨骼后随骨骼变换，嘴型层按当前嘴型状态切换显示。">
            <div className="flex min-h-[200px] gap-4">
              <div className="w-[220px] shrink-0 overflow-y-auto rounded border border-line">
                <MasterList
                  title="图层列表"
                  right={
                    <FilePickButton
                      label="+ 添加图层"
                      disabled={busy !== null}
                      onPick={(file) => addLayer(file)}
                      title="选择图层图片后创建图层"
                    />
                  }
                  items={profile.layers.map((layer) => ({
                    id: layer.layerId,
                    label: layer.name,
                    sublabel: `${layer.layerId} · z${layer.zIndex} · ${layer.boneId ? `骨骼 ${layer.boneId}` : '未绑定骨骼'}`,
                    badge: layer.mouthSlot ? (
                      <span className="shrink-0 rounded border border-accent/50 px-1 text-[10px] text-accent">
                        {POSE_MOUTH_VARIANT_LABELS[layer.mouthSlot]}
                      </span>
                    ) : undefined,
                  }))}
                  selectedId={selectedLayer?.layerId ?? null}
                  onSelect={(id) => setSelectedLayerId(id)}
                  emptyText="还没有图层。点击「+ 添加图层」上传透明 PNG 部件。"
                />
              </div>
              <div className="min-w-0 flex-1">
                {!selectedLayer && <p className="text-xs text-muted">选择或添加一个图层。</p>}
                {selectedLayer && (
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="w-[150px] shrink-0">
                        <UploadSlot
                          title="图层图片"
                          size="sm"
                          src={fileUrl(selectedLayer.file)}
                          hint={selectedLayer.file}
                          busy={busy === `layer-file:${selectedLayer.layerId}`}
                          onPick={(file) =>
                            void runUpload(file, `layer-file:${selectedLayer.layerId}`, (prev, uploaded) => {
                              const rig = prev.rig;
                              if (!rig) return prev;
                              return {
                                ...prev,
                                rig: {
                                  ...rig,
                                  layers: rig.layers.map((layer) =>
                                    layer.layerId === selectedLayer.layerId
                                      ? { ...layer, file: uploaded.path, width: uploaded.width, height: uploaded.height }
                                      : layer,
                                  ),
                                },
                              };
                            })
                          }
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-3">
                        <div className="flex items-end justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-xs text-ink">{selectedLayer.name}</p>
                            <p className="text-[11px] text-muted">稳定 ID：{selectedLayer.layerId}</p>
                          </div>
                          <Button
                            variant="ghost"
                            className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                            onClick={() => requestDeleteLayer(selectedLayer)}
                          >
                            删除图层
                          </Button>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <span className="field-label">名称</span>
                            <input
                              className="field-input"
                              value={selectedLayer.name}
                              maxLength={80}
                              onChange={(event) =>
                                patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, name: event.target.value }), 'name')
                              }
                            />
                          </div>
                          <SelectField
                            label="绑定骨骼"
                            value={selectedLayer.boneId ?? ''}
                            onChange={(value) =>
                              patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, boneId: value === '' ? null : value }))
                            }
                            options={[
                              { value: '', label: '不绑定骨骼' },
                              ...profile.bones.map((bone) => ({ value: bone.boneId, label: `${bone.name}（${bone.boneId}）` })),
                              ...(selectedLayer.boneId && !profile.bones.some((bone) => bone.boneId === selectedLayer.boneId)
                                ? [{ value: selectedLayer.boneId, label: `（不存在）${selectedLayer.boneId}` }]
                                : []),
                            ]}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      <NumberField
                        label="中心 X"
                        value={selectedLayer.x}
                        onChange={(value) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, x: value }), 'x')}
                      />
                      <NumberField
                        label="中心 Y"
                        value={selectedLayer.y}
                        onChange={(value) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, y: value }), 'y')}
                      />
                      <NumberField
                        label="旋转（度）"
                        value={selectedLayer.rotation}
                        onChange={(value) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, rotation: value }), 'rotation')}
                      />
                      <NumberField
                        label="层级 zIndex"
                        value={selectedLayer.zIndex}
                        step={1}
                        onChange={(value) =>
                          patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, zIndex: Math.round(value) }))
                        }
                      />
                      <NumberField
                        label="缩放 X"
                        value={selectedLayer.scaleX}
                        step={0.05}
                        onChange={(value) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, scaleX: value }), 'scaleX')}
                      />
                      <NumberField
                        label="缩放 Y"
                        value={selectedLayer.scaleY}
                        step={0.05}
                        onChange={(value) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, scaleY: value }), 'scaleY')}
                      />
                      <NumberField
                        label="图片宽（px）"
                        value={selectedLayer.width}
                        min={1}
                        max={10000}
                        onChange={(value) =>
                          patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, width: Math.round(value) }), 'width')
                        }
                      />
                      <NumberField
                        label="图片高（px）"
                        value={selectedLayer.height}
                        min={1}
                        max={10000}
                        onChange={(value) =>
                          patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, height: Math.round(value) }), 'height')
                        }
                      />
                      <SelectField
                        label="图层角色"
                        value={selectedLayer.role}
                        onChange={(value) =>
                          patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, role: value as RigLayerRole }))
                        }
                        options={LAYER_ROLE_OPTIONS}
                      />
                      <SelectField
                        label="嘴型槽位"
                        value={selectedLayer.mouthSlot ?? ''}
                        onChange={(value) =>
                          patchLayer(selectedLayer.layerId, (layer) => ({
                            ...layer,
                            mouthSlot: value === '' ? null : (value as PoseMouthVariant),
                          }))
                        }
                        options={MOUTH_SLOT_OPTIONS}
                      />
                    </div>
                    <CheckboxField
                      label="默认显示该图层（rest 状态）"
                      checked={selectedLayer.visible}
                      onChange={(checked) => patchLayer(selectedLayer.layerId, (layer) => ({ ...layer, visible: checked }))}
                    />
                  </div>
                )}
              </div>
            </div>
          </InspectorSection>
        </div>
      )}

      {subTab === 'poses' && (
        <div className="flex min-h-0 flex-1">
          <div className="w-[236px] shrink-0 overflow-y-auto border-r border-line">
            <MasterList
              title={`骨骼姿态（${profile.poses.length}）`}
              right={
                <button
                  type="button"
                  onClick={addRigPose}
                  className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                >
                  + 添加姿态
                </button>
              }
              items={profile.poses.map((pose) => ({
                id: pose.poseId,
                label: pose.name,
                sublabel: `${pose.poseId} · 覆盖 ${pose.overrides.length} 根骨骼`,
                badge: <DisabledBadge disabled={!pose.enabled} />,
              }))}
              selectedId={selectedPose?.poseId ?? null}
              onSelect={(id) => setSelectedPoseId(id)}
              emptyText="还没有骨骼姿态。"
            />
          </div>
          <div className="min-w-0 flex-1 overflow-y-auto">
            {!selectedPose && (
              <div className="px-6 py-8 text-xs leading-6 text-muted">
                <p className="text-sm text-ink">选择或新建一个骨骼姿态</p>
                <p className="mt-2">骨骼姿态只保存相对骨骼 rest 的局部变换覆盖与图层显隐；未覆盖的属性继承骨骼 rest 值。</p>
              </div>
            )}
            {selectedPose && (
              <div>
                <InspectorSection
                  title="姿态预览"
                  description="按当前骨骼姿态与图层显隐合成；直接拖动画布中的骨骼可修改该姿态的 X/Y 覆盖（未覆盖的骨骼会创建覆盖项），点击骨骼切换选中。"
                >
                  <RigCanvasPreview
                    profile={profile}
                    fileUrl={fileUrl}
                    pose={selectedPose}
                    selectedBoneId={selectedBone?.boneId ?? null}
                    onSelectBone={(id) => setSelectedBoneId(id)}
                    onDragBone={(boneId, dx, dy) => dragPoseBone(selectedPose.poseId, boneId, dx, dy)}
                    onDragStateChange={handleDragStateChange}
                  />
                </InspectorSection>

                <InspectorSection
                  title="骨骼姿态信息"
                  right={
                    <Button
                      variant="ghost"
                      className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                      onClick={() => requestDeletePose(selectedPose)}
                    >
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
                    <SelectField
                      label="姿态类别"
                      value={selectedPose.categoryId}
                      onChange={(value) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, categoryId: value }))}
                      options={
                        CATEGORY_OPTIONS.some((option) => option.value === selectedPose.categoryId)
                          ? CATEGORY_OPTIONS
                          : [{ value: selectedPose.categoryId, label: `${selectedPose.categoryId}（自定义）` }, ...CATEGORY_OPTIONS]
                      }
                    />
                    <NumberField
                      label="排序号"
                      value={selectedPose.sortOrder}
                      min={0}
                      max={10000}
                      onChange={(value) =>
                        patchPose(selectedPose.poseId, (pose) => ({ ...pose, sortOrder: Math.round(value) }))
                      }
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
                      label="启用该姿态"
                      checked={selectedPose.enabled}
                      onChange={(checked) => patchPose(selectedPose.poseId, (pose) => ({ ...pose, enabled: checked }))}
                    />
                    <p className="col-span-2 text-[11px] text-muted">稳定 ID：{selectedPose.poseId}</p>
                  </div>
                </InspectorSection>

                <InspectorSection
                  title={`骨骼覆盖（${selectedPose.overrides.length}）`}
                  description="留空的属性继承骨骼 rest 值；同一骨骼只保留一条覆盖。"
                  right={
                    <button
                      type="button"
                      disabled={profile.bones.length === 0 || selectedPose.overrides.length >= profile.bones.length}
                      onClick={() => {
                        const used = new Set(selectedPose.overrides.map((item) => item.boneId));
                        const candidate = profile.bones.find((bone) => !used.has(bone.boneId));
                        if (!candidate) {
                          setHint('所有骨骼都已有覆盖项。');
                          return;
                        }
                        patchPose(selectedPose.poseId, (pose) => ({
                          ...pose,
                          overrides: [...pose.overrides, { boneId: candidate.boneId }],
                        }));
                      }}
                      className="h-7 rounded border border-line px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      + 添加覆盖
                    </button>
                  }
                >
                  {selectedPose.overrides.length === 0 && (
                    <p className="text-xs text-muted">
                      {profile.bones.length === 0 ? '请先添加骨骼。' : '还没有覆盖项，当前姿态等同于骨骼 rest 状态。'}
                    </p>
                  )}
                  <div className="space-y-2">
                    {selectedPose.overrides.map((override) => {
                      const bone = profile.bones.find((item) => item.boneId === override.boneId);
                      return (
                        <div key={override.boneId} className="rounded border border-line bg-panel p-2.5">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <SelectField
                              className="min-w-0 flex-1"
                              value={override.boneId}
                              onChange={(value) => {
                                const clash = selectedPose.overrides.some((item) => item.boneId === value);
                                if (clash) {
                                  setHint(`骨骼「${value}」已有覆盖项，请直接编辑该行。`);
                                  return;
                                }
                                patchPose(selectedPose.poseId, (pose) => ({
                                  ...pose,
                                  overrides: pose.overrides.map((item) =>
                                    item.boneId === override.boneId ? { ...item, boneId: value } : item,
                                  ),
                                }));
                              }}
                              options={[
                                ...(bone
                                  ? []
                                  : [{ value: override.boneId, label: `（不存在）${override.boneId}` }]),
                                ...profile.bones.map((item) => ({ value: item.boneId, label: `${item.name}（${item.boneId}）` })),
                              ]}
                            />
                            <button
                              type="button"
                              className="mt-1 h-8 shrink-0 rounded border border-line px-2 text-[11px] text-danger hover:border-danger"
                              onClick={() =>
                                patchPose(selectedPose.poseId, (pose) => ({
                                  ...pose,
                                  overrides: pose.overrides.filter((item) => item.boneId !== override.boneId),
                                }))
                              }
                            >
                              移除覆盖
                            </button>
                          </div>
                          <div className="grid grid-cols-5 gap-2">
                            <OptionalNumberField
                              label="X"
                              value={override.x}
                              onChange={(value) =>
                                patchOverride(selectedPose.poseId, override.boneId, (item) => ({ ...item, x: value }), 'x')
                              }
                            />
                            <OptionalNumberField
                              label="Y"
                              value={override.y}
                              onChange={(value) =>
                                patchOverride(selectedPose.poseId, override.boneId, (item) => ({ ...item, y: value }), 'y')
                              }
                            />
                            <OptionalNumberField
                              label="旋转"
                              value={override.rotation}
                              onChange={(value) =>
                                patchOverride(selectedPose.poseId, override.boneId, (item) => ({ ...item, rotation: value }), 'rot')
                              }
                            />
                            <OptionalNumberField
                              label="缩放 X"
                              value={override.scaleX}
                              step={0.05}
                              onChange={(value) =>
                                patchOverride(selectedPose.poseId, override.boneId, (item) => ({ ...item, scaleX: value }), 'sx')
                              }
                            />
                            <OptionalNumberField
                              label="缩放 Y"
                              value={override.scaleY}
                              step={0.05}
                              onChange={(value) =>
                                patchOverride(selectedPose.poseId, override.boneId, (item) => ({ ...item, scaleY: value }), 'sy')
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </InspectorSection>

                <InspectorSection
                  title="图层显隐"
                  description="默认继承每个图层的「默认显示」设置；勾选或取消表示该姿态下强制显示/隐藏。"
                  right={
                    <button
                      type="button"
                      disabled={Object.keys(selectedPose.layerVisibility).length === 0}
                      onClick={() => patchPose(selectedPose.poseId, (pose) => ({ ...pose, layerVisibility: {} }))}
                      className="h-7 rounded border border-line px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      重置为默认
                    </button>
                  }
                >
                  {profile.layers.length === 0 && <p className="text-xs text-muted">还没有图层。</p>}
                  <div className="grid grid-cols-2 gap-1.5 xl:grid-cols-3">
                    {profile.layers.map((layer) => (
                      <CheckboxField
                        key={layer.layerId}
                        label={`${layer.name}（${layer.layerId}）${skinLabel(layer.mouthSlot)}`}
                        checked={selectedPose.layerVisibility[layer.layerId] ?? layer.visible}
                        onChange={(checked) =>
                          patchPose(selectedPose.poseId, (pose) => ({
                            ...pose,
                            layerVisibility: { ...pose.layerVisibility, [layer.layerId]: checked },
                          }))
                        }
                      />
                    ))}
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
          </div>
        </div>
      )}

      {subTab === 'motions' && (
        <div className="flex min-h-0 flex-1">
          <div className="w-[236px] shrink-0 overflow-y-auto border-r border-line">
            <MasterList
              title={`骨骼动作（${profile.motions.length}）`}
              right={
                <button
                  type="button"
                  onClick={addMotion}
                  className="h-6 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                >
                  + 添加动作
                </button>
              }
              items={profile.motions.map((motion) => ({
                id: motion.motionId,
                label: motion.name,
                sublabel: `${motion.motionId} · ${motion.durationFrames} 帧 · ${motion.keyframes.length} 关键帧`,
                badge: <DisabledBadge disabled={!motion.enabled} />,
              }))}
              selectedId={selectedMotion?.motionId ?? null}
              onSelect={(id) => setSelectedMotionId(id)}
              emptyText="还没有骨骼动作。"
            />
          </div>
          <div className="min-w-0 flex-1 overflow-y-auto">
            {!selectedMotion && (
              <div className="px-6 py-8 text-xs leading-6 text-muted">
                <p className="text-sm text-ink">选择或新建一个骨骼动作</p>
                <p className="mt-2">骨骼动作从起始姿态出发，对骨骼/图层属性打关键帧；按绝对帧求值，播放速度由时间轴上的 Clip 决定。</p>
              </div>
            )}
            {selectedMotion && (
              <div>
                <InspectorSection
                  title="动作预览"
                  description="按当前动作的关键帧采样值与默认骨骼姿态预览（与运行时求值一致）；拖动骨骼仅用于观察效果，不修改关键帧。"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end gap-3">
                      <Button variant="primary" className="h-8 px-3 text-xs" onClick={togglePreviewPlay}>
                        {motionPreviewPlaying ? '暂停' : '播放预览'}
                      </Button>
                      <Button
                        variant="secondary"
                        className="h-8 px-3 text-xs"
                        onClick={() => {
                          setMotionPreviewPlaying(false);
                          setMotionPreviewFrame(0);
                        }}
                      >
                        回到首帧
                      </Button>
                      <Button
                        variant="ghost"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => {
                          setMotionPreviewPlaying(false);
                          setMotionPreviewFrame(previewDuration - 1);
                        }}
                      >
                        到末帧
                      </Button>
                      <NumberField
                        className="w-24"
                        label="预览帧"
                        value={safePreviewFrame}
                        min={0}
                        max={previewDuration - 1}
                        onChange={(value) => {
                          setMotionPreviewPlaying(false);
                          setMotionPreviewFrame(Math.min(Math.max(0, Math.round(value)), previewDuration - 1));
                        }}
                      />
                      <span className="mb-2 text-[11px] text-muted">
                        第 {safePreviewFrame + 1}/{previewDuration} 帧 · {(safePreviewFrame / MOTION_PREVIEW_FPS).toFixed(2)}s /{' '}
                        {(previewDuration / MOTION_PREVIEW_FPS).toFixed(2)}s · {selectedMotion.loop ? '循环' : '播放一次'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={previewDuration - 1}
                      step={1}
                      value={safePreviewFrame}
                      aria-label="动作预览帧"
                      onChange={(event) => {
                        setMotionPreviewPlaying(false);
                        setMotionPreviewFrame(Number(event.target.value));
                      }}
                      className="w-full accent-[color:var(--color-accent)]"
                    />
                    <RigCanvasPreview
                      profile={profile}
                      fileUrl={fileUrl}
                      pose={defaultPreviewPose}
                      motionValues={previewMotionValues}
                      selectedBoneId={selectedBone?.boneId ?? null}
                      onSelectBone={(id) => setSelectedBoneId(id)}
                    />
                    <p className="text-[11px] leading-4 text-muted">
                      预览姿态：{defaultPreviewPose ? `${defaultPreviewPose.name}（${defaultPreviewPose.poseId}）` : '无可用骨骼姿态（等同于 rest 状态）'}
                      ；预览帧率按 {MOTION_PREVIEW_FPS} FPS，仅用于检查动作节奏。
                    </p>
                  </div>
                </InspectorSection>

                <InspectorSection
                  title="骨骼动作信息"
                  right={
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => duplicateMotion(selectedMotion)}
                        title="在同一人物下复制该动作（保留全部关键帧与姿态/语义引用）"
                      >
                        复制动作
                      </Button>
                      <Button
                        variant="ghost"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => {
                          setHint(null);
                          setCopyMotionId(selectedMotion.motionId);
                        }}
                        title="复制到其他人物：检查骨骼/图层映射与兼容性后才能保存"
                      >
                        复制到其他人物…
                      </Button>
                      <Button
                        variant="ghost"
                        className="h-8 px-2.5 text-xs text-danger hover:bg-danger/10"
                        onClick={() => setDeleteTarget({ kind: 'motion', id: selectedMotion.motionId, name: selectedMotion.name })}
                      >
                        删除动作
                      </Button>
                    </div>
                  }
                >
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <span className="field-label">名称</span>
                      <input
                        className="field-input"
                        value={selectedMotion.name}
                        maxLength={80}
                        onChange={(event) =>
                          patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, name: event.target.value }), 'name')
                        }
                      />
                    </div>
                    <NumberField
                      label="时长（帧）"
                      value={selectedMotion.durationFrames}
                      min={1}
                      max={10000}
                      onChange={(value) =>
                        patchMotion(selectedMotion.motionId, (motion) => ({
                          ...motion,
                          durationFrames: Math.max(1, Math.round(value)),
                        }))
                      }
                    />
                    <NumberField
                      label="排序号"
                      value={selectedMotion.sortOrder}
                      min={0}
                      max={10000}
                      onChange={(value) =>
                        patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, sortOrder: Math.round(value) }))
                      }
                    />
                    <SelectField
                      label="起始姿态（startPoseId）"
                      value={selectedMotion.startPoseId ?? ''}
                      onChange={(value) =>
                        patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, startPoseId: value === '' ? null : value }))
                      }
                      options={
                        selectedMotion.startPoseId && !profile.poses.some((pose) => pose.poseId === selectedMotion.startPoseId)
                          ? [{ value: selectedMotion.startPoseId, label: `（姿态不存在）${selectedMotion.startPoseId}` }, ...poseSelectOptions]
                          : poseSelectOptions
                      }
                    />
                    <SelectField
                      label="结束姿态（endPoseId）"
                      value={selectedMotion.endPoseId ?? ''}
                      onChange={(value) =>
                        patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, endPoseId: value === '' ? null : value }))
                      }
                      options={
                        selectedMotion.endPoseId && !profile.poses.some((pose) => pose.poseId === selectedMotion.endPoseId)
                          ? [{ value: selectedMotion.endPoseId, label: `（姿态不存在）${selectedMotion.endPoseId}` }, ...poseSelectOptions]
                          : poseSelectOptions
                      }
                    />
                    <div className="col-span-2">
                      <span className="field-label">说明</span>
                      <textarea
                        className="field-input min-h-[56px]"
                        value={selectedMotion.description}
                        maxLength={500}
                        onChange={(event) =>
                          patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, description: event.target.value }), 'description')
                        }
                      />
                    </div>
                    <CheckboxField
                      label="循环播放（loop）"
                      checked={selectedMotion.loop}
                      onChange={(checked) => patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, loop: checked }))}
                    />
                    <CheckboxField
                      label="启用该动作"
                      checked={selectedMotion.enabled}
                      onChange={(checked) => patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, enabled: checked }))}
                    />
                    <p className="col-span-2 text-[11px] text-muted">稳定 ID：{selectedMotion.motionId}</p>
                  </div>
                </InspectorSection>

                <InspectorSection
                  title={`关键帧（${selectedMotion.keyframes.length}）`}
                  description="骨骼没有 opacity 通道；关键帧按帧号求值，超过时长的关键帧不会生效。"
                  right={
                    <button
                      type="button"
                      onClick={() => addKeyframe(selectedMotion)}
                      className="h-7 rounded border border-line px-2 text-[11px] text-ink hover:border-accent"
                    >
                      + 添加关键帧
                    </button>
                  }
                >
                  {selectedMotion.keyframes.length === 0 && (
                    <p className="text-xs text-muted">还没有关键帧，动作将保持起始姿态 / 默认姿态。</p>
                  )}
                  <div className="space-y-2">
                    {selectedMotion.keyframes.map((frame, index) => {
                      const propertyOptions = (frame.targetType === 'bone' ? BONE_PROPERTIES : LAYER_PROPERTIES).map((value) => ({
                        value,
                        label: MOTION_PROPERTY_LABELS[value],
                      }));
                      const targetOptions =
                        frame.targetType === 'bone'
                          ? profile.bones.map((bone) => ({ value: bone.boneId, label: `${bone.name}（${bone.boneId}）` }))
                          : profile.layers.map((layer) => ({ value: layer.layerId, label: `${layer.name}（${layer.layerId}）` }));
                      const targetExists = targetOptions.some((option) => option.value === frame.targetId);
                      return (
                        <div key={index} className="grid grid-cols-[70px_90px_1fr_110px_84px_100px_auto] items-end gap-2 rounded border border-line bg-panel p-2">
                          <NumberField
                            label="帧"
                            value={frame.frame}
                            min={0}
                            max={100000}
                            onChange={(value) =>
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({ ...item, frame: Math.round(value) }), 'frame')
                            }
                          />
                          <SelectField
                            label="目标类型"
                            value={frame.targetType}
                            onChange={(value) => {
                              const nextType = value as 'bone' | 'layer';
                              const candidates = nextType === 'bone' ? profile.bones : profile.layers;
                              const first = candidates[0];
                              if (!first) {
                                setHint(nextType === 'bone' ? '还没有骨骼，无法将关键帧目标改为骨骼。' : '还没有图层，无法将关键帧目标改为图层。');
                                return;
                              }
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({
                                ...item,
                                targetType: nextType,
                                targetId: nextType === 'bone' ? (first as RigBone).boneId : (first as RigLayer).layerId,
                                property: nextType === 'bone' && item.property === 'opacity' ? 'x' : item.property,
                              }));
                            }}
                            options={[
                              { value: 'bone', label: '骨骼' },
                              { value: 'layer', label: '图层' },
                            ]}
                          />
                          <SelectField
                            label="目标"
                            value={targetExists ? frame.targetId : ''}
                            onChange={(value) =>
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({ ...item, targetId: value }))
                            }
                            options={[
                              ...(targetExists ? [] : [{ value: '', label: `（不存在）${frame.targetId}` }]),
                              ...targetOptions,
                            ]}
                          />
                          <SelectField
                            label="属性"
                            value={frame.property}
                            onChange={(value) =>
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({
                                ...item,
                                property: value as MotionProperty,
                              }))
                            }
                            options={propertyOptions}
                          />
                          <NumberField
                            label="值"
                            value={frame.value}
                            step={0.1}
                            onChange={(value) =>
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({ ...item, value }), 'value')
                            }
                          />
                          <SelectField
                            label="缓动"
                            value={frame.easing}
                            onChange={(value) =>
                              patchKeyframe(selectedMotion.motionId, index, (item) => ({
                                ...item,
                                easing: value as MotionEasing,
                              }))
                            }
                            options={EASING_OPTIONS}
                          />
                          <button
                            type="button"
                            className="h-9 rounded border border-line px-2 text-[11px] text-danger hover:border-danger"
                            onClick={() =>
                              patchMotion(selectedMotion.motionId, (motion) => ({
                                ...motion,
                                keyframes: motion.keyframes.filter((_, frameIndex) => frameIndex !== index),
                              }))
                            }
                          >
                            删除
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </InspectorSection>

                <InspectorSection title="语义动作">
                  <SemanticsPicker
                    value={selectedMotion.semantics}
                    onChange={(next: SemanticAction[]) =>
                      patchMotion(selectedMotion.motionId, (motion) => ({ ...motion, semantics: next }))
                    }
                  />
                </InspectorSection>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? deleteLabels[deleteTarget.kind] : '删除'}
        danger
        confirmLabel="确认删除"
        message={`确定删除「${deleteTarget?.name ?? ''}」吗？`}
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />

      <CopyMotionDialog
        open={copyMotionId !== null && copyMotion !== null}
        sourceAssetId={assetId}
        sourceAssetName={doc.name}
        motion={copyMotion}
        onClose={() => setCopyMotionId(null)}
      />
    </div>
  );
}

export default function RigProfileEditor(props: RigProfileEditorProps) {
  const { doc, update } = props;
  if (!doc.rig) {
    return (
      <div className="px-6 py-8">
        <p className="text-sm text-ink">该人物还没有骨骼模式配置。</p>
        <p className="mt-1 text-xs text-muted">初始化后会得到默认画布（600×1000）与根/躯干/头部三根骨骼，可继续添加图层、姿态与动作。</p>
        <Button className="mt-4" variant="primary" onClick={() => update((prev) => ({ ...prev, rig: createDefaultRigProfile() }))}>
          初始化骨骼模式
        </Button>
      </div>
    );
  }
  return <RigProfileEditorInner {...props} profile={doc.rig} />;
}
