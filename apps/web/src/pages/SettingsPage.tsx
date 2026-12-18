import { useEffect, useState } from 'react';
import type { Settings } from '@animation/shared';
import Button from '../components/Button';
import HelpLink from '../components/HelpLink';
import { getErrorMessage, settingsApi } from '../lib/api';
import { useUiPreferencesStore } from '../stores/uiPreferences';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; settings: Settings }
  | { kind: 'error'; message: string };

export default function SettingsPage() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const showLegacyAssets = useUiPreferencesStore((state) => state.showLegacyAssets);
  const setShowLegacyAssets = useUiPreferencesStore((state) => state.setShowLegacyAssets);

  const load = async (): Promise<void> => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'ready', settings: await settingsApi.get() });
    } catch (error) {
      setState({ kind: 'error', message: getErrorMessage(error) });
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="mx-auto max-w-[880px] px-8 py-8">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold text-ink">设置</h1>
        <HelpLink section="settings" label="设置说明" />
      </div>
      <p className="mt-2 text-sm text-muted">
        界面显示偏好仅保存在当前浏览器；第一版运行配置固定，以下信息来自当前运行的服务。
      </p>

      <section className="mt-7">
        <h2 className="section-title">界面显示</h2>
        <div className="mt-3 panel-surface rounded-lg">
          <ToggleRow
            label="显示「素材管理（V1.0）」菜单"
            description="默认隐藏。打开后侧栏显示 V1.0 素材管理菜单，人物编辑器也会显示「素材节点」视图；此前已维护过素材节点的人物即使关闭也保留该视图，可替换或删除，删完自动收起。日常素材管理请用「素材组管理」。"
            checked={showLegacyAssets}
            onChange={setShowLegacyAssets}
            testId="settings-toggle-legacy-assets"
          />
        </div>
      </section>

      <section className="mt-7">
        <h2 className="section-title">运行配置</h2>

        {state.kind === 'loading' && <p className="mt-3 text-sm text-muted">正在读取配置…</p>}

        {state.kind === 'error' && (
          <div className="mt-3 rounded-lg border border-line bg-panel p-5">
            <p className="text-sm text-danger">读取配置失败</p>
            <p className="mt-1 text-xs text-muted">{state.message}</p>
            <Button className="mt-4" onClick={() => void load()}>
              重试
            </Button>
          </div>
        )}

        {state.kind === 'ready' && (
          <dl className="mt-3 panel-surface divide-y divide-line rounded-lg">
            <SettingRow label="项目根目录" value={state.settings.projectsRoot} />
            <SettingRow label="项目索引数据库" value={state.settings.databaseFile} />
            <SettingRow
              label="默认分辨率"
              value={`${state.settings.width} × ${state.settings.height}`}
            />
            <SettingRow label="默认帧率" value={`${state.settings.fps} FPS`} />
            <SettingRow label="画面比例" value={state.settings.aspectRatio} />
            <SettingRow label="应用版本" value={state.settings.appVersion} />
            <SettingRow label="Node 运行时" value={state.settings.nodeVersion} />
          </dl>
        )}
      </section>
    </div>
  );
}

function SettingRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between px-5 py-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-mono text-sm text-ink">{value}</dd>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
  testId,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testId: string;
}) {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-4">
      <div className="min-w-0">
        <p className="text-sm text-ink">{label}</p>
        <p className="mt-1 text-xs leading-5 text-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-accent' : 'bg-subtle'
        }`}
      >
        <span
          className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${
            checked ? 'left-6' : 'left-1'
          }`}
        />
      </button>
    </div>
  );
}
