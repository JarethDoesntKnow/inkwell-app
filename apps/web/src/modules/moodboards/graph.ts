import type { Doc } from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import type { GraphFragment, GraphNode } from '@inkwell/shared/extensions';
import { moodTargetKey, projectMoodBoards, type MoodTarget } from '@inkwell/shared/modules/moodboards';
import type { GraphBuildSnapshot } from '../../core/modules/api.js';

export function targetForNode(node: GraphNode): MoodTarget | undefined {
  if (node.kind === 'scene' && node.docId && node.recordId) return { kind: 'scene', docId: node.docId, sceneId: node.recordId };
  if ((node.kind === 'character' || node.kind === 'location') && node.recordId) return { kind: node.kind, id: node.recordId };
  return undefined;
}

export function subscribe(project: Doc, update: () => void) {
  project.on('update', update);
  return () => project.off('update', update);
}

export function build({ project, base }: GraphBuildSnapshot): GraphFragment {
  const nodes: GraphFragment['nodes'] = [], edges: GraphFragment['edges'] = [];
  const targets = new Map<string, string>();
  for (const node of base.nodes) {
    const target = targetForNode(node);
    if (target) targets.set(moodTargetKey(target), node.id);
  }
  for (const board of projectMoodBoards(project).boards) {
    const id = 'mood-board:' + board.id;
    nodes.push({ id, recordId: board.id, label: board.name || 'Unnamed board', kind: 'mood-board', exists: true, tags: [], order: nodes.length });
    for (const link of board.links) {
      const target = link.target && targets.get(moodTargetKey(link.target));
      if (target) edges.push({ id: tupleKey(['moodboards.link', id, target]), source: id, target, kind: 'moodboards.link' });
    }
  }
  return { nodes, edges };
}
