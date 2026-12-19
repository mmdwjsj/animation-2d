import type {
  Asset,
  AssetStatus,
  AudioAssetFile,
  CharacterAsset,
  DraftImpact,
  DraftMatch,
  Project,
  ProjectLanguage,
  RenderJob,
  RenderRequest,
  RenderScope,
  RenderValidation,
  ScriptDraft,
  ScriptFile,
  Settings,
  StageData,
  TtsGenerateResult,
  TtsDialogueSetting,
  TtsPlan,
  TtsProvider,
  AssetKind,
  AssetLibraryStatus,
  AssetRecord,
  AssetUsage,
  CharacterEditorDescriptor,
  CharacterEditorMode,
  CharacterEditorState,
  CharacterNode,
  SceneEditorDescriptor,
  SceneEditorState,
  PropEditorDescriptor,
  PropEditorState,
  PropFileTarget,
  PropSceneUsage,
  PropSyncResult,
  AssetImportConfirmRequest,
  ImportResult,
  ImportSession,
  AssetSourceType,
  AssetBackupInfo,
  BackupRestoreResult,
  ProjectInstance,
  ProjectInstanceUpdateRequest,
  ProjectResourceAddRequest,
  ProjectResourcesResponse,
  InstancePosePlacement,
  InstancePoseSelectorState,
  LibraryCharacterRender,
  PoseSelectorState,
  PoseAnchorUpdateRequest,
  PoseCategoryCreateRequest,
  PoseCopyRequest,
  PosePlacement,
  PoseSwitchPlacement,
  PoseCreateRequest,
  PoseDefaultRequest,
  PoseFullImageCopyRequest,
  PoseFullImageUploadRequest,
  PoseLayerCopyRequest,
  PoseLayerGeometryUpdateRequest,
  PoseLayerScope,
  PoseLayerUploadRequest,
  PoseManagerState,
  PoseMouthVariant,
  PoseMutationResponse,
  PoseRemoveResult,
  PoseReorderRequest,
  PoseUpdateRequest,
  PoseUsagesResponse,
  ScriptPoseOptions,
  AssetExportResult,
  AssetGroupSummary,
  AssetGroupImpact,
  AssetGroupMutationResult,
  ProjectAssetGroupsResponse,
  AssetGroupCreateRequest,
  AssetGroupUpdateRequest,
  AssetGroupMigrationReport,
} from '@animation/shared';

export interface ApiErrorPayload {
  code: string;
  message: string;
}

export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  if (error instanceof Error) return error.message;
  return '发生未知错误，请稍后重试。';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    // 无 body 的请求（GET / DELETE）不能带 JSON Content-Type，否则 Fastify 会以空 body 拒绝。
    response = await fetch(path, {
      ...init,
      ...(init?.body !== undefined
        ? { headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) } }
        : {}),
    });
  } catch {
    throw new ApiClientError('NETWORK_ERROR', '无法连接服务，请确认后端服务已启动。', 0);
  }

  if (!response.ok) {
    let message = '请求失败，请稍后重试。';
    let code = 'UNKNOWN_ERROR';
    try {
      const payload = (await response.json()) as { error?: ApiErrorPayload };
      if (payload.error?.message) message = payload.error.message;
      if (payload.error?.code) code = payload.error.code;
    } catch {
      // 非 JSON 错误响应使用通用提示
    }
    throw new ApiClientError(code, message, response.status);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const projectsApi = {
  list: async (): Promise<Project[]> => {
    const result = await request<{ data: Project[] }>('/api/projects');
    return result.data;
  },
  get: async (id: string): Promise<Project> => {
    const result = await request<{ data: Project }>(`/api/projects/${encodeURIComponent(id)}`);
    return result.data;
  },
  create: async (name: string, language?: ProjectLanguage): Promise<Project> => {
    const result = await request<{ data: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, ...(language ? { language } : {}) }),
    });
    return result.data;
  },
  save: async (project: Project): Promise<Project> => {
    const result = await request<{ data: Project }>(
      `/api/projects/${encodeURIComponent(project.id)}`,
      { method: 'PUT', body: JSON.stringify(project) },
    );
    return result.data;
  },
  remove: async (id: string): Promise<void> => {
    await request<void>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};

export const settingsApi = {
  get: async (): Promise<Settings> => {
    const result = await request<{ data: Settings }>('/api/settings');
    return result.data;
  },
};

/** 带 .svg 后缀，确保 PixiJS 按 SVG 解析纹理。 */
export function assetFileUrl(assetId: string): string {
  return `/api/assets/files/${encodeURIComponent(assetId)}.svg`;
}

/** 人物分层文件 URL：layerFile 已含 .svg，按段编码但保留路径分隔符。 */
export function characterLayerUrl(characterId: string, layerFile: string): string {
  const encoded = layerFile.split('/').map(encodeURIComponent).join('/');
  return `/api/assets/layers/${encodeURIComponent(characterId)}/${encoded}`;
}

export const assetsApi = {
  list: async (): Promise<Asset[]> => {
    const result = await request<{ data: Asset[] }>('/api/assets');
    return result.data;
  },
  status: async (): Promise<AssetStatus> => {
    const result = await request<{ data: AssetStatus }>('/api/assets/status');
    return result.data;
  },
};

export const charactersApi = {
  list: async (): Promise<CharacterAsset[]> => {
    const result = await request<{ data: CharacterAsset[] }>('/api/assets/characters');
    return result.data;
  },
};

export const stageApi = {
  get: async (projectId: string): Promise<StageData> => {
    const result = await request<{ data: StageData }>(
      `/api/projects/${encodeURIComponent(projectId)}/stage`,
    );
    return result.data;
  },
  save: async (stage: StageData): Promise<StageData> => {
    const result = await request<{ data: StageData }>(
      `/api/projects/${encodeURIComponent(stage.projectId)}/stage`,
      { method: 'PUT', body: JSON.stringify(stage) },
    );
    return result.data;
  },
};

/** 试听地址：assetId 已在服务端资产索引中登记，路径不暴露系统绝对路径。 */
export function audioFileUrl(projectId: string, assetId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/audio/${encodeURIComponent(assetId)}`;
}

/** 阶段 7 TTS 统一 Provider、影响预览、生成与音频资产。 */
export const ttsApi = {
  providers: async (): Promise<TtsProvider[]> => {
    const result = await request<{ data: { providers: TtsProvider[] } }>('/api/tts/providers');
    return result.data.providers;
  },
  audio: async (projectId: string): Promise<AudioAssetFile> => {
    const result = await request<{ data: AudioAssetFile }>(
      `/api/projects/${encodeURIComponent(projectId)}/audio`,
    );
    return result.data;
  },
  plan: async (
    projectId: string,
    params: {
      providerId?: string;
      language?: ProjectLanguage;
      voiceId?: string;
      speed?: number;
      dialogueIds?: string[];
      dialogueSettings?: TtsDialogueSetting[];
    },
  ): Promise<TtsPlan> => {
    const result = await request<{ data: TtsPlan }>(
      `/api/projects/${encodeURIComponent(projectId)}/tts/plan`,
      { method: 'POST', body: JSON.stringify(params) },
    );
    return result.data;
  },
  generate: async (params: {
    projectId: string;
    providerId?: string;
    language?: ProjectLanguage;
    voiceId?: string;
    speed?: number;
    dialogueIds?: string[];
    dialogueSettings?: TtsDialogueSetting[];
  }): Promise<TtsGenerateResult> => {
    const result = await request<{ data: TtsGenerateResult }>('/api/tts/generate', {
      method: 'POST',
      body: JSON.stringify({ ...params, confirmed: true }),
    });
    return result.data;
  },
};

/** 剧本解析与动画草稿导入（架构 11、12 节）。 */
export const scriptsApi = {
  parse: async (
    text: string,
    projectId?: string,
  ): Promise<{ draft: ScriptDraft; match: DraftMatch; poseOptions: ScriptPoseOptions }> => {
    const result = await request<{
      data: { draft: ScriptDraft; match: DraftMatch; poseOptions?: ScriptPoseOptions };
    }>('/api/scripts/parse', {
      method: 'POST',
      body: JSON.stringify({ text, ...(projectId ? { projectId } : {}) }),
    });
    return { ...result.data, poseOptions: result.data.poseOptions ?? {} };
  },
  get: async (projectId: string): Promise<ScriptFile> => {
    const result = await request<{ data: ScriptFile }>(
      `/api/projects/${encodeURIComponent(projectId)}/script`,
    );
    return result.data;
  },
  save: async (projectId: string, file: ScriptFile): Promise<ScriptFile> => {
    const result = await request<{ data: ScriptFile }>(
      `/api/projects/${encodeURIComponent(projectId)}/script`,
      { method: 'PUT', body: JSON.stringify(file) },
    );
    return result.data;
  },
  preview: async (projectId: string, draft: ScriptDraft): Promise<DraftImpact> => {
    const result = await request<{ data: DraftImpact }>(
      `/api/projects/${encodeURIComponent(projectId)}/draft/preview`,
      { method: 'POST', body: JSON.stringify({ draft }) },
    );
    return result.data;
  },
  importDraft: async (projectId: string, draft: ScriptDraft): Promise<StageData> => {
    const result = await request<{ data: StageData }>(
      `/api/projects/${encodeURIComponent(projectId)}/draft/import`,
      { method: 'POST', body: JSON.stringify({ draft, confirmed: true }) },
    );
    return result.data;
  },
};

/** 视频导出（架构 12 节 / PRD 14）。任务状态与进度均由服务端真实渲染过程提供。 */
export const renderApi = {
  validate: async (
    projectId: string,
    fps: number,
    scope: RenderScope = 'all',
  ): Promise<RenderValidation> => {
    const result = await request<{ data: RenderValidation }>(
      `/api/projects/${encodeURIComponent(projectId)}/render/validate?fps=${fps}&scope=${encodeURIComponent(scope)}`,
    );
    return result.data;
  },
  create: async (payload: RenderRequest): Promise<RenderJob> => {
    const result = await request<{ data: RenderJob }>('/api/render', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return result.data;
  },
  get: async (jobId: string): Promise<RenderJob> => {
    const result = await request<{ data: RenderJob }>(`/api/render/${encodeURIComponent(jobId)}`);
    return result.data;
  },
  fileUrl: (jobId: string): string => `/api/render/${encodeURIComponent(jobId)}/file`,
};

/** V1.2 阶段二：全局素材库与人物素材编辑器。 */
export const libraryApi = {
  listGlobal: async (kind?: AssetKind): Promise<AssetRecord[]> => {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const result = await request<{ data: AssetRecord[] }>(`/api/library/global${query}`);
    return result.data;
  },
  status: async (): Promise<AssetLibraryStatus> => {
    const result = await request<{ data: AssetLibraryStatus }>('/api/library/status');
    return result.data;
  },
  /** V1.2.2：素材库完整图片人物的姿态目录，供主画布选人与切姿态。 */
  renderCharacters: async (projectId?: string): Promise<LibraryCharacterRender[]> => {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const result = await request<{ data: LibraryCharacterRender[] }>(
      `/api/library/render-characters${query}`,
    );
    return result.data;
  },
  /** 阶段七：备份清单、主动留档与显式确认恢复。 */
  listBackups: async (): Promise<AssetBackupInfo[]> => {
    const result = await request<{ data: AssetBackupInfo[] }>('/api/library/backups');
    return result.data;
  },
  createBackup: async (): Promise<string> => {
    const result = await request<{ data: { id: string } }>('/api/library/backups', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return result.data.id;
  },
  restoreBackup: async (id: string): Promise<BackupRestoreResult> => {
    const result = await request<{ data: BackupRestoreResult }>('/api/library/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ id, confirmed: true }),
    });
    return result.data;
  },
  usages: async (assetId: string): Promise<AssetUsage[]> => {
    const result = await request<{ data: AssetUsage[] }>(
      `/api/library/assets/${encodeURIComponent(assetId)}/usages`,
    );
    return result.data;
  },
  /** 阶段八：导出可直接再次导入的人物素材包 ZIP。 */
  exportCharacter: async (assetId: string): Promise<AssetExportResult> => {
    const result = await request<{ data: AssetExportResult }>(
      `/api/library/export/characters/${encodeURIComponent(assetId)}`,
    );
    return result.data;
  },
  createCharacter: async (input: {
    name: string;
    description?: string;
    category?: string;
    mode: CharacterEditorMode;
    groupId?: string;
  }): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>('/api/library/characters', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return result.data;
  },
  copy: async (
    assetId: string,
    target: 'global' | 'project',
    name?: string,
    projectId?: string,
    groupId?: string,
    fromProjectId?: string,
  ): Promise<AssetRecord> => {
    const result = await request<{ data: AssetRecord }>(
      `/api/library/assets/${encodeURIComponent(assetId)}/copy`,
      { method: 'POST', body: JSON.stringify({ target, name, projectId, groupId, fromProjectId }) },
    );
    return result.data;
  },
  remove: async (assetId: string): Promise<void> => {
    await request<void>(`/api/library/global/${encodeURIComponent(assetId)}`, {
      method: 'DELETE',
    });
  },
  editorState: async (assetId: string): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/editor`,
    );
    return result.data;
  },
  saveDescriptor: async (
    assetId: string,
    descriptor: CharacterEditorDescriptor,
  ): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/editor`,
      { method: 'PUT', body: JSON.stringify(descriptor) },
    );
    return result.data;
  },
  uploadNode: async (
    assetId: string,
    node: CharacterNode,
    filename: string,
    base64: string,
  ): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/files`,
      { method: 'POST', body: JSON.stringify({ node, filename, base64 }) },
    );
    return result.data;
  },
  deleteNode: async (assetId: string, node: CharacterNode): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/files?node=${encodeURIComponent(node)}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  setMode: async (
    assetId: string,
    mode: CharacterEditorMode,
  ): Promise<CharacterEditorState> => {
    const result = await request<{ data: CharacterEditorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/mode`,
      { method: 'POST', body: JSON.stringify({ mode }) },
    );
    return result.data;
  },

  // V1.2.1 阶段二：人物姿态管理器
  poseManager: async (assetId: string): Promise<PoseManagerState> => {
    const result = await request<{ data: PoseManagerState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses`,
    );
    return result.data;
  },
  addPose: async (assetId: string, input: PoseCreateRequest): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  updatePose: async (
    assetId: string,
    poseId: string,
    patch: PoseUpdateRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    return result.data;
  },
  copyPose: async (
    assetId: string,
    poseId: string,
    input: PoseCopyRequest = { copyAssets: true },
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/copy`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  removePose: async (assetId: string, poseId: string, confirmed = false): Promise<PoseRemoveResult> => {
    const result = await request<{ data: PoseRemoveResult }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}?confirmed=${confirmed}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  reorderPoses: async (assetId: string, input: PoseReorderRequest): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/reorder`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  poseUsages: async (assetId: string, poseId: string): Promise<PoseUsagesResponse> => {
    const result = await request<{ data: PoseUsagesResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/usages`,
    );
    return result.data;
  },
  addPoseCategory: async (
    assetId: string,
    input: PoseCategoryCreateRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/pose-categories`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  removePoseCategory: async (assetId: string, categoryId: string): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/pose-categories/${encodeURIComponent(categoryId)}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  setDefaultPose: async (assetId: string, input: PoseDefaultRequest): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/default-pose`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
    return result.data;
  },

  // V1.2.1 阶段三：完整图片模式按姿态上传 / 替换 / 删除 / 复制图片
  uploadPoseFullImage: async (
    assetId: string,
    poseId: string,
    input: PoseFullImageUploadRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/full-image`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  deletePoseFullImage: async (assetId: string, poseId: string): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/full-image`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  // 完整图片模式嘴型变体：与主图同画布尺寸，逐帧按 mouthState 换图（几何不变）
  uploadPoseMouthImage: async (
    assetId: string,
    poseId: string,
    variant: PoseMouthVariant,
    input: PoseFullImageUploadRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/mouth-images/${variant}`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  deletePoseMouthImage: async (
    assetId: string,
    poseId: string,
    variant: PoseMouthVariant,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/mouth-images/${variant}`,
      { method: 'DELETE' },
    );
    return result.data;
  },

  copyPoseFullImage: async (
    assetId: string,
    poseId: string,
    input: PoseFullImageCopyRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/full-image/copy`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },

  // V1.2.1 阶段四：分层模式按姿态上传 / 删除 / 复制 / 几何编辑
  uploadPoseLayer: async (
    assetId: string,
    poseId: string,
    input: PoseLayerUploadRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/layers`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  deletePoseLayer: async (
    assetId: string,
    poseId: string,
    slot: string,
    scope: PoseLayerScope = 'pose',
    confirmed = false,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}`
      + `/layers/${encodeURIComponent(slot)}?scope=${scope}&confirmed=${confirmed}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  copyPoseLayer: async (
    assetId: string,
    poseId: string,
    input: PoseLayerCopyRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/layers/copy`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    return result.data;
  },
  updatePoseLayerGeometry: async (
    assetId: string,
    poseId: string,
    slot: string,
    patch: PoseLayerGeometryUpdateRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}`
      + `/layers/${encodeURIComponent(slot)}/geometry`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    return result.data;
  },

  // V1.2.1 阶段五：姿态锚点换算、可视化校准与姿态切换对比
  posePlacement: async (
    assetId: string,
    poseId: string,
    args: { x?: number; y?: number; width?: number; height?: number } = {},
  ): Promise<PosePlacement> => {
    const params = new URLSearchParams();
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (args[key] !== undefined) params.set(key, String(args[key]));
    }
    const query = params.toString();
    const result = await request<{ data: PosePlacement }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/anchor${query ? `?${query}` : ''}`,
    );
    return result.data;
  },
  setPoseAnchor: async (
    assetId: string,
    poseId: string,
    input: PoseAnchorUpdateRequest,
  ): Promise<PoseMutationResponse> => {
    const result = await request<{ data: PoseMutationResponse }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/poses/${encodeURIComponent(poseId)}/anchor`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
    return result.data;
  },
  poseSwitch: async (
    assetId: string,
    from: string,
    to: string,
    args: { x?: number; y?: number; width?: number; height?: number } = {},
  ): Promise<PoseSwitchPlacement> => {
    const params = new URLSearchParams({ from, to });
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (args[key] !== undefined) params.set(key, String(args[key]));
    }
    const result = await request<{ data: PoseSwitchPlacement }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/pose-switch?${params.toString()}`,
    );
    return result.data;
  },
  instancePosePlacement: async (
    projectId: string,
    instanceId: string,
    poseId: string,
  ): Promise<InstancePosePlacement> => {
    const result = await request<{ data: InstancePosePlacement }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}`
      + `/pose-placement?poseId=${encodeURIComponent(poseId)}`,
    );
    return result.data;
  },

  // V1.2.1 阶段六：工作台姿态选择器（按真实素材版本给出可用/禁用姿态）
  poseSelector: async (assetId: string, version?: number): Promise<PoseSelectorState> => {
    const query = version === undefined ? '' : `?version=${version}`;
    const result = await request<{ data: PoseSelectorState }>(
      `/api/library/characters/${encodeURIComponent(assetId)}/pose-selector${query}`,
    );
    return result.data;
  },

  // 阶段三：场景素材编辑器
  createScene: async (input: {
    name: string;
    description?: string;
    category?: string;
    width?: number;
    height?: number;
    aspectRatio?: string;
    groupId?: string;
  }): Promise<SceneEditorState> => {
    const result = await request<{ data: SceneEditorState }>('/api/library/scenes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return result.data;
  },
  sceneState: async (assetId: string): Promise<SceneEditorState> => {
    const result = await request<{ data: SceneEditorState }>(
      `/api/library/scenes/${encodeURIComponent(assetId)}/editor`,
    );
    return result.data;
  },
  saveScene: async (
    assetId: string,
    descriptor: SceneEditorDescriptor,
  ): Promise<SceneEditorState> => {
    const result = await request<{ data: SceneEditorState }>(
      `/api/library/scenes/${encodeURIComponent(assetId)}/editor`,
      { method: 'PUT', body: JSON.stringify(descriptor) },
    );
    return result.data;
  },
  uploadSceneFile: async (
    assetId: string,
    target: 'background' | 'prop',
    filename: string,
    base64: string,
    propId?: string,
  ): Promise<SceneEditorState> => {
    const result = await request<{ data: SceneEditorState }>(
      `/api/library/scenes/${encodeURIComponent(assetId)}/files`,
      { method: 'POST', body: JSON.stringify({ target, filename, base64, ...(propId ? { propId } : {}) }) },
    );
    return result.data;
  },
  deleteSceneFile: async (
    assetId: string,
    target: 'background' | 'prop',
    propId?: string,
  ): Promise<SceneEditorState> => {
    const query = `target=${target}${propId ? `&propId=${encodeURIComponent(propId)}` : ''}`;
    const result = await request<{ data: SceneEditorState }>(
      `/api/library/scenes/${encodeURIComponent(assetId)}/files?${query}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  addSceneProp: async (assetId: string, propAssetId: string): Promise<SceneEditorState> => {
    const result = await request<{ data: SceneEditorState }>(
      `/api/library/scenes/${encodeURIComponent(assetId)}/props`,
      { method: 'POST', body: JSON.stringify({ assetId: propAssetId }) },
    );
    return result.data;
  },

  // 阶段四：道具素材编辑器
  createProp: async (input: {
    name: string;
    description?: string;
    category?: string;
    width?: number;
    height?: number;
    groupId?: string;
  }): Promise<PropEditorState> => {
    const result = await request<{ data: PropEditorState }>('/api/library/props', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return result.data;
  },
  propState: async (assetId: string): Promise<PropEditorState> => {
    const result = await request<{ data: PropEditorState }>(
      `/api/library/props/${encodeURIComponent(assetId)}/editor`,
    );
    return result.data;
  },
  saveProp: async (
    assetId: string,
    descriptor: PropEditorDescriptor,
  ): Promise<PropEditorState> => {
    const result = await request<{ data: PropEditorState }>(
      `/api/library/props/${encodeURIComponent(assetId)}/editor`,
      { method: 'PUT', body: JSON.stringify(descriptor) },
    );
    return result.data;
  },
  uploadPropFile: async (
    assetId: string,
    target: PropFileTarget,
    filename: string,
    base64: string,
  ): Promise<PropEditorState> => {
    const result = await request<{ data: PropEditorState }>(
      `/api/library/props/${encodeURIComponent(assetId)}/files`,
      { method: 'POST', body: JSON.stringify({ target, filename, base64 }) },
    );
    return result.data;
  },
  deletePropFile: async (assetId: string, target: PropFileTarget): Promise<PropEditorState> => {
    const result = await request<{ data: PropEditorState }>(
      `/api/library/props/${encodeURIComponent(assetId)}/files?target=${encodeURIComponent(target)}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  propUsages: async (assetId: string): Promise<PropSceneUsage[]> => {
    const result = await request<{ data: PropSceneUsage[] }>(
      `/api/library/props/${encodeURIComponent(assetId)}/usages`,
    );
    return result.data;
  },
  syncProp: async (assetId: string, sceneIds?: string[]): Promise<PropSyncResult> => {
    const result = await request<{ data: PropSyncResult }>(
      `/api/library/props/${encodeURIComponent(assetId)}/sync`,
      { method: 'POST', body: JSON.stringify(sceneIds ? { sceneIds } : {}) },
    );
    return result.data;
  },

  // 阶段五：ZIP 素材包导入
  analyzeZip: async (filename: string, base64: string, kind?: AssetKind): Promise<ImportSession> => {
    const result = await request<{ data: ImportSession }>('/api/library/import/analyze', {
      method: 'POST',
      body: JSON.stringify({ filename, base64, ...(kind ? { kind } : {}) }),
    });
    return result.data;
  },
  importSession: async (sessionId: string): Promise<ImportSession> => {
    const result = await request<{ data: ImportSession }>(
      `/api/library/import/sessions/${encodeURIComponent(sessionId)}`,
    );
    return result.data;
  },
  confirmImport: async (body: AssetImportConfirmRequest): Promise<ImportResult> => {
    const result = await request<{ data: ImportResult }>('/api/library/import/confirm', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return result.data;
  },
  discardImport: async (sessionId: string): Promise<void> => {
    await request<{ data: { discarded: boolean } }>(
      `/api/library/import/sessions/${encodeURIComponent(sessionId)}/discard`,
      { method: 'POST' },
    );
  },
};

/** V1.2.2：素材组管理与项目关联（PRD 9 / 23）。 */
export const assetGroupApi = {
  list: async (): Promise<AssetGroupSummary[]> => {
    const result = await request<{ data: AssetGroupSummary[] }>('/api/asset-groups');
    return result.data;
  },
  create: async (input: AssetGroupCreateRequest): Promise<AssetGroupSummary> => {
    const result = await request<{ data: AssetGroupSummary }>('/api/asset-groups', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return result.data;
  },
  update: async (groupId: string, patch: AssetGroupUpdateRequest): Promise<AssetGroupSummary> => {
    await request<{ data: unknown }>(`/api/asset-groups/${encodeURIComponent(groupId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    const all = await assetGroupApi.list();
    return all.find((item) => item.groupId === groupId)!;
  },
  remove: async (groupId: string): Promise<AssetGroupMutationResult> => {
    const result = await request<{ data: AssetGroupMutationResult }>(
      `/api/asset-groups/${encodeURIComponent(groupId)}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
  copy: async (groupId: string, name?: string): Promise<AssetGroupMutationResult> => {
    const result = await request<{ data: AssetGroupMutationResult }>(
      `/api/asset-groups/${encodeURIComponent(groupId)}/copy`,
      { method: 'POST', body: JSON.stringify(name ? { name } : {}) },
    );
    return result.data;
  },
  assets: async (groupId: string, kind?: AssetKind): Promise<{ asset: AssetRecord; projectId?: string }[]> => {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const result = await request<{ data: { asset: AssetRecord; projectId?: string }[] }>(
      `/api/asset-groups/${encodeURIComponent(groupId)}/assets${query}`,
    );
    return result.data;
  },
  impact: async (assetId: string): Promise<AssetGroupImpact> => {
    const result = await request<{ data: AssetGroupImpact }>(
      `/api/asset-groups/assets/${encodeURIComponent(assetId)}/impact`,
    );
    return result.data;
  },
  migration: async (): Promise<AssetGroupMigrationReport> => {
    const result = await request<{ data: AssetGroupMigrationReport }>('/api/asset-groups/migration');
    return result.data;
  },
  projectGroups: async (projectId: string): Promise<ProjectAssetGroupsResponse> => {
    const result = await request<{ data: ProjectAssetGroupsResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/asset-groups`,
    );
    return result.data;
  },
  linkProject: async (projectId: string, groupId: string): Promise<ProjectAssetGroupsResponse> => {
    const result = await request<{ data: ProjectAssetGroupsResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/asset-groups`,
      { method: 'POST', body: JSON.stringify({ groupId }) },
    );
    return result.data;
  },
  unlinkProject: async (projectId: string, groupId: string): Promise<ProjectAssetGroupsResponse> => {
    const result = await request<{ data: ProjectAssetGroupsResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/asset-groups/${encodeURIComponent(groupId)}`,
      { method: 'DELETE' },
    );
    return result.data;
  },
};

/** 人物节点图片 URL：relative 为描述符声明的相对路径，逐段编码保留 /。 */
export function characterAssetUrl(assetId: string, relative: string): string {
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  return `/api/library/characters/${encodeURIComponent(assetId)}/asset/${encoded}`;
}

/** 场景背景 / 道具图片 URL：relative 为场景描述符声明的相对路径。 */
export function sceneAssetUrl(assetId: string, relative: string): string {
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  return `/api/library/scenes/${encodeURIComponent(assetId)}/asset/${encoded}`;
}

/** 道具主图 / 封面 URL：relative 为道具描述符声明的相对路径。 */
export function propAssetUrl(assetId: string, relative: string): string {
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  return `/api/library/props/${encodeURIComponent(assetId)}/asset/${encoded}`;
}

/**
 * 阶段六：按素材范围与版本号读取真实预览图。
 * 项目实例传固定版本，因此全局素材更新后项目里看到的仍是旧版本图片。
 */
export function assetPreviewUrl(
  assetId: string,
  source: AssetSourceType,
  version: number,
  projectId?: string,
): string {
  const params = new URLSearchParams({ source, version: String(version) });
  if (source === 'project' && projectId) params.set('projectId', projectId);
  return `/api/library/assets/${encodeURIComponent(assetId)}/preview?${params.toString()}`;
}

export function instanceFileUrl(projectId: string, instanceId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}/file`;
}

/** 阶段六：工作台资源选择器与项目实例 API。 */
export const workbenchApi = {
  resources: async (projectId: string, kind: AssetKind): Promise<ProjectResourcesResponse> => {
    const result = await request<{ data: ProjectResourcesResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/resources?kind=${encodeURIComponent(kind)}`,
    );
    return result.data;
  },
  instances: async (projectId: string, kind?: AssetKind): Promise<ProjectInstance[]> => {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const result = await request<{ data: ProjectInstance[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances${query}`,
    );
    return result.data;
  },
  addResource: async (
    projectId: string,
    body: ProjectResourceAddRequest,
  ): Promise<ProjectInstance> => {
    const result = await request<{ data: ProjectInstance }>(
      `/api/projects/${encodeURIComponent(projectId)}/resources`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    return result.data;
  },
  updateInstance: async (
    projectId: string,
    instanceId: string,
    patch: ProjectInstanceUpdateRequest,
  ): Promise<ProjectInstance> => {
    const result = await request<{ data: ProjectInstance }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    return result.data;
  },
  removeInstance: async (projectId: string, instanceId: string): Promise<void> => {
    await request<{ data: { deleted: boolean } }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}`,
      { method: 'DELETE' },
    );
  },
  updateVersion: async (projectId: string, instanceId: string): Promise<ProjectInstance> => {
    const result = await request<{ data: ProjectInstance }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}/version`,
      { method: 'POST' },
    );
    return result.data;
  },
  instancePoseSelector: async (
    projectId: string,
    instanceId: string,
  ): Promise<InstancePoseSelectorState> => {
    const result = await request<{ data: InstancePoseSelectorState }>(
      `/api/projects/${encodeURIComponent(projectId)}/instances/${encodeURIComponent(instanceId)}/pose-selector`,
    );
    return result.data;
  },
};
