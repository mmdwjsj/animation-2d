import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_TTS_PROVIDER_IDS, type ProjectLanguage } from '@animation/shared';
import type { CommandTtsConfig } from './commandConfig';

/**
 * 第一版内置 TTS 引擎（用户明确要求：Kokoro / Edge Neural / Windows SAPI / VoxCPM2）。
 *
 * 全部沿用已有的 CommandTtsProvider 配置格式（http / command），不新增厂商专用代码：
 * - Kokoro、VoxCPM2 走 OpenAI 兼容 HTTP 服务，通过 `/v1/models` 健康检查判断可用性；
 * - Windows SAPI 走本机 PowerShell + System.Speech，离线可用；
 * - Edge TTS 走本机 Python 的 edge-tts 包（在线），可用性取决于依赖是否安装。
 *
 * 所有地址 / 命令都可用环境变量覆盖，且 ANIMATION_TTS_PROVIDERS_FILE 中的同名配置
 * 会覆盖这里的默认值，保证「开箱可用」与「可替换」同时成立。
 * Edge TTS 是唯一会把台词发送到公网的引擎，默认不注册：必须显式设置
 * ANIMATION_TTS_ENABLE_ONLINE=1（表示用户同意联网合成）才会启用，
 * 且仍可用 ANIMATION_TTS_DISABLE_ONLINE=1 强制关闭。
 */

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// apps/server/src/services/tts -> apps/server
const serverRoot = path.resolve(currentDir, '..', '..', '..');
const scriptsDir = path.join(serverRoot, 'scripts');

function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : fallback;
}

function flag(name: string): boolean {
  const value = process.env[name];
  return Boolean(value && /^(1|true|yes|on)$/i.test(value.trim()));
}

/** 泰语音色：Kokoro Thai 提供 speaker 0..11。 */
const KOKORO_SPEAKERS = Array.from({ length: 12 }, (_, index) => index);

function kokoroConfig(): CommandTtsConfig {
  return {
    id: BUILTIN_TTS_PROVIDER_IDS.kokoro,
    name: 'Kokoro（泰语 · 本地）',
    description: '本机 Kokoro Thai 服务，泰语专用，24kHz WAV，完全离线。',
    kind: 'http',
    baseUrl: env('KOKORO_BASE_URL', 'http://127.0.0.1:10003'),
    model: env('KOKORO_MODEL', 'kokoro-thai'),
    args: [],
    languages: ['th'],
    timeoutMs: 180000,
    outputExtension: '.wav',
    voices: KOKORO_SPEAKERS.map((index) => ({
      id: `speaker_${String(index).padStart(2, '0')}`,
      name: `泰语音色 ${index}`,
      description: 'Kokoro Thai 音色',
      language: 'th' as ProjectLanguage,
    })),
    defaultVoiceByLanguage: { th: 'speaker_00' },
    minSpeed: 0.5,
    maxSpeed: 2,
    defaultSpeed: 0.8,
  };
}

function voxcpmConfig(): CommandTtsConfig {
  return {
    id: BUILTIN_TTS_PROVIDER_IDS.voxcpm2,
    name: 'VoxCPM2（本地 · 中/泰）',
    description: '本机 VoxCPM2 服务，OpenAI 兼容接口，支持中文与泰语。',
    kind: 'http',
    baseUrl: env('VOXCPM2_BASE_URL', 'http://127.0.0.1:10001'),
    model: env('VOXCPM2_MODEL', 'VoxCPM2'),
    args: [],
    languages: ['zh', 'th'],
    timeoutMs: 180000,
    outputExtension: '.wav',
    voices: [
      {
        id: 'vox-default-zh',
        externalId: 'default',
        name: '默认音色（中文）',
        description: 'VoxCPM2 服务默认音色',
        language: 'zh',
      },
      {
        id: 'vox-default-th',
        externalId: 'default',
        name: '默认音色（泰语）',
        description: 'VoxCPM2 服务默认音色',
        language: 'th',
      },
    ],
    defaultVoiceByLanguage: { zh: 'vox-default-zh', th: 'vox-default-th' },
    minSpeed: 0.5,
    maxSpeed: 2,
    defaultSpeed: 1,
  };
}

function sapiConfig(): CommandTtsConfig {
  return {
    id: BUILTIN_TTS_PROVIDER_IDS.sapi,
    name: 'Windows SAPI（本地）',
    description: 'Windows 系统语音，离线可用；中文使用系统已安装的中文语音。',
    kind: 'command',
    command: env('ANIMATION_TTS_POWERSHELL', 'powershell.exe'),
    args: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(scriptsDir, 'sapi_tts.ps1'),
      '-TextFile',
      '{textFile}',
      '-OutputPath',
      '{output}',
      '-VoiceName',
      '{voice}',
      '-Language',
      '{language}',
      '-Speed',
      '{speed}',
    ],
    /** 探测：脚本 -Probe 输出已安装语音 JSON，成功即视为可用。 */
    healthArgs: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(scriptsDir, 'sapi_tts.ps1'),
      '-Probe',
    ],
    languages: ['zh'],
    timeoutMs: 60000,
    outputExtension: '.wav',
    voices: [
      {
        id: 'sapi-zh-default',
        name: '系统默认中文语音',
        description: '使用 Windows 已安装的首个中文语音（如 Huihui）',
        language: 'zh',
      },
    ],
    defaultVoiceByLanguage: { zh: 'sapi-zh-default' },
    minSpeed: 0.5,
    maxSpeed: 2,
    defaultSpeed: 1,
  };
}

function edgeConfig(): CommandTtsConfig {
  return {
    id: BUILTIN_TTS_PROVIDER_IDS.edge,
    name: 'Microsoft Edge TTS（在线）',
    description: '微软在线神经语音，需本机 Python 安装 edge-tts；会将台词发送到公网。支持中/泰/英。',
    kind: 'command',
    // 优先使用专门的解释器；未配置时交给 PATH 中的 python。
    command: env('ANIMATION_TTS_EDGE_PYTHON', env('ANIMATION_TTS_PYTHON', 'python')),
    args: [
      '-m',
      'edge_tts',
      '--file',
      '{textFile}',
      '--voice',
      '{voice}',
      '--write-media',
      '{output}',
    ],
    /** 探测：能执行 `python -m edge_tts --help` 即视为依赖已安装。 */
    healthArgs: ['-m', 'edge_tts', '--help'],
    languages: ['zh', 'th', 'en'],
    timeoutMs: 60000,
    outputExtension: '.mp3',
    voices: [
      {
        id: 'en-US-AriaNeural',
        name: 'Aria（英文女声）',
        description: '美式英语女声',
        language: 'en',
      },
      {
        id: 'en-US-GuyNeural',
        name: 'Guy（英文男声）',
        description: '美式英语男声',
        language: 'en',
      },
      {
        id: 'zh-CN-XiaoxiaoNeural',
        name: '晓晓（女声）',
        description: '中文普通话女声',
        language: 'zh',
      },
      {
        id: 'zh-CN-YunxiNeural',
        name: '云希（男声）',
        description: '中文普通话男声',
        language: 'zh',
      },
      {
        id: 'th-TH-PremwadeeNeural',
        name: '普林（女声）',
        description: '泰语女声',
        language: 'th',
      },
      {
        id: 'th-TH-NiwatNeural',
        name: '尼瓦（男声）',
        description: '泰语男声',
        language: 'th',
      },
    ],
    defaultVoiceByLanguage: {
      zh: 'zh-CN-XiaoxiaoNeural',
      th: 'th-TH-PremwadeeNeural',
      en: 'en-US-AriaNeural',
    },
    minSpeed: 0.5,
    maxSpeed: 2,
    defaultSpeed: 1,
  };
}

/**
 * 返回需要注册的内置引擎配置。
 * 注册顺序即「按语言默认引擎不可用时的回退顺序」，local-tone 由 app.ts 追加在最后。
 */
export function loadBuiltinTtsProviders(): CommandTtsConfig[] {
  const configs: CommandTtsConfig[] = [];
  if (!flag('ANIMATION_TTS_DISABLE_KOKORO')) configs.push(kokoroConfig());
  if (!flag('ANIMATION_TTS_DISABLE_SAPI')) {
    // SAPI 只在 Windows 上存在；其它平台直接跳过，避免注册一个永远不可用的引擎。
    if (process.platform === 'win32') configs.push(sapiConfig());
  }
  if (!flag('ANIMATION_TTS_DISABLE_VOXCPM')) configs.push(voxcpmConfig());
  if (!flag('ANIMATION_TTS_DISABLE_ONLINE') && flag('ANIMATION_TTS_ENABLE_ONLINE')) {
    configs.push(edgeConfig());
  }
  return configs;
}
