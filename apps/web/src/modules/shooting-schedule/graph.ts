import type { Doc } from 'yjs';
import { graphEdge, type GraphFragment } from '@inkwell/shared/extensions';
import { projectSchedule, scheduleDate, scheduleDayFacts } from '@inkwell/shared/modules/shooting-schedule';
import type { GraphBuildSnapshot } from '../../core/modules/api.js';

export function subscribe(project: Doc, invalidate: () => void) {
  project.on('update', invalidate);
  return () => project.off('update', invalidate);
}
export function build({ project, documents, base }: GraphBuildSnapshot): GraphFragment {
  const { boards } = projectSchedule(project, new Map(documents.map(doc => [doc.id, { name: doc.name, script: doc.script ?? undefined }])));
  const nodes: GraphFragment['nodes'] = [], edges: GraphFragment['edges'] = [];
  const existing = new Set(base.nodes.map(node => node.id));
  const byRecord = new Map(base.nodes.flatMap(node => node.recordId ? [[node.kind + ':' + node.recordId, node.id] as const] : []));
  for (const board of boards) {
    const schedule = 'schedule:' + board.id;
    nodes.push({ id: schedule, recordId: board.id, label: board.name, kind: 'schedule', exists: true, tags: [], order: nodes.length });
    for (const day of board.days) {
      if (!day.live) continue;
      const id = 'shoot-day:' + day.id;
      const facts = scheduleDayFacts(day);
      const description = [scheduleDate(day), day.unit, day.timezone, facts.summary, facts.call, ...facts.warnings]
        .filter(Boolean).join(' · ');
      nodes.push({ id, recordId: day.id, label: day.label, kind: 'shoot-day', exists: true, tags: [], order: nodes.length, description });
      const links = new Set<string>([schedule]);
      const add = (key: string | undefined) => { if (key && existing.has(key)) links.add(key); };
      for (const row of day.strips) if (row.status === 'active' && row.ref) {
        add('document:' + row.ref.docId);
        add('scene:' + row.ref.docId + ':' + row.ref.sceneId);
      }
      if (day.location) add(byRecord.get('location:' + day.location.id));
      for (const member of day.totals.cast) if (member.characterId) add(byRecord.get('character:' + member.characterId));
      for (const link of links) edges.push(graphEdge(id, link, 'schedule-source'));
    }
  }
  return { nodes, edges };
}
