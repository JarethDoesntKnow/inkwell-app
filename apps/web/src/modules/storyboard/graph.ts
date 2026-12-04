import type { Doc } from 'yjs';
import { graphEdge, type GraphFragment } from '@inkwell/shared/extensions';
import { key, shotSources } from '@inkwell/shared/modules/shot-list';
import { projectStoryboard } from '@inkwell/shared/modules/storyboard';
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
    const board = projectStoryboard(project, doc.id, sources);
    const shotById = new Map(board.shots.map(shot => [shot.id, shot]));
    for (const frame of board.active) {
      const recordId = key([doc.id, frame.id]);
      const id = 'storyboard-frame:' + recordId;
      const shotId = 'shot:' + key([doc.id, frame.shotId]);
      const owner = shotById.get(frame.shotId);
      const snippet = frame.caption.trim().replace(/\s+/g, ' ').slice(0, 48);
      const label = [frame.label, snippet || (frame.assetId ? 'Image frame' : 'Blank frame')].filter(Boolean).join(' ');
      const description = [owner?.scene?.heading, owner?.title].filter(Boolean).join(' · ');
      nodes.push({
        id, recordId, docId: doc.id, kind: 'storyboard-frame', label,
        exists: true, tags: [], order: frame.ordinal, description,
      });
      if (existing.has(shotId)) edges.push(graphEdge(id, shotId, 'storyboard-frame-shot'));
      if (existing.has('document:' + doc.id)) edges.push(graphEdge(id, 'document:' + doc.id, 'storyboard-frame-shot'));
    }
  }
  return { nodes, edges };
}
