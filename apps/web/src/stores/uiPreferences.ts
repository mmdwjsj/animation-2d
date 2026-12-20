import { create } from 'zustand';

/**
 * 界面显示偏好（仅保存在当前浏览器，不写入服务端配置）。
 * 默认隐藏 V1.0 素材管理菜单与人物编辑器的旧版素材节点视图；
 * V1.2 素材资源库已覆盖日常素材管理，旧视图需要时可在设置里主动打开。
 */
const STORAGE_KEY = 'animation-video.ui.showLegacyAssets';

interface UiPreferencesState {
  showLegacyAssets: boolean;
  setShowLegacyAssets: (value: boolean) => void;
}

function readPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writePreference(value: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // 隐私模式 / 禁用存储时仅在本次会话内生效，不影响功能。
  }
}

export const useUiPreferencesStore = create<UiPreferencesState>((set) => ({
  showLegacyAssets: readPreference(),
  setShowLegacyAssets: (value) => {
    writePreference(value);
    set({ showLegacyAssets: value });
  },
}));

// 同一浏览器多个标签页之间保持一致（storage 事件只在其他标签页触发）。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    useUiPreferencesStore.setState({ showLegacyAssets: readPreference() });
  });
}
