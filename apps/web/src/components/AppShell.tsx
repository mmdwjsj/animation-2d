import { useEffect } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useProjectsStore } from '../stores/projectsStore';
import { useUiPreferencesStore } from '../stores/uiPreferences';

const navItemClass = ({ isActive }: { isActive: boolean }): string =>
  `flex h-10 items-center rounded px-3 text-sm transition-colors ${
    isActive ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
  }`;

export default function AppShell() {
  const location = useLocation();
  // V1.2.2：组内素材页与三个素材编辑器都是「素材组管理」的下级页面，侧栏保持高亮可返回。
  const inAssetGroupSection = location.pathname === '/asset-groups' || location.pathname.startsWith('/library');
  const projects = useProjectsStore((state) => state.projects);
  const load = useProjectsStore((state) => state.load);
  const showLegacyAssets = useUiPreferencesStore((state) => state.showLegacyAssets);

  useEffect(() => {
    void load();
  }, [load]);

  const latestProject = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-panel px-5">
        <div className="flex items-baseline gap-3">
          <span className="text-base font-semibold tracking-wide text-ink">animation-video</span>
          <span className="text-xs text-muted">2D 段子动画制作</span>
        </div>
        <div className="flex items-center gap-5 text-xs text-muted">
          <span>
            当前项目：<span className="text-ink">{latestProject?.name ?? '未打开项目'}</span>
          </span>
          <span>保存状态：<span className="text-ink">就绪</span></span>
          <NavLink to="/help" className="hover:text-ink" title="查看完整操作说明">
            帮助
          </NavLink>
          <NavLink to="/settings" className="hover:text-ink">
            设置
          </NavLink>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[200px] shrink-0 flex-col gap-1 border-r border-line bg-panel p-3">
          <p className="px-3 pb-2 section-title">工作区</p>
          <NavLink to="/" end className={navItemClass}>
            项目首页
          </NavLink>
          {latestProject ? (
            <>
              <NavLink to={`/projects/${latestProject.id}`} className={navItemClass}>
                动画工作台
              </NavLink>
              <NavLink to={`/projects/${latestProject.id}/script`} className={navItemClass}>
                剧本编辑
              </NavLink>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled
                title="请先在首页创建或打开项目"
                className="flex h-10 cursor-not-allowed items-center rounded px-3 text-left text-sm text-muted opacity-45"
              >
                动画工作台
              </button>
              <button
                type="button"
                disabled
                title="请先在首页创建或打开项目"
                className="flex h-10 cursor-not-allowed items-center rounded px-3 text-left text-sm text-muted opacity-45"
              >
                剧本编辑
              </button>
            </>
          )}
          <NavLink to="/asset-groups" className={({ isActive }) => navItemClass({ isActive: isActive || inAssetGroupSection })} data-testid="nav-asset-groups">
            素材组管理
          </NavLink>
          {showLegacyAssets && (
            <NavLink to="/assets" className={navItemClass} data-testid="nav-legacy-assets">
              素材管理（V1.0）
            </NavLink>
          )}
          <NavLink to="/settings" className={navItemClass}>
            设置
          </NavLink>
          <div className="mt-auto space-y-1 px-3 pb-1">
            <NavLink
              to="/help"
              className={({ isActive }) =>
                `block rounded border border-line px-2 py-2 text-xs leading-5 ${
                  isActive ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
                }`
              }
              data-testid="nav-help"
            >
              <div className="font-medium text-ink">? 使用帮助</div>
              <div>不清楚怎么操作，点这里</div>
            </NavLink>
            <div className="text-xs leading-5 text-muted">
              <div>V1.2.2</div>
              <div>中 / 泰 / 英 三语剧本与视频</div>
            </div>
          </div>
        </nav>

        <main className="min-w-0 flex-1 overflow-auto bg-page">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
