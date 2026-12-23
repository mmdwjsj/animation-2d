import { useEffect, useMemo, useState } from 'react';
import {
  MOTION_PROPERTY_LABELS,
  characterAssetSchema,
  type AssetRecord,
  type CharacterAsset,
  type MotionProperty,
  type RigMotion,
  type RigProfile,
} from '@animation/shared';
import Button from '../../components/Button';
import Modal from '../../components/Modal';
import { ErrorBanner, Field, NoticeBanner } from '../../components/fields';
import { getErrorMessage, libraryApi } from '../../lib/api';
import {
  analyzeMotionTargets,
  motionTargetKey,
  remapMotionForRig,
  type MotionTargetMapping,
} from '../../lib/motionCopy';
import { nextStableId } from './common';

interface CopyMotionDialogProps {
  open: boolean;
  sourceAssetId: string;
  sourceAssetName: string;
  motion: RigMotion | null;
  onClose: () => void;
}

const REMOVE_VALUE = '__remove__';

function channelLabel(channel: string): string {
  return MOTION_PROPERTY_LABELS[channel as MotionProperty] ?? channel;
}

/**
 * 跨人物复制骨骼动作（PRD 6.3 / 16.2#6）：
 * 只保留目标人物存在的同类型同 ID 目标；其余轨道必须由用户显式映射或选择移除（绝不按名称自动映射），
 * 修复全部未处理目标与映射冲突后才允许写入目标人物的工作副本。
 */
export default function CopyMotionDialog({
  open,
  sourceAssetId,
  sourceAssetName,
  motion,
  onClose,
}: CopyMotionDialogProps) {
  const [assets, setAssets] = useState<AssetRecord[] | null>(null);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [assetsReloadToken, setAssetsReloadToken] = useState(0);
  const [targetId, setTargetId] = useState('');
  const [targetName, setTargetName] = useState('');
  const [targetRig, setTargetRig] = useState<RigProfile | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [newName, setNewName] = useState('');
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);

  // 打开或切换源动作时重置上下文
  useEffect(() => {
    if (!open) return;
    setTargetId('');
    setTargetName('');
    setTargetRig(null);
    setTargetError(null);
    setMapping({});
    setCopyError(null);
    setResultMessage(null);
    setCopying(false);
    setNewName(motion?.name ?? '');
  }, [open, motion?.motionId, sourceAssetId]);

  // 加载可选目标人物列表
  useEffect(() => {
    if (!open) return;
    let active = true;
    setAssets(null);
    setAssetsError(null);
    libraryApi
      .listAssets({ kind: 'character' })
      .then((records) => {
        if (!active) return;
        setAssets(records.filter((record) => record.assetId !== sourceAssetId));
      })
      .catch((cause) => {
        if (!active) return;
        setAssetsError(getErrorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [open, sourceAssetId, assetsReloadToken]);

  // 加载目标人物最新工作副本
  useEffect(() => {
    if (!open || !targetId) {
      setTargetRig(null);
      setTargetName('');
      setTargetError(null);
      setTargetLoading(false);
      return;
    }
    let active = true;
    setTargetRig(null);
    setTargetName('');
    setTargetError(null);
    setTargetLoading(true);
    setMapping({});
    setCopyError(null);
    setResultMessage(null);
    libraryApi
      .getAsset(targetId)
      .then((detail) => {
        if (!active) return;
        const parsed = characterAssetSchema.parse(detail.descriptor);
        setTargetName(detail.record.name);
        if (!parsed.rig) {
          setTargetError(`人物「${detail.record.name}」还没有骨骼模式配置，无法接收骨骼动作。请先在对方的人物编辑器中初始化骨骼模式。`);
          setTargetRig(null);
        } else {
          setTargetRig(parsed.rig);
        }
        setTargetLoading(false);
      })
      .catch((cause) => {
        if (!active) return;
        setTargetError(getErrorMessage(cause));
        setTargetLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, targetId]);

  const targetInfos = useMemo(
    () => (motion && targetRig ? analyzeMotionTargets(motion, { bones: targetRig.bones, layers: targetRig.layers }) : []),
    [motion, targetRig],
  );

  const explicitMapping = useMemo<MotionTargetMapping>(() => {
    const result: Record<string, string | null> = {};
    for (const info of targetInfos) {
      if (info.exactMatch) continue;
      if (!(info.key in mapping)) continue;
      result[info.key] = mapping[info.key] ?? null;
    }
    return result;
  }, [targetInfos, mapping]);

  const previewNewMotionId = useMemo(
    () => (targetRig ? nextStableId('motion', targetRig.motions.map((item) => item.motionId)) : ''),
    [targetRig],
  );
  const previewSortOrder = useMemo(
    () => (targetRig ? targetRig.motions.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1 : 1),
    [targetRig],
  );

  const remapResult = useMemo(() => {
    if (!open || !motion || !targetRig) return null;
    return remapMotionForRig({
      motion,
      targetRig,
      mapping: explicitMapping,
      newMotionId: previewNewMotionId,
      name: newName.trim() || undefined,
      sortOrder: previewSortOrder,
    });
  }, [open, motion, targetRig, explicitMapping, previewNewMotionId, newName, previewSortOrder]);

  const hasUnresolved = (remapResult?.unresolvedTargets.length ?? 0) > 0;
  const hasConflicts = (remapResult?.conflicts.length ?? 0) > 0;
  const trimmedName = newName.trim();
  const canCopy =
    motion !== null &&
    targetId !== '' &&
    targetRig !== null &&
    remapResult !== null &&
    !hasUnresolved &&
    !hasConflicts &&
    trimmedName.length > 0 &&
    trimmedName.length <= 80 &&
    !copying &&
    resultMessage === null;

  const handleCopy = async (): Promise<void> => {
    if (!motion || !targetId || !canCopy) return;
    setCopying(true);
    setCopyError(null);
    setResultMessage(null);
    try {
      // 写入前重新读取目标人物最新草稿，避免覆盖对方最新修改
      const latestDetail = await libraryApi.getAsset(targetId);
      const latestDoc = characterAssetSchema.parse(latestDetail.descriptor);
      if (!latestDoc.rig) {
        throw new Error('目标人物没有骨骼模式配置，无法接收骨骼动作。');
      }
      const newMotionId = nextStableId('motion', latestDoc.rig.motions.map((item) => item.motionId));
      const sortOrder = latestDoc.rig.motions.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1;
      const latestRemap = remapMotionForRig({
        motion,
        targetRig: latestDoc.rig,
        mapping: explicitMapping,
        newMotionId,
        name: trimmedName,
        sortOrder,
      });
      if (latestRemap.unresolvedTargets.length > 0 || latestRemap.conflicts.length > 0) {
        setTargetRig(latestDoc.rig);
        setTargetName(latestDetail.record.name);
        throw new Error('目标人物的骨骼或图层在复制过程中发生了变化，请重新确认映射后再复制。');
      }
      const nextDoc: CharacterAsset = {
        ...latestDoc,
        rig: { ...latestDoc.rig, motions: [...latestDoc.rig.motions, latestRemap.motion] },
      };
      const saved = await libraryApi.saveDescriptor(targetId, nextDoc);
      const removedCount = latestRemap.targets
        .filter((item) => item.status === 'removed')
        .reduce((sum, item) => sum + item.keyframeCount, 0);
      setResultMessage(
        `已复制为「${latestRemap.motion.name}」（${latestRemap.motion.motionId}，${latestRemap.motion.keyframes.length} 个关键帧${
          removedCount > 0 ? `，已按映射移除 ${removedCount} 个关键帧` : ''
        }）到人物「${saved.record.name}」的工作副本。对方需要检查并发布版本后才会生效。`,
      );
      setTargetRig(latestDoc.rig);
    } catch (cause) {
      setCopyError(getErrorMessage(cause));
    } finally {
      setCopying(false);
    }
  };

  const handleClose = (): void => {
    if (copying) return;
    onClose();
  };

  return (
    <Modal
      open={open}
      title="复制动作到其他人物"
      onClose={handleClose}
      closeOnOverlayClick={!copying}
      widthClass="w-[760px]"
      footer={
        resultMessage ? (
          <Button variant="primary" className="h-8 px-3 text-xs" onClick={handleClose}>
            完成
          </Button>
        ) : (
          <>
            <Button variant="ghost" className="h-8 px-3 text-xs" disabled={copying} onClick={handleClose}>
              取消
            </Button>
            <Button
              variant="primary"
              className="h-8 px-3 text-xs"
              loading={copying}
              disabled={!canCopy}
              onClick={() => void handleCopy()}
            >
              复制到该人物
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4 text-xs">
        {!motion && <p className="text-muted">请选择一个骨骼动作。</p>}
        {motion && (
          <>
            <div className="rounded border border-line bg-panel px-3 py-2 text-[11px] leading-5 text-muted">
              源动作：<span className="text-ink">{motion.name}</span>（{motion.motionId} · {motion.durationFrames} 帧 ·{' '}
              {motion.keyframes.length} 个关键帧），来自人物「{sourceAssetName}」。
              <br />
              复制规则：只自动保留目标人物中<strong className="text-ink">相同类型且相同 ID</strong> 的骨骼/图层；其余轨道必须逐条显式映射或移除，不会按名称猜测匹配。复制只写入目标人物的<b className="text-ink">工作副本</b>，不会自动发布。
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="目标人物">
                {assetsError ? (
                  <ErrorBanner message={assetsError} />
                ) : assets === null ? (
                  <p className="text-[11px] text-muted">正在加载人物素材列表…</p>
                ) : (
                  <select
                    className="field-input"
                    value={targetId}
                    disabled={copying}
                    onChange={(event) => setTargetId(event.target.value)}
                  >
                    <option value="">请选择目标人物…</option>
                    {assets.map((asset) => (
                      <option key={asset.assetId} value={asset.assetId}>
                        {asset.name}（{asset.assetId}）
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="复制后的动作名称（1..80 字符）">
                <input
                  className="field-input"
                  value={newName}
                  maxLength={80}
                  disabled={!targetRig || copying}
                  onChange={(event) => setNewName(event.target.value)}
                />
              </Field>
            </div>

            {assetsError && (
              <Button
                variant="secondary"
                className="h-7 px-2.5 text-[11px]"
                onClick={() => setAssetsReloadToken((value) => value + 1)}
              >
                重新加载人物列表
              </Button>
            )}
            {assets !== null && assets.length === 0 && (
              <NoticeBanner tone="info">还没有其他可选择的人物素材。请先在素材组中创建另一个人物。</NoticeBanner>
            )}

            {targetLoading && <p className="text-muted">正在读取目标人物骨骼配置…</p>}
            {targetError && <ErrorBanner message={targetError} />}

            {targetRig && motion && remapResult && (
              <>
                <div className="rounded border border-line bg-panel px-3 py-2 text-[11px] leading-5 text-muted">
                  目标人物：<span className="text-ink">{targetName}</span> · 骨骼 {targetRig.bones.length} 根 · 图层{' '}
                  {targetRig.layers.length} 个 · 姿态 {targetRig.poses.length} 个 · 现有动作 {targetRig.motions.length} 个。
                  {targetRig.bones.length === 0 && (
                    <span className="text-warning"> 目标人物没有任何骨骼，只能移除轨道或先补齐骨骼。</span>
                  )}
                </div>

                <div>
                  <p className="field-label">轨道映射（{targetInfos.length} 条）</p>
                  {targetInfos.length === 0 ? (
                    <p className="text-[11px] text-muted">该动作没有关键帧，复制后将得到一个空动作。</p>
                  ) : (
                    <div className="space-y-1.5">
                      {targetInfos.map((info) => {
                        const rawValue = mapping[info.key];
                        const selectValue =
                          rawValue === undefined ? '' : rawValue === null ? REMOVE_VALUE : rawValue;
                        const staleValue =
                          typeof rawValue === 'string' &&
                          !(info.targetType === 'bone'
                            ? targetRig.bones.some((bone) => bone.boneId === rawValue)
                            : targetRig.layers.some((layer) => layer.layerId === rawValue));
                        const decision = remapResult.targets.find((item) => item.key === info.key);
                        return (
                          <div
                            key={info.key}
                            className="grid grid-cols-[minmax(0,1fr)_260px] items-center gap-3 rounded border border-line bg-panel px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-ink">
                                {info.targetType === 'bone' ? '骨骼' : '图层'}「{info.targetId}」
                                <span className="ml-1 text-[11px] text-muted">
                                  · {info.keyframeCount} 关键帧 · 属性：{info.channels.map(channelLabel).join('、')}
                                </span>
                              </p>
                              <p className="mt-0.5 text-[11px] text-muted">
                                {info.exactMatch ? (
                                  <span className="text-success">目标存在同 ID 目标，直接保留</span>
                                ) : decision?.status === 'mapped' ? (
                                  <span className="text-accent">已显式映射到「{decision.mappedTo}」</span>
                                ) : decision?.status === 'removed' ? (
                                  <span className="text-warning">将移除该轨道的 {info.keyframeCount} 个关键帧</span>
                                ) : (
                                  <span className="text-danger">尚未处理：必须选择映射目标或明确移除</span>
                                )}
                              </p>
                            </div>
                            {info.exactMatch ? (
                              <span className="justify-self-end rounded border border-success/50 px-2 py-1 text-[11px] text-success">
                                同 ID 保留：{info.targetId}
                              </span>
                            ) : (
                              <select
                                className="field-input"
                                value={selectValue}
                                disabled={copying || resultMessage !== null}
                                aria-label={`${motionTargetKey(info.targetType, info.targetId)} 映射`}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setMapping((prev) => {
                                    const next = { ...prev };
                                    if (value === '') delete next[info.key];
                                    else if (value === REMOVE_VALUE) next[info.key] = null;
                                    else next[info.key] = value;
                                    return next;
                                  });
                                }}
                              >
                                <option value="">未处理（必须选择）</option>
                                <option value={REMOVE_VALUE}>
                                  不映射，移除该轨道（{info.keyframeCount} 个关键帧）
                                </option>
                                {staleValue && typeof rawValue === 'string' && (
                                  <option value={rawValue}>（目标中已不存在）{rawValue}</option>
                                )}
                                {info.targetType === 'bone'
                                  ? targetRig.bones.map((bone) => (
                                      <option key={bone.boneId} value={bone.boneId}>
                                        {bone.name || bone.boneId}（{bone.boneId}）
                                      </option>
                                    ))
                                  : targetRig.layers.map((layer) => (
                                      <option key={layer.layerId} value={layer.layerId}>
                                        {layer.name || layer.layerId}（{layer.layerId}）
                                      </option>
                                    ))}
                              </select>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {hasUnresolved && (
                  <div role="alert" className="rounded border border-danger/50 bg-danger/10 px-3 py-2 text-[11px] leading-5 text-danger">
                    还有 {remapResult.unresolvedTargets.length} 条轨道未处理或映射目标无效，逐一修复后才能保存：
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {remapResult.unresolvedTargets.map((item) => (
                        <li key={item.key}>
                          {item.targetType === 'bone' ? '骨骼' : '图层'}「{item.targetId}」（{item.keyframeCount} 个关键帧）
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {hasConflicts && (
                  <div role="alert" className="rounded border border-danger/50 bg-danger/10 px-3 py-2 text-[11px] leading-5 text-danger">
                    映射冲突：多个源轨道被映射到同一目标的同一属性通道，请调整映射或改为移除：
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {remapResult.conflicts.map((conflict) => (
                        <li key={`${conflict.targetType}:${conflict.targetId}`}>
                          {conflict.targetType === 'bone' ? '骨骼' : '图层'}「{conflict.targetId}」的通道：{conflict.channels.map(channelLabel).join('、')}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {remapResult.clearedPoseRefs.length > 0 && (
                  <NoticeBanner tone="warning">
                    目标人物不存在
                    {remapResult.clearedPoseRefs
                      .map((field) =>
                        field === 'startPoseId'
                          ? `起始姿态「${motion.startPoseId ?? ''}」`
                          : `结束姿态「${motion.endPoseId ?? ''}」`,
                      )
                      .join('、')}
                    ，复制后将清空对应的姿态引用（可在目标人物的动作中重新选择）。
                  </NoticeBanner>
                )}

                <div className="rounded border border-line bg-panel px-3 py-2 text-[11px] leading-5 text-muted">
                  将写入：动作 ID <span className="text-ink">{previewNewMotionId}</span> · 名称{' '}
                  <span className="text-ink">{trimmedName || '（必填）'}</span> · 排序号 {previewSortOrder} · 保留{' '}
                  {remapResult.motion.keyframes.length} / {motion.keyframes.length} 个关键帧 · 姿态引用：
                  {remapResult.motion.startPoseId ?? '无'} → {remapResult.motion.endPoseId ?? '无'}
                </div>

                {copyError && <ErrorBanner message={copyError} />}
                {resultMessage && <NoticeBanner tone="success">{resultMessage}</NoticeBanner>}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
