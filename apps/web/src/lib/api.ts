import type {
  ApplyScriptResult,
  AssetDetail,
  AssetGroupImportRequest,
  AssetGroupImportResult,
  AssetGroupSummary,
  AssetKind,
  AssetRecord,
  AudioAssetFile,
  CopyAssetGroupRequest,
  CreateAssetGroupRequest,
  CreateAssetRequest,
  CreateProjectRequest,
  GroupZipTransfer,
  MaterialsManifest,
  Project,
  ProjectStage,
  PublishAssetRequest,
  RenderConfig,
  RenderJob,
  RenderRequest,
  RenderScope,
  RenderValidation,
  SaveScriptRequest,
  ScriptResponse,
  Settings,
  TtsGenerateResult,
  TtsPlan,
  TtsPlanRequest,
  TtsProvider,
  UpdateAssetGroupRequest,
  UpdateProjectRequest,
  UploadAssetFileRequest,
  UploadedAssetFile,
} from '@animation/shared';
import type { ProjectAvailabilityReport, ResolvedProject } from './types';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
  }
}

export function getErrorMessage(cause: unknown): string {
  if (cause instanceof ApiClientError) return cause.message;
  if (cause instanceof Error && cause.message) return cause.message;
  return '操作失败，请稍后重试。';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiClientError('NETWORK_ERROR', '无法连接服务，请确认后端服务已启动。', 0);
  }
  const text = await response.text();
  let payload: unknown = undefined;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }
  if (!response.ok) {
    const errorPayload = (payload as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
    const code = typeof errorPayload?.code === 'string' ? errorPayload.code : 'HTTP_ERROR';
    const message =
      typeof errorPayload?.message === 'string' && errorPayload.message.length > 0
        ? errorPayload.message
        : `请求失败（HTTP ${response.status}）`;
    throw new ApiClientError(code, message, response.status);
  }
  if (response.status === 204 || text.length === 0) return undefined as T;
  return payload as T;
}

function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method,
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
}

// ───────────────────────────── URL 构建 ─────────────────────────────

function encodePath(file: string): string {
  return file
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** 服务端文件路由会把通配符重新拼成 `files/<wildcard>`，因此这里去掉描述符里的 `files/` 前缀。 */
export function stripFilesPrefix(file: string): string {
  return file.startsWith('files/') ? file.slice('files/'.length) : file;
}

export function draftAssetFileUrl(assetId: string, file: string): string {
  return `/api/library/assets/${encodeURIComponent(assetId)}/files/${encodePath(stripFilesPrefix(file))}`;
}

export function versionFileUrl(assetId: string, versionNumber: number, file: string): string {
  return `/api/library/assets/${encodeURIComponent(assetId)}/versions/${versionNumber}/files/${encodePath(stripFilesPrefix(file))}`;
}

export function projectAssetFileUrl(projectId: string, assetId: string, file: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/files/${encodePath(stripFilesPrefix(file))}`;
}

export function audioFileUrl(projectId: string, audioAssetId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/audio/${encodeURIComponent(audioAssetId)}`;
}

export function renderFileUrl(jobId: string): string {
  return `/api/render/${encodeURIComponent(jobId)}/file`;
}

// ───────────────────────────── 设置 ─────────────────────────────

export const settingsApi = {
  get: async (): Promise<Settings> => {
    const response = await request<{ data: Settings }>('/api/settings');
    return response.data;
  },
};

// ───────────────────────────── 素材库 ─────────────────────────────

export const libraryApi = {
  listGroups: async (): Promise<AssetGroupSummary[]> => {
    const response = await request<{ groups: AssetGroupSummary[] }>('/api/library/groups');
    return response.groups;
  },
  createGroup: async (body: CreateAssetGroupRequest): Promise<AssetGroupSummary> => {
    const response = await send<{ group: AssetGroupSummary }>('POST', '/api/library/groups', body);
    return response.group;
  },
  updateGroup: async (groupId: string, body: UpdateAssetGroupRequest): Promise<AssetGroupSummary> => {
    const response = await send<{ group: AssetGroupSummary }>(
      'PATCH',
      `/api/library/groups/${encodeURIComponent(groupId)}`,
      body,
    );
    return response.group;
  },
  deleteGroup: (groupId: string): Promise<void> =>
    send<void>('DELETE', `/api/library/groups/${encodeURIComponent(groupId)}`),
  copyGroup: async (groupId: string, body: CopyAssetGroupRequest): Promise<AssetGroupSummary> => {
    const response = await send<{ group: AssetGroupSummary }>(
      'POST',
      `/api/library/groups/${encodeURIComponent(groupId)}/copy`,
      body,
    );
    return response.group;
  },
  exportGroup: async (groupId: string): Promise<GroupZipTransfer> => {
    const response = await request<{ data: GroupZipTransfer }>(
      `/api/library/groups/${encodeURIComponent(groupId)}/export`,
    );
    return response.data;
  },
  importGroup: async (body: AssetGroupImportRequest): Promise<AssetGroupImportResult> => {
    const response = await send<{ data: AssetGroupImportResult }>('POST', '/api/library/groups/import', body);
    return response.data;
  },
  listAssets: async (filter: { kind?: AssetKind; groupId?: string } = {}): Promise<AssetRecord[]> => {
    const params = new URLSearchParams();
    if (filter.kind) params.set('kind', filter.kind);
    if (filter.groupId) params.set('groupId', filter.groupId);
    const query = params.toString();
    const response = await request<{ assets: AssetRecord[] }>(`/api/library/assets${query ? `?${query}` : ''}`);
    return response.assets;
  },
  createAsset: async (body: CreateAssetRequest): Promise<AssetDetail> => {
    const response = await send<{ data: AssetDetail }>('POST', '/api/library/assets', body);
    return response.data;
  },
  getAsset: async (assetId: string): Promise<AssetDetail> => {
    const response = await request<{ data: AssetDetail }>(`/api/library/assets/${encodeURIComponent(assetId)}`);
    return response.data;
  },
  saveDescriptor: async (assetId: string, descriptor: unknown): Promise<AssetDetail> => {
    const response = await send<{ data: AssetDetail }>(
      'PUT',
      `/api/library/assets/${encodeURIComponent(assetId)}/descriptor`,
      { descriptor },
    );
    return response.data;
  },
  uploadFile: async (assetId: string, body: UploadAssetFileRequest): Promise<UploadedAssetFile> => {
    const response = await send<{ data: UploadedAssetFile }>(
      'POST',
      `/api/library/assets/${encodeURIComponent(assetId)}/files`,
      body,
    );
    return response.data;
  },
  publishAsset: async (
    assetId: string,
    body: PublishAssetRequest = {},
  ): Promise<{ record: AssetRecord; unchanged: boolean }> => {
    const response = await send<{ data: { record: AssetRecord; unchanged: boolean } }>(
      'POST',
      `/api/library/assets/${encodeURIComponent(assetId)}/publish`,
      body,
    );
    return response.data;
  },
  deleteAsset: (assetId: string): Promise<void> =>
    send<void>('DELETE', `/api/library/assets/${encodeURIComponent(assetId)}`),
};

// ───────────────────────────── 项目 ─────────────────────────────

export const projectsApi = {
  list: async (): Promise<Project[]> => {
    const response = await request<{ projects: Project[] }>('/api/projects');
    return response.projects;
  },
  create: async (body: CreateProjectRequest): Promise<Project> => {
    const response = await send<{ project: Project }>('POST', '/api/projects', body);
    return response.project;
  },
  get: async (projectId: string): Promise<Project> => {
    const response = await request<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}`);
    return response.project;
  },
  update: async (projectId: string, body: UpdateProjectRequest): Promise<Project> => {
    const response = await send<{ project: Project }>(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}`,
      body,
    );
    return response.project;
  },
  remove: (projectId: string): Promise<void> =>
    send<void>('DELETE', `/api/projects/${encodeURIComponent(projectId)}`),
  linkGroup: async (projectId: string, groupId: string): Promise<Project> => {
    const response = await send<{ project: Project }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/groups/${encodeURIComponent(groupId)}`,
    );
    return response.project;
  },
  unlinkGroup: async (projectId: string, groupId: string): Promise<Project> => {
    const response = await send<{ project: Project }>(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/groups/${encodeURIComponent(groupId)}`,
    );
    return response.project;
  },
  materials: async (projectId: string): Promise<MaterialsManifest> => {
    const response = await request<{ data: MaterialsManifest }>(
      `/api/projects/${encodeURIComponent(projectId)}/materials`,
    );
    return response.data;
  },
  setMaterialEnabled: async (projectId: string, assetId: string, enabled: boolean): Promise<MaterialsManifest> => {
    const response = await send<{ data: MaterialsManifest }>(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(assetId)}`,
      { enabled },
    );
    return response.data;
  },
  getStage: async (projectId: string): Promise<ProjectStage> => {
    const response = await request<{ data: ProjectStage }>(
      `/api/projects/${encodeURIComponent(projectId)}/stage`,
    );
    return response.data;
  },
  saveStage: async (projectId: string, stage: ProjectStage): Promise<ProjectStage> => {
    const response = await send<{ data: ProjectStage }>(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/stage`,
      stage,
    );
    return response.data;
  },
  resolved: async (projectId: string): Promise<ResolvedProject> => {
    const response = await request<{ data: ResolvedProject }>(
      `/api/projects/${encodeURIComponent(projectId)}/resolved`,
    );
    return response.data;
  },
  availability: async (projectId: string): Promise<ProjectAvailabilityReport> => {
    const response = await request<{ data: ProjectAvailabilityReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/availability`,
    );
    return response.data;
  },
};

// ───────────────────────────── 剧本 ─────────────────────────────

export const scriptApi = {
  get: async (projectId: string): Promise<ScriptResponse> => {
    const response = await request<{ data: ScriptResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/script`,
    );
    return response.data;
  },
  save: async (projectId: string, body: SaveScriptRequest): Promise<ScriptResponse> => {
    const response = await send<{ data: ScriptResponse }>(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/script`,
      body,
    );
    return response.data;
  },
  parse: async (projectId: string, text: string): Promise<ScriptResponse> => {
    const response = await send<{ data: ScriptResponse }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/script/parse`,
      { text },
    );
    return response.data;
  },
  apply: async (projectId: string): Promise<ApplyScriptResult> => {
    const response = await send<{ data: ApplyScriptResult }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/script/apply`,
      { confirmed: true },
    );
    return response.data;
  },
};

// ───────────────────────────── 配音 ─────────────────────────────

export type TtsParams = Omit<TtsPlanRequest, 'projectId'>;

export const ttsApi = {
  providers: async (): Promise<TtsProvider[]> => {
    const response = await request<{ data: { providers: TtsProvider[] } }>('/api/tts/providers');
    return response.data.providers;
  },
  listAudio: async (projectId: string): Promise<AudioAssetFile> => {
    const response = await request<{ data: AudioAssetFile }>(
      `/api/projects/${encodeURIComponent(projectId)}/audio`,
    );
    return response.data;
  },
  plan: async (projectId: string, params: TtsParams): Promise<TtsPlan> => {
    const response = await send<{ data: TtsPlan }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tts/plan`,
      params,
    );
    return response.data;
  },
  generate: async (projectId: string, params: TtsParams): Promise<TtsGenerateResult> => {
    const response = await send<{ data: TtsGenerateResult }>('POST', '/api/tts/generate', {
      ...params,
      projectId,
      confirmed: true,
    });
    return response.data;
  },
};

// ───────────────────────────── 视频导出 ─────────────────────────────

export const renderApi = {
  validate: async (
    projectId: string,
    options: { fps?: number; scope?: RenderScope } = {},
  ): Promise<RenderValidation> => {
    const params = new URLSearchParams();
    if (options.fps !== undefined) params.set('fps', String(options.fps));
    if (options.scope !== undefined) params.set('scope', options.scope);
    const query = params.toString();
    const response = await request<{ data: RenderValidation }>(
      `/api/projects/${encodeURIComponent(projectId)}/render/validate${query ? `?${query}` : ''}`,
    );
    return response.data;
  },
  createJob: async (requestBody: RenderRequest): Promise<RenderJob> => {
    const response = await send<{ data: RenderJob }>('POST', '/api/render', requestBody);
    return response.data;
  },
  getJob: async (jobId: string): Promise<RenderJob> => {
    const response = await request<{ data: RenderJob }>(`/api/render/${encodeURIComponent(jobId)}`);
    return response.data;
  },
};

export type { RenderConfig };
