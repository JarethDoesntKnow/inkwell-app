import type { Doc } from 'yjs';
import { graphEdge, type GraphFragment } from '@inkwell/shared/extensions';
import { key, projectShots, shotSources } from '@inkwell/shared/modules/shot-list';
import type { GraphBuildSnapshot } from '../../core/modules/api.js';

export function subscribe(project: Doc, invalidate: () => void) {
  project.on('update', invalidate);
  return () => project.off('update', invalidate);
}

export function build({ project, documents, base }: GraphBuildSnapshot): GraphFragment {
  const nodes: GraphFragment['nodes'] = [];
  const edges: GraphFragment['edges'] = [];
  const existing = new Set(base.nodes.map(node => node.id));
  for (const doc of documents) {
    if (!doc.script) continue;
    const sources = shotSources(doc.script);
    for (const shot of projectShots(project, doc.id, sources).active) {
      const recordId = key([doc.id, shot.id]);
      const id = 'shot:' + recordId;
      const scene = 'scene:' + doc.id + ':' + shot.sceneId;
      nodes.push({
        id, recordId, docId: doc.id, kind: 'shot', label: [shot.label, shot.title || 'Untitled'].filter(Boolean).join(' '),
        exists: true, tags: [], order: 0, sourceLineIds: shot.refs.filter(ref => sources.printable.has(ref.lineId)).map(ref => ref.lineId),
        description: !shot.scene ? 'Source scene unavailable' : shot.flags.length ? 'Needs review' : shot.scene.heading,
      });
      if (existing.has('document:' + doc.id)) edges.push(graphEdge(id, 'document:' + doc.id, 'shot-source'));
      if (existing.has(scene)) edges.push(graphEdge(id, scene, 'shot-source'));
    }
  }
  return { nodes, edges };
}
