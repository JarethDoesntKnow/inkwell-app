import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import * as Y from 'yjs';
import { allLines, lineText, type Line } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { diffDocs, diffSummary } from '@inkwell/shared/kernel/document/diff';
import type { Env } from '../../auth.js';
import { readDoc, withDoc } from '../../collab.js';
import { projectBody } from '../../core/http/projectBody.js';
import { db, id, now } from '../../db.js';
import { docAccess, writeDocAccess } from '../../kernel/document/repository.js';
import { replayUpdates as stateAt } from '../../kernel/sync/updates.js';
import { readMind } from '../../safeJson.js';
import { sessionsFor } from './query.js';

export const historyRoutes = new Hono<Env>();

function resolveRef(docId: string, ref: string): Y.Doc {
  const name = `doc:${docId}`;
  if (!ref || ref === 'live') return readDoc(name);
  if (ref.startsWith('u')) return stateAt(name, Number(ref.slice(1)));
  if (ref.startsWith('s')) {
    const s = db.prepare('SELECT state FROM snapshots WHERE id = ? AND doc_id = ?').get(ref.slice(1), docId) as { state: Buffer } | undefined;
    if (!s) throw new HTTPException(404, { message: 'Snapshot not found' });
    const y = new Y.Doc();
    Y.applyUpdate(y, new Uint8Array(s.state));
    return y;
  }
  throw new HTTPException(400, { message: 'Bad version reference' });
}

function docContent(kind: string, y: Y.Doc) {
  if (kind === 'notes') return { markdown: y.getText('md').toString() };
  if (kind === 'mindmap') return { mind: readMind(y) };
  return { script: ydocToScript(y) };
}

historyRoutes.get('/docs/:id/history', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  // the timeline is unbounded: it is paged ("before" = oldest update id already shown)
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit')) || 100));
  const before = Number(c.req.query('before')) || Infinity;
  const page = sessionsFor(`doc:${doc.id}`, limit + 1, before);
  const hasMore = page.length > limit;
  const sessions = page.slice(0, limit);
  const totalEdits = (db.prepare('SELECT COUNT(*) AS n FROM doc_updates WHERE name = ?').get(`doc:${doc.id}`) as { n: number }).n;
  const names = new Map((db.prepare('SELECT id, name, color FROM users').all() as { id: string; name: string; color: string }[]).map((u) => [u.id, u]));
  const snapshots = db.prepare('SELECT id, name, kind, user_id AS userId, created_at AS createdAt, upto FROM snapshots WHERE doc_id = ? ORDER BY created_at DESC').all(doc.id);
  return c.json({ sessions: sessions.map((s) => ({ ...s, users: s.users.map((u) => names.get(u) || { id: u, name: 'Unknown', color: '#888' }) })), snapshots, hasMore, totalEdits });
});

/** Every single update inside a range (one editing session), for scrubbing update by update. */
historyRoutes.get('/docs/:id/history/steps', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  const from = Number(c.req.query('from')) || 0;
  const to = Number(c.req.query('to')) || 0;
  const rows = db.prepare('SELECT id, ts, user_id AS userId FROM doc_updates WHERE name = ? AND id >= ? AND id <= ? ORDER BY id').all(`doc:${doc.id}`, from, to) as { id: number; ts: number; userId: string | null }[];
  return c.json({ steps: rows });
});

historyRoutes.get('/docs/:id/version/:ref', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  return c.json(docContent(doc.kind, resolveRef(doc.id, c.req.param('ref'))));
});

historyRoutes.get('/docs/:id/compare', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  const a = resolveRef(doc.id, c.req.query('a') || 'live');
  const b = resolveRef(doc.id, c.req.query('b') || 'live');
  if (doc.kind === 'notes') return c.json({ a: a.getText('md').toString(), b: b.getText('md').toString() });
  const sa = ydocToScript(a);
  const sb = ydocToScript(b);
  const diff = diffDocs(sa, sb);
  return c.json({ diff, summary: diffSummary(diff) });
});

historyRoutes.post('/docs/:id/restore', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  const old = resolveRef(doc.id, String(b.ref));
  try {
    await withDoc(`doc:${doc.id}`, c.get('user'), (y) => {
      writeDocAccess(c, doc.id, 'editor');
      if (doc.kind === 'notes') {
        const t = y.getText('md');
        t.delete(0, t.length);
        t.insert(0, old.getText('md').toString());
      } else if (doc.kind === 'mindmap') {
        const m = y.getMap('mind');
        const om = readMind(old);
        for (const k of [...m.keys()]) m.delete(k);
        for (const [k, v] of Object.entries(om)) m.set(k, v);
      } else replaceScriptInYdoc(y, ydocToScript(old));
    });
  } finally { old.destroy(); }
  return c.json({ ok: true });
});

historyRoutes.get('/docs/:id/snapshots', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  return c.json({ snapshots: db.prepare('SELECT id, name, kind, user_id AS userId, created_at AS createdAt, upto FROM snapshots WHERE doc_id = ? ORDER BY created_at DESC').all(doc.id) });
});

historyRoutes.post('/docs/:id/snapshots', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'), 'commenter');
  const y = readDoc(`doc:${doc.id}`);
  const upto = (db.prepare('SELECT MAX(id) AS m FROM doc_updates WHERE name = ?').get(`doc:${doc.id}`) as { m: number | null }).m || 0;
  const sid = id('s');
  const name = String(b.name || `Draft ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`).slice(0, 120);
  db.prepare('INSERT INTO snapshots(id, doc_id, name, kind, user_id, created_at, upto, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sid, doc.id, name, b.kind === 'revision' ? 'revision' : 'manual', c.get('user').id, now(), upto, Buffer.from(Y.encodeStateAsUpdate(y)));
  return c.json({ snapshot: { id: sid, name, createdAt: now(), upto } });
});

historyRoutes.patch('/docs/:id/snapshots/:sid', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  db.prepare('UPDATE snapshots SET name = ? WHERE id = ? AND doc_id = ?').run(String(b.name || 'Draft'), c.req.param('sid'), doc.id);
  return c.json({ ok: true });
});

historyRoutes.delete('/docs/:id/snapshots/:sid', (c) => {
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  db.prepare('DELETE FROM snapshots WHERE id = ? AND doc_id = ?').run(c.req.param('sid'), doc.id);
  return c.json({ ok: true });
});

/** Earlier versions of a single line (for per-line "revert to previous draft"). */
historyRoutes.get('/docs/:id/lines/:lineId/versions', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  const lineId = c.req.param('lineId');
  const cur = [...allLines(ydocToScript(readDoc(`doc:${doc.id}`)))].find((l) => l.id === lineId);
  const curText = cur ? lineText(cur, { includeDeleted: true }) : null;
  const out: { label: string; when: number; ref: string; type: string; runs: Line['runs']; text: string }[] = [];
  const seen = new Set<string>(curText != null ? [curText] : []);
  const snaps = db.prepare('SELECT id, name, created_at, state FROM snapshots WHERE doc_id = ? ORDER BY created_at DESC LIMIT 30').all(doc.id) as { id: string; name: string; created_at: number; state: Buffer }[];
  for (const s of snaps) {
    const y = new Y.Doc();
    Y.applyUpdate(y, new Uint8Array(s.state));
    const l = [...allLines(ydocToScript(y))].find((x) => x.id === lineId);
    if (!l) continue;
    const t = lineText(l, { includeDeleted: true });
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ label: s.name, when: s.created_at, ref: 's' + s.id, type: l.type, runs: l.runs, text: lineText(l) });
  }
  for (const s of sessionsFor(`doc:${doc.id}`, 40).slice(1)) {
    const y = stateAt(`doc:${doc.id}`, s.to);
    const l = [...allLines(ydocToScript(y))].find((x) => x.id === lineId);
    if (!l) continue;
    const t = lineText(l, { includeDeleted: true });
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ label: new Date(s.end).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }), when: s.end, ref: 'u' + s.to, type: l.type, runs: l.runs, text: lineText(l) });
  }
  return c.json({ current: curText, versions: out.sort((a, b) => b.when - a.when) });
});
