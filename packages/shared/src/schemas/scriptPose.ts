import { z } from 'zod';
import {
  characterPoseConfigSchema,
  normalizePoseId,
  poseIdSchema,
  type CharacterPoseConfig,
} from './characterPose';
import { poseConfigOf, type CharacterEditorDescriptor } from './characterEditor';
import { poseSelectorStateOf } from './poseSelector';
import type { Posture } from '../constants';

/**
 * V1.2.1 阶段七：剧本姿态解析契约（PRD 6.5.9 / 专项验收 10、12）。
 *
 * 剧本语法仍是 `角色名（姿态）：对白内容`，但姿态字段可以是：
 * - 姿态显示名称（如「自然站立」「蹲下观察」）；
 * - 稳定 ID（如 standing、custom_pose_001）；
 * - 旧剧本别名（站着/站立/坐着/坐姿），由 normalizePoseId 确定性映射。
 *
 * 匹配只按「当前项目人物的真实姿态配置」精确进行：不调用 LLM、不模糊猜测、
 * 不自动改写名称；匹配失败必须返回可读错误与该人物的可用姿态列表，
 * 绝不静默回退到站立。显示名称与稳定 ID 解耦，重命名姿态不破坏引用。
 */

export const SCRIPT_POSE_STATUSES = ['available', 'disabled', 'missing'] as const;
export const scriptPoseStatusSchema = z.enum(SCRIPT_POSE_STATUSES);
export type ScriptPoseStatus = (typeof SCRIPT_POSE_STATUSES)[number];

export const scriptPoseOptionSchema = z.object({
  poseId: poseIdSchema,
  name: z.string().min(1).max(80),
  status: scriptPoseStatusSchema,
  reason: z.string().nullable(),
  isDefault: z.boolean(),
});
export type ScriptPoseOption = z.infer<typeof scriptPoseOptionSchema>;

/** 角色名 → 该人物素材的真实姿态配置与可选姿态列表。 */
export const scriptPoseCatalogEntrySchema = z.object({
  assetId: z.string().min(1).max(80),
  config: characterPoseConfigSchema,
  options: z.array(scriptPoseOptionSchema),
});
export type ScriptPoseCatalogEntry = z.infer<typeof scriptPoseCatalogEntrySchema>;

/** 剧本解析注入的姿态目录；键为剧本中的角色显示名称。 */
export const scriptPoseCatalogSchema = z.record(z.string().min(1), scriptPoseCatalogEntrySchema);
export type ScriptPoseCatalog = z.infer<typeof scriptPoseCatalogSchema>;

/** 解析响应附带的可写姿态提示，供剧本页展示，不参与解析决策。 */
export const scriptPoseOptionsSchema = z.record(z.string().min(1), z.array(scriptPoseOptionSchema));
export type ScriptPoseOptions = z.infer<typeof scriptPoseOptionsSchema>;

/**
 * 由真实人物描述符生成目录条目：姿态定义、素材可用性与禁用原因全部来自
 * 姿态选择器同一套计算（poseSelectorStateOf），避免解析与工作台判断不一致。
 */
export function scriptPoseCatalogEntryOf(descriptor: CharacterEditorDescriptor): ScriptPoseCatalogEntry {
  const config: CharacterPoseConfig = poseConfigOf(descriptor);
  const selector = poseSelectorStateOf(descriptor);
  return scriptPoseCatalogEntrySchema.parse({
    assetId: descriptor.id,
    config,
    options: selector.options.map((option) => ({
      poseId: option.poseId,
      name: option.name,
      status: option.status,
      reason: option.reason,
      isDefault: option.isDefault,
    })),
  });
}

/** 可用姿态：启用且素材齐备，才允许剧本指定或作为默认/继承候选。 */
export function scriptAvailablePoses(entry: ScriptPoseCatalogEntry): ScriptPoseOption[] {
  return entry.options.filter((option) => option.status === 'available');
}

export type ScriptPoseFailure = 'unknown' | 'disabled' | 'missing' | 'none_available';

export interface ScriptPoseResolution {
  ok: boolean;
  poseId: string | null;
  /** 失败原因，成功时为 null。 */
  failure: ScriptPoseFailure | null;
  /** 精确到行的可读错误文案，含可用姿态列表；成功时为 null。 */
  message: string | null;
}

/** 姿态列表文案：控制长度，避免超出 ParseError.message 的 300 字符上限。 */
export function poseOptionsHint(entry: ScriptPoseCatalogEntry, limit = 8): string {
  const available = scriptAvailablePoses(entry);
  if (available.length === 0) {
    const declared = entry.options.map((option) => `${option.name}（${option.poseId}）`).slice(0, limit);
    return `已声明姿态：${declared.join('、') || '无'}${entry.options.length > limit ? ` 等 ${entry.options.length} 个` : ''}，但均不可用`;
  }
  const shown = available.slice(0, limit).map((option) => `${option.name}（${option.poseId}）`);
  return `可用姿态：${shown.join('、')}${available.length > limit ? ` 等 ${available.length} 个` : ''}`;
}

function failureMessage(
  characterName: string,
  raw: string | null,
  failure: ScriptPoseFailure,
  entry: ScriptPoseCatalogEntry,
): string {
  const hint = poseOptionsHint(entry);
  if (failure === 'none_available') {
    return `角色「${characterName}」没有可用姿态，请先在人物素材编辑器中上传姿态素材；${hint}。`;
  }
  if (failure === 'unknown') {
    return `角色「${characterName}」不支持的姿态「${raw}」；请使用姿态名称或稳定 ID，${hint}，或省略括号继承上一次姿态。`;
  }
  const reason = failure === 'disabled' ? '已停用，请先在人物姿态管理中启用' : '素材缺失，请先补齐素材';
  return `角色「${characterName}」的姿态「${raw}」${reason}；${hint}。`;
}

/**
 * 精确匹配剧本姿态字段：稳定 ID 优先，其次显示名称，最后旧别名。
 * 已声明但停用 / 素材缺失的姿态同样报错，防止剧本引用悬空 poseId。
 */
export function resolveScriptPose(raw: string, characterName: string, entry: ScriptPoseCatalogEntry): ScriptPoseResolution {
  const label = raw.trim();
  const poseId = normalizePoseId(label, entry.config);
  if (!poseId) {
    return { ok: false, poseId: null, failure: 'unknown', message: failureMessage(characterName, label, 'unknown', entry) };
  }
  const option = entry.options.find((item) => item.poseId === poseId);
  if (!option || option.status !== 'available') {
    const failure: ScriptPoseFailure = option?.status === 'disabled' ? 'disabled' : 'missing';
    return { ok: false, poseId, failure, message: failureMessage(characterName, label, failure, entry) };
  }
  return { ok: true, poseId, failure: null, message: null };
}

export type DefaultPoseSource = 'default' | 'first_available';

export interface DefaultPoseResolution {
  poseId: string | null;
  source: DefaultPoseSource | null;
  message: string | null;
}

/**
 * 角色首次出现且未指定姿态：优先人物配置的默认姿态，没有默认姿态时使用
 * 第一个可用姿态，并给出明确提示供解析预览显示（PRD 6.5.9）。
 */
export function defaultScriptPose(characterName: string, entry: ScriptPoseCatalogEntry): DefaultPoseResolution {
  const available = scriptAvailablePoses(entry);
  const configured = entry.config.defaultPoseId;
  const chosen = available.find((option) => option.poseId === configured) ?? available[0];
  if (!chosen) {
    return {
      poseId: null,
      source: null,
      message: failureMessage(characterName, null, 'none_available', entry),
    };
  }
  const source: DefaultPoseSource = chosen.poseId === configured ? 'default' : 'first_available';
  return {
    poseId: chosen.poseId,
    source,
    message:
      source === 'first_available'
        ? `角色「${characterName}」未配置默认姿态，已使用第一个可用姿态「${chosen.name}（${chosen.poseId}）」；可在人物姿态管理中设置默认姿态。`
        : null,
  };
}

/** V1.0 兼容投影：只有 sitting 姿态在旧渲染里呈现坐姿，其余都按站立兼容视图。 */
export function postureOfPoseId(poseId: string): Posture {
  return poseId === 'sitting' ? 'sitting' : 'standing';
}
