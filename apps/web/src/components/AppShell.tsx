import { useEffect } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useProjectsStore } from '../stores/projectsStore';

const NAV_ITEMS = [
  { to: '/', label: '项目首页', end: true },
  { to: '/asset-groups', label: '素材组管理', end: false },
  { to: '/settings', label: '设置', end: false },
  { to: '/help', label: '帮助', end: false },
] as const;

/** 全局外壳：左侧导航（项目首页 / 素材组管理 / 设置 / 帮助 + 最近项目快捷入口）。 */
export default function AppShell() {
  const projects = useProjectsStore((state) => state.projects);
  const load = useProjectsStore((state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-[var(--sidenav-width)] shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex h-14 items-center gap-2 border-b border-line px-4">
          <span className="text-sm font-semibold tracking-wide text-ink">2D 动画工作台</span>
        </div>
        <nav className="flex flex-col gap-0.5 p-2">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `rounded px-3 py-2 text-sm transition-colors ${
                  isActive ? 'bg-subtle text-ink' : 'text-muted hover:bg-subtle hover:text-ink'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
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
                  剧本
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
