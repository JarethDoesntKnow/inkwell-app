import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
const s = useStore.getState;

export async function refreshProjects() {
  const r = await api<{ projects: ReturnType<typeof s>['projects'] }>('projects');
  useStore.setState({ projects: r.projects });
  try {
    localStorage.setItem('cache:/api/projects', JSON.stringify(r));
  } catch {
    /* ignore */
  }
}
export async function refreshProject() {
  const pid = s().projectId;
  if (!pid) return;
  try {
    const r = await api<{ project: ReturnType<typeof s>['projects'][number] }>(`projects/${pid}`);
    useStore.setState({ projects: s().projects.map((p) => (p.id === pid ? r.project : p)).concat(s().projects.some((p) => p.id === pid) ? [] : [r.project]) });
  } catch (e) {
    void e;
  }
}
