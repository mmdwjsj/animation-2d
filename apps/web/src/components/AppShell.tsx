import { useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useProjectsStore } from '../stores/projectsStore';

function navItemClass({ isActive }: { isActive: boolean }): string {
  return `rounded px-3 py-2 text-sm transition-colors ${
    isActive ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
  }`;
}

const DISABLED_ITEM_CLASS =
  'cursor-not-allowed rounded px-3 py-2 text-left text-sm text-muted opacity-45';

/** 全局外壳：左侧导航（项目首页 / 当前项目的动画工作台与剧本编辑 / 素材组管理 / 设置 / 帮助 + 最近项目快捷入口）。 */
export default function AppShell() {
  const projects = useProjectsStore((state) => state.projects);
  const load = useProjectsStore((state) => state.load);
  const location = useLocation();

  useEffect(() => {
    void load();
  }, [load]);

  const latestProject = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  // 组内素材页与三个素材编辑器都是「素材组管理」的下级页面，侧栏保持高亮。
  const inAssetGroupSection = location.pathname === '/asset-groups' || location.pathname.startsWith('/library');

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-[var(--sidenav-width)] shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex h-14 items-center gap-2 border-b border-line px-4">
          <span className="text-sm font-semibold tracking-wide text-ink">2D 动画工作台</span>
        </div>
        <nav className="flex flex-col gap-0.5 p-2">
          <NavLink to="/" end className={navItemClass}>
            项目首页
          </NavLink>
          {latestProject ? (
            <>
              <div className="mt-2 truncate px-3 pb-1 text-[11px] text-muted" title={latestProject.name}>
                当前项目：<span className="text-ink">{latestProject.name}</span>
              </div>
              <NavLink to={`/projects/${latestProject.id}`} end className={navItemClass}>
                动画工作台
              </NavLink>
              <NavLink to={`/projects/${latestProject.id}/script`} className={navItemClass}>
                剧本编辑
              </NavLink>
            </>
          ) : (
            <>
              <button type="button" disabled title="请先在项目首页创建或打开项目" className={DISABLED_ITEM_CLASS}>
                动画工作台
              </button>
              <button type="button" disabled title="请先在项目首页创建或打开项目" className={DISABLED_ITEM_CLASS}>
                剧本编辑
              </button>
            </>
          )}
          <NavLink
            to="/asset-groups"
            className={({ isActive }) => navItemClass({ isActive: isActive || inAssetGroupSection })}
          >
            素材组管理
          </NavLink>
          <NavLink to="/settings" className={navItemClass}>
            设置
          </NavLink>
          <NavLink to="/help" className={navItemClass}>
            帮助
          </NavLink>
        </nav>
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto border-t border-line px-2 py-3">
          <p className="section-title px-2 pb-2">最近项目</p>
          {projects.length === 0 && <p className="px-2 text-xs leading-5 text-muted">暂无项目，去项目首页新建一个。</p>}
          {projects.slice(0, 10).map((project) => (
            <div key={project.id} className="rounded px-2 py-1.5 hover:bg-subtle">
              <Link
                to={`/projects/${project.id}/script`}
                className="block truncate text-xs text-ink hover:text-accent"
                title={project.name}
              >
                {project.name}
              </Link>
              <div className="mt-1 flex gap-3 text-[11px] text-muted">
                <Link to={`/projects/${project.id}`} className="hover:text-accent">
                  工作台
                </Link>
                <Link to={`/projects/${project.id}/script`} className="hover:text-accent">
                  剧本编辑
                </Link>
              </div>
            </div>
          ))}
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}
