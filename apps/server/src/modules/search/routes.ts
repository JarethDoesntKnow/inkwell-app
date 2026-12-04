import { Hono } from 'hono';
import type { Registry } from '@inkwell/shared/extensions';
import { projectAccess, type Env } from '../../auth.js';
import { readDoc } from '../../collab.js';
import type { DocumentRow, DocumentTextAdapter } from '../../core/modules/api.js';
import { searchableDocuments } from '../../kernel/document/repository.js';

export function createSearchRoutes(textAdapters: () => Registry<DocumentTextAdapter>) {
  const routes = new Hono<Env>();
  routes.get('/projects/:id/search', (c) => {
    const a = projectAccess(c.req.param('id'), c.get('user'), c.get('session'));
    const q = (c.req.query('q') || '').trim().toLowerCase();
    if (q.length < 2) return c.json({ results: [] });
    const byKind = new Map<DocumentRow['kind'], DocumentTextAdapter>(textAdapters().list().map(adapter => [adapter.kind, adapter]));
    const docs = searchableDocuments(a.project.id);
    const results: { docId: string; docName: string; kind: string; lineId?: string; type?: string; text: string; index: number }[] = [];
    for (const d of docs) {
      if (d.name.toLowerCase().includes(q)) results.push({ docId: d.id, docName: d.name, kind: d.kind, text: d.name, index: 0 });
      const y = readDoc(`doc:${d.id}`);
      for (const line of byKind.get(d.kind)?.lines(y) ?? []) {
        if (line.text.toLowerCase().includes(q)) {
          results.push({ docId: d.id, docName: d.name, kind: d.kind, ...line, text: line.text.slice(0, 200) });
        }
      }
      if (results.length > 300) break;
    }
    return c.json({ results });
  });
  return routes;
}
