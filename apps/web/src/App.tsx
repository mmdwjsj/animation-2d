import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import AppShell from './components/AppShell';
import AssetGroupsPage from './pages/AssetGroupsPage';
import CharacterEditorPage from './pages/CharacterEditorPage';
import SceneEditorPage from './pages/SceneEditorPage';
import PropEditorPage from './pages/PropEditorPage';
import HelpPage from './pages/HelpPage';
import NotFoundPage from './pages/NotFoundPage';
import ProjectHomePage from './pages/ProjectHomePage';
import ScriptPage from './pages/ScriptPage';
import SettingsPage from './pages/SettingsPage';
import WorkbenchPage from './pages/WorkbenchPage';

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <ProjectHomePage /> },
      { path: 'asset-groups', element: <AssetGroupsPage /> },
      { path: 'library/characters/:assetId', element: <CharacterEditorPage /> },
      { path: 'library/scenes/:assetId', element: <SceneEditorPage /> },
      { path: 'library/props/:assetId', element: <PropEditorPage /> },
      { path: 'projects/:projectId/script', element: <ScriptPage /> },
      { path: 'help', element: <HelpPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  // 工作台按 PRD 7.1 为全屏工作模式，使用自己的顶部工具栏，不套用全局侧栏
  { path: '/projects/:projectId', element: <WorkbenchPage /> },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
