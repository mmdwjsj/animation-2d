import { useEffect, useState } from 'react';
import type { Settings } from '@animation/shared';
import { getErrorMessage, settingsApi } from '../lib/api';
import { ErrorBanner } from '../components/fields';

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-4 border-b border-line px-4 py-3 last:border-b-0">
      <span className="w-36 shrink-0 text-xs text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-all text-sm text-ink">{value}</span>
    </div>
  );
}

/** 设置页：展示服务端只读运行参数与存储位置（PRD 13）。 */
export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    settingsApi
      .get()
      .then((data) => {
        if (active) setSettings(data);
      })
      .catch((cause) => {
        if (active) setError(getErrorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-4xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold text-ink">设置</h1>
        <p className="mt-1 text-xs leading-5 text-muted">
          当前版本的运行参数由服务端配置文件决定，此处只读展示。配音引擎通过服务端环境变量配置：本地合成引擎默认可用，在线 edge 引擎需显式开启后才可用。
        </p>
      </header>

      <ErrorBanner message={error} className="mb-4" />

      {!settings && !error && <p className="text-sm text-muted">正在读取设置…</p>}

      {settings && (
        <div className="space-y-6">
          <section className="panel-surface rounded-lg">
            <h2 className="border-b border-line px-4 py-3 text-sm font-medium text-ink">项目默认画布</h2>
            <InfoRow label="帧率" value={`${settings.fps} fps`} />
            <InfoRow label="画布尺寸" value={`${settings.width} × ${settings.height}`} />
            <InfoRow label="画面比例" value={settings.aspectRatio} />
          </section>

          <section className="panel-surface rounded-lg">
            <h2 className="border-b border-line px-4 py-3 text-sm font-medium text-ink">数据存储</h2>
            <InfoRow label="项目数据目录" value={settings.projectsRoot} />
            <InfoRow label="工作台数据库" value={settings.databaseFile} />
          </section>

          <section className="panel-surface rounded-lg">
            <h2 className="border-b border-line px-4 py-3 text-sm font-medium text-ink">版本信息</h2>
            <InfoRow label="应用版本" value={settings.appVersion} />
            <InfoRow label="Node.js 版本" value={settings.nodeVersion} />
          </section>
        </div>
      )}
    </div>
  );
}
