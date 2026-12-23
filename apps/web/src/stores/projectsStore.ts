import { create } from 'zustand';
import type { CreateProjectRequest, Project, UpdateProjectRequest } from '@animation/shared';
import { getErrorMessage, projectsApi } from '../lib/api';

interface ProjectsState {
  projects: Project[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  load: () => Promise<void>;
  createProject: (body: CreateProjectRequest) => Promise<Project>;
  updateProject: (projectId: string, body: UpdateProjectRequest) => Promise<Project>;
  removeProject: (projectId: string) => Promise<void>;
  linkGroup: (projectId: string, groupId: string) => Promise<Project>;
  unlinkGroup: (projectId: string, groupId: string) => Promise<Project>;
}

function sortByUpdated(projects: Project[]): Project[] {
  return [...projects].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** 全局项目列表：侧栏与项目首页共享，所有写操作都通过后端后更新本地状态。 */
export const useProjectsStore = create<ProjectsState>()((set, get) => ({
  projects: [],
  loading: false,
  loaded: false,
  error: null,

  load: async () => {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      const projects = await projectsApi.list();
      set({ projects: sortByUpdated(projects), loading: false, loaded: true });
    } catch (cause) {
      set({ loading: false, loaded: true, error: getErrorMessage(cause) });
    }
  },

  createProject: async (body) => {
    const project = await projectsApi.create(body);
    set((state) => ({ projects: sortByUpdated([...state.projects, project]) }));
    return project;
  },

  updateProject: async (projectId, body) => {
    const project = await projectsApi.update(projectId, body);
    set((state) => ({
      projects: sortByUpdated(state.projects.map((item) => (item.id === projectId ? project : item))),
    }));
    return project;
  },

  removeProject: async (projectId) => {
    await projectsApi.remove(projectId);
    set((state) => ({ projects: state.projects.filter((item) => item.id !== projectId) }));
  },

  linkGroup: async (projectId, groupId) => {
    const project = await projectsApi.linkGroup(projectId, groupId);
    set((state) => ({
      projects: sortByUpdated(state.projects.map((item) => (item.id === projectId ? project : item))),
    }));
    return project;
  },

  unlinkGroup: async (projectId, groupId) => {
    const project = await projectsApi.unlinkGroup(projectId, groupId);
    set((state) => ({
      projects: sortByUpdated(state.projects.map((item) => (item.id === projectId ? project : item))),
    }));
    return project;
  },
}));
