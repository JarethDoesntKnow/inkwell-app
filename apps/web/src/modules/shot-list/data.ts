import { useEffect, useMemo, useReducer } from 'react';
import { projectShots, shotSources } from '@inkwell/shared/modules/shot-list';
import { sourceReady, useDoc } from '../../kernel/sync/index.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';
import type { DocConnection } from '../../kernel/sync/index.js';

export function mayEdit(conn: DocConnection | null) {
  const state = useStore.getState();
  const role = state.projects.find(project => project.id === state.projectId)?.role;
  return !!conn && conn.name === 'project:' + state.projectId && !conn.readOnly && !conn.replacedBy &&
    (role === 'owner' || role === 'editor') && conn.wasAuthenticated && conn.state !== 'denied' && conn.state !== 'error';
}

export function useShots(projectId: string | null, docId: string) {
  const script = useModel(useDoc('doc:' + docId));
  const project = useDoc(projectId ? 'project:' + projectId : null);
  const [revision, invalidate] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!project) return;
    project.ydoc.on('update', invalidate);
    invalidate();
    return () => project.ydoc.off('update', invalidate);
  }, [project]);
  const loaded = sourceReady(script, true);
  const model = loaded ? script?.script : undefined;
  const source = useMemo(() => model ? shotSources(model) : null, [model]);
  const projection = useMemo(() => project ? projectShots(project.ydoc, docId, source) : null, [project, docId, source, revision]);
  return { source, projection, project, script };
}
