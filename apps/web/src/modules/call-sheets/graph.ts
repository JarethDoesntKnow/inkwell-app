import type { Doc } from 'yjs';
import { graphEdge, type GraphFragment } from '@inkwell/shared/extensions';
import { projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import type { GraphBuildSnapshot } from '../../core/modules/api.js';

export function subscribe(project: Doc, invalidate: () => void) {
  project.on('update', invalidate);
  return () => project.off('update', invalidate);
}
export function build({ project, base }: GraphBuildSnapshot): GraphFragment {
  const nodes: GraphFragment['nodes'] = [], edges: GraphFragment['edges'] = [];
  const ids = new Set(base.nodes.map(node => node.id));
  const people = new Map(base.nodes.filter(node => node.kind === 'character').map(node => [node.recordId, node.id]));
  for (const sheet of projectCallSheets(project).sheets) {
    if (sheet.status === 'archived') continue;
    const id = 'call-sheet:' + sheet.id;
    nodes.push({ id, recordId: sheet.id, label: sheet.title || 'Untitled call sheet', kind: 'call-sheet',
      exists: true, tags: [], order: nodes.length });
    const refs = new Set<string>(['shoot-day:' + sheet.dayId]);
    for (const scene of sheet.source.scenes) refs.add('scene:' + scene.docId + ':' + scene.sceneId);
    for (const row of sheet.recipients) for (const character of row.characterIds) {
      const node = people.get(character);
      if (node) refs.add(node);
    }
    for (const ref of refs) if (ids.has(ref)) edges.push(graphEdge(id, ref, 'call-sheet-source'));
  }
  return { nodes, edges };
}
