/** 全局常量（V1.2.3 单轨顶层模型）。 */

export const PROJECT_DEFAULTS = {
  version: 1,
  fps: 30,
  width: 1080,
  height: 1920,
  aspectRatio: '9:16',
} as const;

export const PROJECT_LANGUAGES = ['zh', 'th', 'en'] as const;
export type ProjectLanguage = (typeof PROJECT_LANGUAGES)[number];
export const DEFAULT_PROJECT_LANGUAGE: ProjectLanguage = 'zh';
export const PROJECT_LANGUAGE_LABELS: Record<ProjectLanguage, string> = {
  zh: '中文',
  th: '泰语',
  en: '英文',
};

/** 字幕排版参数（PRD 8.6 保留三语字幕能力）。 */
export const SUBTITLE_TYPOGRAPHY: Record<
  ProjectLanguage,
  { lineHeightRatio: number; maxLines: number; wrapBy: 'character' | 'cluster' | 'word' }
> = {
  zh: { lineHeightRatio: 1.28, maxLines: 3, wrapBy: 'character' },
  th: { lineHeightRatio: 1.58, maxLines: 3, wrapBy: 'cluster' },
  en: { lineHeightRatio: 1.32, maxLines: 3, wrapBy: 'word' },
};

export const MAX_CHARACTERS_PER_SCENE = 4;
/** 旧版剧本解析器的姿态投影（standing/sitting），仅用于草稿兼容字段与旧规则。 */
export const POSTURE_VALUES = ['standing', 'sitting'] as const;
export type Posture = (typeof POSTURE_VALUES)[number];
export const POSTURE_LABELS: Record<Posture, string> = {
  standing: '站着',
  sitting: '坐着',
};
export const MAX_STAGE_OBJECTS = 30;
export const MAX_SCENES_PER_STAGE = 50;
export const MAX_CLIPS_PER_SCENE = 500;
export const MAX_INTERACTIONS_PER_SCENE = 100;

export const SCRIPT_SCENE_KEYWORDS = ['场景', 'ฉาก', 'Scene'];
export const SCRIPT_CHARACTER_KEYWORDS = ['角色', 'ตัวละคร', 'Characters', 'Character'];

export const PROJECTS_ROOT_DISPLAY = 'data/projects';
export const DATABASE_FILE_DISPLAY = 'data/workbench.sqlite';
export const AUTOSAVE_DELAY_MS = 1200;

export const STAGE_VIEWPORT = {
  minScale: 0.05,
  maxScale: 2,
  fitPadding: 32,
  zoomStep: 1.15,
  safeAreaRatio: 0.05,
};

export const CHARACTER_DEFAULT_WIDTH = 300;

/** 剧本导入时为人物实例分配的默认位置（逻辑坐标，锚点在脚底）。 */
export const DRAFT_CHARACTER_ANCHORS = [
  { x: 180, y: 1650 },
  { x: 440, y: 1650 },
  { x: 700, y: 1650 },
  { x: 900, y: 1650 },
];

export const DRAFT_TIMING = {
  framesPerCharacter: 30,
  baseFrames: 30,
  minFrames: 60,
  maxFrames: 300,
  gapFrames: 15,
};

export const TIMELINE_VIEW = {
  minPxPerFrame: 0.5,
  maxPxPerFrame: 8,
  defaultPxPerFrame: 2,
  zoomStep: 1.4,
  minDialogueFrames: 15,
  trackLabelWidth: 116,
};

export const MAX_HISTORY_ENTRIES = 50;

export const TTS_AUDIO = {
  sampleRate: 16000,
  channels: 1,
  bitsPerSample: 16,
  tailFrames: 6,
  minDialogueFrames: 30,
  minDurationMs: 300,
  minSpeed: 0.5,
  maxSpeed: 2,
  defaultSpeed: 1,
} as const;

export const BUILTIN_TTS_PROVIDER_IDS = {
  kokoro: 'kokoro',
  edge: 'edge-tts',
  sapi: 'windows-sapi',
  voxcpm2: 'voxcpm2',
  localTone: 'local-tone',
} as const;

export const DEFAULT_TTS_PROVIDER_BY_LANGUAGE: Record<ProjectLanguage, string> = {
  zh: BUILTIN_TTS_PROVIDER_IDS.sapi,
  th: BUILTIN_TTS_PROVIDER_IDS.kokoro,
  en: BUILTIN_TTS_PROVIDER_IDS.edge,
};

/** 场景间转场预设（沿用 V1.2 能力：交叉淡化，不额外占用时间轴）。 */
export const SCENE_TRANSITION_PRESETS = [
  { id: 'none', label: '无转场', durationFrames: 0 },
  { id: 'fade-300', label: '淡化 0.3 秒', durationFrames: 9 },
  { id: 'fade-500', label: '淡化 0.5 秒', durationFrames: 15 },
] as const;
export type SceneTransitionPresetId = (typeof SCENE_TRANSITION_PRESETS)[number]['id'];
export const MAX_SCENE_TRANSITION_FRAMES = 60;

export function sceneTransitionPresetById(id: SceneTransitionPresetId): (typeof SCENE_TRANSITION_PRESETS)[number] {
  return SCENE_TRANSITION_PRESETS.find((item) => item.id === id) ?? SCENE_TRANSITION_PRESETS[0];
}
