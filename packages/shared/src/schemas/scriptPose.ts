import { z } from 'zod';
import type { Posture } from '../constants';
import {
  DEFAULT_POSE_CATEGORIES,
  LEGACY_POSE_ALIASES,
  POSE_MOUTH_VARIANTS,
  findImagePose,
  type CharacterAsset,
  type ImagePose,
} from './characterAsset';

/**
 * 剧本姿态目录（确定性规则，不含 AI 猜测）。
 *
 * 解析器只依赖这里的纯函数与最小配置 Schema，不依赖素材库其它模块。
 * `scriptPoseCatalogEntryOf` 从新版 CharacterAsset 的图片模式构建目录；
 * `characterPoseConfigSchema` 保留为解析器需要的最小姿态配置契约。
 */

export const SCRIPT_POSE_STATUSES = ['available', 'disabled', 'missing'] as const;
export const scriptPoseStatusSchema = z.enum(SCRIPT_POSE_STATUSES);
export type ScriptPoseStatus = z.infer<typeof scriptPoseStatusSchema>;

export const scriptPoseOptionSchema = z.object({
  poseId: z.string().min(1),
  name: z.string().min(1),
  status: scriptPoseStatusSchema,
  reason: z.string().nullable(),
  isDefault: z.boolean(),
});
export type ScriptPoseOption = z.infer<typeof scriptPoseOptionSchema>;
export const scriptPoseOptionsSchema = z.record(z.string(), z.array(scriptPoseOptionSchema));
export type ScriptPoseOptions = Record<string, ScriptPoseOption[]>;

/** 解析器需要的最小姿态条目（旧称 characterPoseConfig，与稳定 poseId 对齐）。 */
export const characterPoseConfigSchema = z.object({
  categories: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })),
  poses: z.array(
    z.object({
      id: z.string().min(1).max(80),
      name: z.string().min(1).max(80),
      categoryId: z.string().min(1).max(40),
      description: z.string().default(''),
      enabled: z.boolean().default(true),
      sortOrder: z.number().int().nonnegative().default(0),
      anchor: z.object({ x: z.number(), y: z.number() }),
      anchorLabel: z.string().default('待校准'),
      defaultSize: z.object({ width: z.number(), height: z.number() }).optional(),
      assets: z.object({
        fullImage: z.string(),
        mouthImages: z.record(z.enum(POSE_MOUTH_VARIANTS), z.string()).optional(),
        layers: z.record(z.string(), z.string()).default({}),
      }),
    }),
  ),
  defaultPoseId: z.string().nullable(),
});
export type CharacterPoseConfig = z.infer<typeof characterPoseConfigSchema>;

export function createDefaultPoseCategories(): Array<{ id: string; label: string }> {
  return DEFAULT_POSE_CATEGORIES.map((item) => ({ ...item }));
}

export const scriptPoseCatalogEntrySchema = z.object({
  assetId: z.string().min(1),
  config: characterPoseConfigSchema,
  options: z.array(scriptPoseOptionSchema),
});
export type ScriptPoseCatalogEntry = z.infer<typeof scriptPoseCatalogEntrySchema>;
export const scriptPoseCatalogSchema = z.record(z.string(), scriptPoseCatalogEntrySchema);
export type ScriptPoseCatalog = Record<string, ScriptPoseCatalogEntry>;

const POSE_ALIAS_BY_LOWER_LABEL = new Map<string, string>(
  Object.entries(LEGACY_POSE_ALIASES).map(([alias, id]) => [alias.toLowerCase(), id]),
);

function legacyPoseIdOf(label: string): string | null {
  const trimmed = label.trim();
  return LEGACY_POSE_ALIASES[trimmed] ?? POSE_ALIAS_BY_LOWER_LABEL.get(trimmed.toLowerCase()) ?? null;
}

/** 旧别名/空白归一：站着 → standing 等（英文别名忽略大小写），其它保持原样（精确匹配，不做模糊匹配）。 */
export function normalizePoseId(label: string): string {
  return legacyPoseIdOf(label) ?? label.trim();
}

export function postureOfPoseId(poseId: string): Posture {
  return poseId === 'sitting' ? 'sitting' : 'standing';
}

/** 姿态在旧版 Posture 投影中的归类：仅坐姿类别呈现 sitting，其余呈现 standing。 */
function postureOfPose(pose: { id: string; categoryId: string }): Posture {
  return pose.id === 'sitting' || pose.categoryId === 'sitting' ? 'sitting' : 'standing';
}

export type ScriptPoseFailure = 'unknown' | 'disabled' | 'missing' | 'none_available';

export type ScriptPoseResolution =
  | { ok: true; poseId: string; poseName: string; posture: Posture; failure?: undefined; message?: undefined }
  | { ok: false; poseId: null; posture: null; failure: ScriptPoseFailure; message: string };

export type DefaultPoseSource = 'explicit' | 'configured' | 'first_available';

export interface DefaultPoseResolution {
  poseId: string | null;
  posture: Posture | null;
  source: DefaultPoseSource | null;
  message?: string;
}

function poseAvailable(pose: CharacterPoseConfig['poses'][number]): boolean {
  if (!pose.enabled) return false;
  return Boolean(pose.assets.fullImage || Object.values(pose.assets.layers).some(Boolean));
}

function poseProblem(pose: CharacterPoseConfig['poses'][number]): { status: ScriptPoseStatus; reason: string } {
  if (!pose.enabled) return { status: 'disabled', reason: '已停用' };
  if (!poseAvailable(pose)) return { status: 'missing', reason: '素材缺失' };
  return { status: 'available', reason: '' };
}

function availablePoseList(entry: ScriptPoseCatalogEntry): string {
  const list = entry.config.poses
    .filter(poseAvailable)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((pose) => `${pose.name}（${pose.id}）`);
  return list.join('、');
}

function comparePoseOrder(
  a: CharacterPoseConfig['poses'][number],
  b: CharacterPoseConfig['poses'][number],
): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 旧别名（站着/坐着/standing/sitting/ยืน/นั่ง 等）在当前人物没有同名 ID 时，
 * 映射到对应姿态类别（standing / sitting）里的姿态：优先默认姿态，其次第一个可用姿态。
 */
function poseByLegacyPosture(
  entry: ScriptPoseCatalogEntry,
  postureId: string,
): CharacterPoseConfig['poses'][number] | null {
  if (postureId !== 'standing' && postureId !== 'sitting') return null;
  const candidates = entry.config.poses
    .filter((item) => item.categoryId === postureId)
    .slice()
    .sort(comparePoseOrder);
  if (candidates.length === 0) return null;
  const preferredId = entry.config.defaultPoseId;
  return (
    candidates.find((item) => item.id === preferredId && poseAvailable(item)) ??
    candidates.find(poseAvailable) ??
    candidates.find((item) => item.id === preferredId) ??
    candidates[0] ??
    null
  );
}

/** 精确匹配：稳定 ID / 显示名称 / 旧别名归一后的 ID；旧姿态别名可回退到同类别姿态，不模糊、不猜测。 */
export function resolveScriptPose(
  rawLabel: string,
  characterName: string,
  entry: ScriptPoseCatalogEntry,
): ScriptPoseResolution {
  const label = rawLabel.trim();
  const normalized = normalizePoseId(label);
  const pose =
    entry.config.poses.find((item) => item.id === normalized) ??
    entry.config.poses.find((item) => item.id === label) ??
    entry.config.poses.find((item) => item.name === label) ??
    poseByLegacyPosture(entry, normalized);

  if (!pose) {
    const available = availablePoseList(entry);
    if (!available) {
      return {
        ok: false,
        poseId: null,
        posture: null,
        failure: 'none_available',
        message: `角色「${characterName}」没有可用姿态，无法解析姿态「${label}」。`,
      };
    }
    return {
      ok: false,
      poseId: null,
      posture: null,
      failure: 'unknown',
      message: `角色「${characterName}」不支持姿态「${label}」；可用姿态：${available}。`,
    };
  }

  const problem = poseProblem(pose);
  if (problem.status === 'disabled') {
    return {
      ok: false,
      poseId: null,
      posture: null,
      failure: 'disabled',
      message: `角色「${characterName}」的姿态「${pose.name}」已停用，请先启用或改用其它姿态。`,
    };
  }
  if (problem.status === 'missing') {
    return {
      ok: false,
      poseId: null,
      posture: null,
      failure: 'missing',
      message: `角色「${characterName}」的姿态「${pose.name}」素材缺失，请先补齐姿态图片。`,
    };
  }
  return { ok: true, poseId: pose.id, poseName: pose.name, posture: postureOfPose(pose) };
}

/** 省略姿态时的默认解析：显式默认姿态 → 第一个可用姿态（附 warning 文案）→ 报错。 */
export function defaultScriptPose(characterName: string, entry: ScriptPoseCatalogEntry): DefaultPoseResolution {
  const configured = entry.config.defaultPoseId
    ? entry.config.poses.find((pose) => pose.id === entry.config.defaultPoseId) ?? null
    : null;
  if (configured && poseAvailable(configured)) {
    return { poseId: configured.id, posture: postureOfPose(configured), source: 'configured' };
  }
  const first = entry.config.poses
    .filter(poseAvailable)
    .slice()
    .sort(comparePoseOrder)[0];
  if (first) {
    const prefix =
      configured || entry.config.defaultPoseId
        ? `角色「${characterName}」配置的默认姿态不可用，`
        : `角色「${characterName}」未配置默认姿态，`;
    return {
      poseId: first.id,
      posture: postureOfPose(first),
      source: 'first_available',
      message: `${prefix}已使用第一个可用姿态「${first.name}（${first.id}）」。`,
    };
  }
  return {
    poseId: null,
    posture: null,
    source: null,
    message: `角色「${characterName}」没有可用姿态，请先在人物素材中启用带图片的姿态。`,
  };
}

/** 解析预览提示：描述某个角色各姿态状态。 */
export function poseOptionsHint(options: readonly ScriptPoseOption[]): string {
  const available = options.filter((item) => item.status === 'available');
  if (available.length === 0) return '没有可用姿态';
  return `可用姿态：${available.map((item) => `${item.name}（${item.poseId}）`).join('、')}`;
}

/** 从新版人物素材（图片模式）构建剧本姿态目录条目；没有图片模式时返回空目录项。 */
export function scriptPoseCatalogEntryOf(asset: CharacterAsset): ScriptPoseCatalogEntry {
  const profile = asset.image;
  const poses = profile?.poses ?? [];
  const config: CharacterPoseConfig = {
    categories: profile?.categories?.length ? profile.categories : createDefaultPoseCategories(),
    poses: poses.map((pose) => ({
      id: pose.poseId,
      name: pose.name,
      categoryId: pose.categoryId,
      description: pose.description,
      enabled: pose.enabled,
      sortOrder: pose.sortOrder,
      anchor: { x: pose.anchorX, y: pose.anchorY },
      anchorLabel: pose.anchorLabel,
      defaultSize: { width: pose.width, height: pose.height },
      assets: { fullImage: pose.enabled && pose.image ? pose.image : '', layers: {} },
    })),
    defaultPoseId: profile?.defaultPoseId ?? null,
  };
  const options: ScriptPoseOption[] = poses.map((pose) => {
    const available = pose.enabled && Boolean(pose.image);
    return {
      poseId: pose.poseId,
      name: pose.name,
      status: !pose.enabled ? 'disabled' : available ? 'available' : 'missing',
      reason: !pose.enabled ? '已停用' : available ? null : '素材缺失',
      isDefault: config.defaultPoseId === pose.poseId,
    };
  });
  return scriptPoseCatalogEntrySchema.parse({ assetId: asset.assetId, config, options });
}

export function scriptPoseOptionsOf(catalog: ScriptPoseCatalog): ScriptPoseOptions {
  return Object.fromEntries(Object.entries(catalog).map(([name, entry]) => [name, entry.options]));
}

/** 姿态是否在图片模式中可用于渲染（存在且启用）。 */
export function availableImagePoses(asset: CharacterAsset): ImagePose[] {
  if (!asset.image) return [];
  return asset.image.poses.filter((pose) => pose.enabled && Boolean(findImagePose(asset.image, pose.poseId)?.image));
}
