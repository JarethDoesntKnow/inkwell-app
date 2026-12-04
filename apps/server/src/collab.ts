import { collectProductionGarbage } from '@inkwell/shared/kernel';
import { foreignRequest } from './origin.js';
import { jsonText } from './safeJson.js';
import { Hocuspocus } from '@hocuspocus/server';
import * as Y from 'yjs';
import { WebSocketServer } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { canEditScripts, db, id, now, projectRole, ROLE_RANK, type DocumentRow, type ProjectRow, type Role, type UserRow } from './db.js';
import { projectAccess, parseCookieHeader, sessionUnlocked, userForToken } from './auth.js';
import { accessVersion, onAccessChange } from './accessVersion.js';
import { DocValidator, docKindOf } from './docValidators.js';
import { touchProject } from './kernel/document/projectRows.js';
import { assertCompleteUpdate, documentValidators, type DocKind } from './kernel/sync/validation.js';
import type { DocumentObserver } from './kernel/sync/observer.js';
import { loadState, logUpdate } from './kernel/sync/updates.js';
import { syncProjectResources } from './kernel/sync/projectResources.js';
import { LineLocks } from './lineLocks.js';

const validationKinds = new WeakMap<Y.Doc, DocKind>();
const documentObservers = new WeakMap<Y.Doc, () => void>();
let observeDocument: DocumentObserver | undefined;

export function installDocumentObserver(observer: DocumentObserver) {
  observeDocument = observer;
}

export interface CollabContext {
  user?: { id: string; name: string; color: string };
  role?: Role;
  accessVersion?: number;
  sessionToken?: string;
  revisionAdmin?: boolean;
  system?: boolean;
  generation?: string;
}

/** Which project a collaborative document belongs to. */
export function projectOfDoc(name: string): { projectId: string; docId?: string; kind: 'doc' | 'comments' | 'chat' | 'project' } | null {
  const [kind, rest] = name.split(':');
  if (kind === 'doc' || kind === 'comments') {
    const d = db.prepare('SELECT project_id FROM documents WHERE id = ? AND deleted = 0').get(rest) as { project_id: string } | undefined;
    return d ? { projectId: d.project_id, docId: rest, kind } : null;
  }
  if (kind === 'chat' || kind === 'project') return { projectId: rest, kind };
  return null;
}

function writeSnapshot(name: string, doc: Y.Doc) {
  const state = Y.encodeStateAsUpdate(doc);
  db.prepare('INSERT INTO ydocs(name, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at').run(name, Buffer.from(state), now());
}

export function saveState(name: string, doc: Y.Doc) {
  db.transaction(() => {
    writeSnapshot(name, doc);
    const p = projectOfDoc(name);
    if (p?.docId) db.prepare('UPDATE documents SET updated_at = ? WHERE id = ?').run(now(), p.docId);
    if (p?.kind === 'project' && db.prepare('SELECT 1 FROM projects WHERE id = ?').get(p.projectId)) {
      syncProjectResources(p.projectId, doc);
    }
    if (p) touchProject(p.projectId);
  })();
}

// ---------------------------------------------------------------------------

const lineLocks = new WeakMap<Y.Doc, LineLocks>();
db.exec(`CREATE TABLE IF NOT EXISTS yclient_owners (
  document TEXT NOT NULL, client INTEGER NOT NULL, user_id TEXT NOT NULL, user_name TEXT NOT NULL,
  PRIMARY KEY(document, client)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS ydoc_generations (name TEXT PRIMARY KEY, generation TEXT NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS ydoc_replacements (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  generation TEXT NOT NULL,
  scope_doc_id TEXT
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_ydoc_replacements_name ON ydoc_replacements(name, seq)`);
const getGeneration = db.prepare('SELECT generation FROM ydoc_generations WHERE name = ?');
export const generationFor = (name: string) =>
  (getGeneration.get(name) as { generation: string } | undefined)?.generation ?? '0';

/** Advance the generation in the same database transaction as the replacement snapshot. */
export function advanceDocumentGeneration(name: string, scopeDocId?: string) {
  const generation = id();
  db.prepare('INSERT OR REPLACE INTO ydoc_generations VALUES (?, ?)').run(name, generation);
  db.prepare('INSERT INTO ydoc_replacements (name, generation, scope_doc_id) VALUES (?, ?, ?)').run(name, generation, scopeDocId ?? null);
  return generation;
}

/**
 * Which script docIds were replaced in `name` strictly after `sinceGeneration`.
 * Returns `[]` if already current, a list of replaced docIds when every intervening
 * replacement was scoped to a script, or `null` if the base generation is unknown
 * or an unscoped replacement occurred.
 */
export function replacedDocsSince(name: string, sinceGeneration: string): string[] | null {
  const current = generationFor(name);
  if (sinceGeneration === current) return [];
  let sinceSeq = 0;
  if (sinceGeneration !== '0') {
    const row = db.prepare('SELECT seq FROM ydoc_replacements WHERE name = ? AND generation = ? ORDER BY seq DESC LIMIT 1')
      .get(name, sinceGeneration) as { seq: number } | undefined;
    if (!row) return null;
    sinceSeq = row.seq;
  }
  const rows = db.prepare('SELECT scope_doc_id FROM ydoc_replacements WHERE name = ? AND seq > ? ORDER BY seq ASC')
    .all(name, sinceSeq) as { scope_doc_id: string | null }[];
  if (!rows.length) return null;
  const docs = new Set<string>();
  for (const row of rows) {
    if (!row.scope_doc_id) return null;
    docs.add(row.scope_doc_id);
  }
  return [...docs];
}

export function notifyDocumentReplacement(name: string, generation: string) {
  const document = hocuspocus.documents.get(name);
  for (const connection of document?.connections.keys() ?? []) {
    connection.readOnly = true;
    const since = (connection.context as CollabContext | undefined)?.generation ?? '0';
    const replacedDocs = name.startsWith('project:') ? replacedDocsSince(name, since) : null;
    connection.sendStateless(jsonText({ type: 'replacement', generation, ...(replacedDocs ? { replacedDocs } : {}) }));
  }
}

const clientOwners = new WeakMap<Y.Doc, Map<number, {id: string; name: string}>>();
const validators = new WeakMap<Y.Doc, DocValidator>();

const needFor = (kind: string): Role => (kind === 'chat' ? 'viewer' : kind === 'comments' ? 'commenter' : 'editor');

/** A user's current access to a collaborative document (the same rules as HTTP), or why there is none. */
function connectionAccess(documentName: string, token: string | undefined):
  { role: Role; revisionAdmin: boolean; readOnly: boolean } |
  { refused: 'project-locked' | 'access-removed' } |
  { refused: 'document-deleted'; docId: string } {
  const session = userForToken(token);
  if (!session) return { refused: 'access-removed' };
  const p = projectOfDoc(documentName);
  const [kind, docId] = documentName.split(':');
  const deleted = !p && (kind === 'doc' || kind === 'comments')
    ? db.prepare('SELECT project_id FROM documents WHERE id = ? AND deleted = 1').get(docId) as { project_id: string } | undefined
    : undefined;
  const projectId = p?.projectId ?? deleted?.project_id;
  if (!projectId) return { refused: 'access-removed' };
  try {
    const { role, revisionAdmin } = projectAccess(projectId, session.user, session.token);
    if (!p) return { refused: 'document-deleted', docId };
    return { role, revisionAdmin, readOnly: ROLE_RANK[role] < ROLE_RANK[needFor(p.kind)] };
  } catch (error) {
    return { refused: (error as { status?: number }).status === 423 ? 'project-locked' : 'access-removed' };
  }
}

/**
 * The project owner or an admin may release a lock whose holder can no longer
 * edit the document: no longer a member, a disabled account, or a role below editing.
 */
function lockReleasePolicy(documentName: string) {
  return (holder: string, userId: string) => {
    const p = projectOfDoc(documentName);
    if (!p || canEditScripts(p.projectId, holder)) return false;
    const admin = (db.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId) as { is_admin: number } | undefined)?.is_admin;
    return projectRole(p.projectId, userId).role === 'owner' || !!admin;
  };
}

export const hocuspocus = new Hocuspocus<CollabContext>({
  name: 'inkwell',
  yDocOptions: { gc: true, gcFilter: collectProductionGarbage },
  quiet: true,
  debounce: 1500,
  maxDebounce: 10000,
  timeout: 30000,
  async onAuthenticate({ documentName, requestHeaders, token, connectionConfig }) {
    // The token is `<auth>:<generation>`. Browsers send `session` as the auth and rely on the cookie;
    // other clients send their session token. Tokens without a generation claim generation 0.
    const split = token.lastIndexOf(':');
    const auth = split < 0 ? token : token.slice(0, split);
    const clientGeneration = split < 0 ? '0' : token.slice(split + 1);
    const cookie = parseCookieHeader(requestHeaders.get('cookie'));
    const s = userForToken(cookie || auth);
    if (!s) throw new Error('unauthorized');
    const version = accessVersion();
    const access = connectionAccess(documentName, s.token);
    if ('refused' in access) throw { reason: access.refused };
    const generation = generationFor(documentName);
    if (clientGeneration !== generation) throw { reason: 'replacement:' + generation };
    connectionConfig.readOnly = access.readOnly;
    return { generation, accessVersion: version, sessionToken: s.token, user: { id: s.user.id, name: s.user.name, color: s.user.color }, role: access.role, revisionAdmin: access.revisionAdmin } satisfies CollabContext;
  },
  async beforeHandleMessage({ connection, context, documentName }) {
    const generation = generationFor(documentName);
    if (context.generation !== generation) {
      connection.readOnly = true;
      const replacedDocs = documentName.startsWith('project:')
        ? replacedDocsSince(documentName, context.generation ?? '0')
        : null;
      connection.sendStateless(jsonText({ type: 'replacement', generation, ...(replacedDocs ? { replacedDocs } : {}) }));
      return;
    }
    if (context.accessVersion === accessVersion()) return;
    const version = accessVersion();
    const access = connectionAccess(documentName, context.sessionToken);
    if ('refused' in access) { connection.readOnly = true; throw new Error('access revoked'); }
    connection.readOnly = access.readOnly;
    context.role = access.role;
    context.revisionAdmin = access.revisionAdmin;
    context.accessVersion = version;
  },
  async beforeSync({ document, documentName, context, type, payload, connection }) {
    if (type === 0 || connection.readOnly || !context.user) return;
    if (context.generation !== generationFor(documentName)) {
      connection.readOnly = true;
      return;
    }
    const owners = clientOwners.get(document);
    if (!owners) return;
    const state = Y.decodeStateVector(Y.encodeStateVector(document));
    const clients = new Set<number>();
    const structs = Y.decodeUpdate(payload).structs.filter(struct => struct.id.clock + struct.length > (state.get(struct.id.client) || 0));
    for (const struct of structs) {
      const owner = owners.get(struct.id.client);
      if (owner && owner.id !== context.user.id) throw new Error('Yjs client belongs to another user');
      if (struct.id.client === document.clientID) throw new Error('Cannot extend the server repair client');
      clients.add(struct.id.client);
    }
    assertCompleteUpdate(document, payload);
    const kind = validationKinds.get(document);
    for (const validator of documentValidators()?.list() ?? []) {
      if (validator.kind === kind) validator.beforeUpdate?.({ name: documentName, document, userId: context.user.id, structs, update: payload, owners });
    }
    db.transaction(() => {
      for (const client of clients) {
        db.prepare('INSERT OR IGNORE INTO yclient_owners VALUES (?, ?, ?, ?)').run(documentName, client, context.user!.id, context.user!.name);
        owners.set(client, context.user!);
      }
    })();
  },
  async onLoadDocument({ document, documentName }) {
    const st = loadState(documentName);
    if (st) Y.applyUpdate(document, st, 'load');
    const kind = docKindOf(documentName, documentName.startsWith('doc:') ? (db.prepare('SELECT kind FROM documents WHERE id = ?').get(documentName.slice(4)) as { kind: string } | undefined)?.kind : undefined);
    if (kind) {
      validationKinds.set(document, kind);
      const owners = new Map<number, {id: string; name: string}>();
      for (const row of db.prepare('SELECT client, user_id, user_name FROM yclient_owners WHERE document = ?').all(documentName) as {client:number; user_id:string; user_name:string}[]) owners.set(row.client, {id:row.user_id, name:row.user_name});
      clientOwners.set(document, owners);
      validators.set(document, new DocValidator(document, kind, { owners, mayModerate: user => {
        const p = projectOfDoc(documentName);
        return !!(db.prepare('SELECT is_admin FROM users WHERE id = ?').get(user.id) as {is_admin:number} | undefined)?.is_admin || !!p && projectRole(p.projectId, user.id).role === 'owner';
      } }));
    }
    if (kind === 'script') lineLocks.set(document, new LineLocks(document, { mayRelease: lockReleasePolicy(documentName) }));
    const onUpdate = observeDocument?.(documentName, document);
    if (onUpdate) documentObservers.set(document, onUpdate);
    return document;
  },
  async onChange({ document, documentName, update, context, transactionOrigin }) {
    if (transactionOrigin === 'load') return;
    try {
      validators.get(document)?.run(context?.user);
      documentObservers.get(document)?.();
      lineLocks.get(document)?.enforce(context?.user?.id, context?.system);
      // comments and chat keep only their current state
      if (documentName.startsWith('project:')) {
        db.transaction(() => {
          logUpdate(documentName, update, (context as CollabContext)?.user?.id ?? null);
          const projectId = documentName.slice('project:'.length);
          if (db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId) && syncProjectResources(projectId, document)) {
            // Keep visibility changes durable even before the debounced save.
            writeSnapshot(documentName, document);
          }
        })();
      } else if (documentName.startsWith('doc:')) {
        logUpdate(documentName, update, (context as CollabContext)?.user?.id ?? null);
      }
    } catch (error) {
      console.error('collaboration update failed', documentName, error);
      // Repair without trusting the failed writer, then refuse further writes.
      try { lineLocks.get(document)?.enforce(); }
      catch (repairError) { console.error('collaboration repair failed', documentName, repairError); }
      for (const connection of document.connections.keys()) {
        connection.readOnly = true;
        connection.close();
      }
    }
  },
  async onStoreDocument({ documentName, document }) {
    saveState(documentName, document);
  },
});

/** Run a server-side change against a live (or freshly loaded) collaborative doc. */
export async function withDoc<T>(name: string, user: UserRow | null, fn: (doc: Y.Doc) => T): Promise<T> {
  const conn = await hocuspocus.openDirectConnection(name, { user: user ? { id: user.id, name: user.name, color: user.color } : undefined, system: !user });
  let out!: T;
  try {
    await conn.transact((doc) => {
      out = fn(doc as unknown as Y.Doc);
    });
  } finally {
    await conn.disconnect();
  }
  return out;
}

/** Keep both live documents open and publish a synchronous change to both. */
export async function withDocumentPair<T>(
  firstName: string, secondName: string, user: UserRow, fn: (first: Y.Doc, second: Y.Doc) => T,
): Promise<T> {
  const context = { user: { id: user.id, name: user.name, color: user.color } };
  const first = await hocuspocus.openDirectConnection(firstName, context);
  try {
    const second = await hocuspocus.openDirectConnection(secondName, context);
    try {
      let result!: T;
      await first.transact(firstDoc => {
        const secondDoc = second.document!;
        secondDoc.transact(() => { result = fn(firstDoc, secondDoc); }, { source: 'local', context });
      });
      return result;
    } finally {
      await second.disconnect();
    }
  } finally {
    await first.disconnect();
  }
}

/** Read-only snapshot of a collaborative doc (live state if loaded, else from storage). */
export function readDoc(name: string): Y.Doc {
  const live = hocuspocus.documents.get(name);
  const doc = new Y.Doc({ gcFilter: collectProductionGarbage });
  if (live) Y.applyUpdate(doc, Y.encodeStateAsUpdate(live));
  else {
    const st = loadState(name);
    if (st) Y.applyUpdate(doc, st);
  }
  return doc;
}

// ---------------------------------------------------------------------------

export function attachCollab(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 50 * 1024 * 1024 });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/collab') {
      socket.destroy();
      return;
    }
    // a page on another site (even another port of this host, whose cookies are shared) can't open a socket
    const protocol = 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http';
    const header = (name: string) => { const v = req.headers[name]; return typeof v === 'string' ? v : undefined; };
    if (foreignRequest(header('origin'), header('sec-fetch-site'), `${protocol}://${req.headers.host ?? ''}`)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const request = new Request(`http://localhost${req.url}`, { headers });
      const conn = hocuspocus.handleConnection(ws as unknown as WebSocket, request);
      ws.on('message', (data: Buffer, isBinary) => {
        if (!isBinary && typeof data === 'string') return;
        try {
          Promise.resolve(conn.handleMessage(new Uint8Array(data as Buffer))).catch((error) => {
            console.error('collaboration message failed', error);
            ws.close(1008, 'Invalid update');
          });
        } catch (error) {
          console.error('collaboration message failed', error);
          ws.close(1008, 'Invalid update');
        }
      });
      ws.on('close', (code, reason) => conn.handleClose({ code, reason: reason.toString() }));
      ws.on('pong', () => conn.touch());
      ws.on('error', () => undefined);
    });
  });
  return wss;
}

export function newDocName(kind: 'doc' | 'comments', docId: string) {
  return `${kind}:${docId}`;
}

export { id as newId };
export type { DocumentRow };

/**
 * Re-evaluate permissions of live collaboration connections for a project
 * (after a role change, removal, or group change). Writes from a demoted user
 * are rejected immediately; the client is told so its editor locks; removed
 * users are disconnected.
 */
export function refreshAccess(projectId: string, userId?: string) {
  const project = db.prepare('SELECT password_hash FROM projects WHERE id = ?').get(projectId) as { password_hash: string | null } | undefined;
  for (const [name, doc] of hocuspocus.documents) {
    const p = projectOfDoc(name);
    if (!p || p.projectId !== projectId) continue;
    const need: Role = p.kind === 'chat' ? 'viewer' : p.kind === 'comments' ? 'commenter' : 'editor';
    for (const conn of [...doc.connections.keys()]) {
      const ctx = conn.context as CollabContext;
      const uid = ctx?.user?.id;
      if (!uid || (userId && uid !== userId)) continue;
      const u = db.prepare('SELECT is_admin, disabled FROM users WHERE id = ?').get(uid) as { is_admin: number; disabled: number } | undefined;
      let { role } = projectRole(projectId, uid);
      if (!role && u?.is_admin) role = 'viewer';
      // the same password check as HTTP (projectAccess) and onAuthenticate
      const locked = !!project?.password_hash && role !== 'owner' && !(ctx.sessionToken && sessionUnlocked(ctx.sessionToken, projectId));
      if (!role || !u || u.disabled || locked) {
        // refuse writes at once, before the connection closes
        conn.readOnly = true;
        try {
          conn.sendStateless(jsonText({ type: 'access', revoked: true, reason: locked && role && u && !u.disabled ? 'project-locked' : 'access-removed' }));
        } catch {
          /* ignore */
        }
        // let the "revoked" message go out before closing
        setTimeout(() => conn.close(), 200);
        continue;
      }
      const readOnly = ROLE_RANK[role] < ROLE_RANK[need];
      const revisionAdmin = projectRole(projectId, uid).revisionAdmin;
      const roleChanged = ctx?.role !== role;
      const revChanged = ctx?.revisionAdmin !== undefined && ctx.revisionAdmin !== revisionAdmin;
      if (ctx) {
        ctx.role = role;
        ctx.revisionAdmin = revisionAdmin;
      }
      if (conn.readOnly !== readOnly || roleChanged || revChanged) {
        conn.readOnly = readOnly;
        try {
          conn.sendStateless(jsonText({ type: 'access', readOnly, role, revisionAdmin, revisionAdminChanged: revChanged }));
        } catch {
          /* ignore */
        }
      }
    }
  }
}

/**
 * Whenever the access version changes (any write to an access table), re-check
 * every open connection, including silent ones that never send: revoked ones
 * are told and closed, so they stop receiving edits too; changed roles are
 * applied and sent to the client.
 */
function recheckConnections() {
  const version = accessVersion();
  for (const [name, doc] of hocuspocus.documents) {
    for (const conn of [...doc.connections.keys()]) {
      const ctx = conn.context as CollabContext | undefined;
      if (!ctx?.user || ctx.system || ctx.accessVersion === version) continue;
      const access = connectionAccess(name, ctx.sessionToken);
      if ('refused' in access) {
        conn.readOnly = true;
        ctx.accessVersion = version;
        try {
          conn.sendStateless(jsonText({ type: 'access', revoked: true, reason: access.refused, ...('docId' in access ? { docId: access.docId } : {}) }));
        } catch {
          /* ignore */
        }
        setTimeout(() => conn.close(), 200);
        continue;
      }
      const roleChanged = ctx.role !== access.role;
      const revChanged = ctx.revisionAdmin !== undefined && ctx.revisionAdmin !== access.revisionAdmin;
      ctx.accessVersion = version;
      ctx.role = access.role;
      ctx.revisionAdmin = access.revisionAdmin;
      if (conn.readOnly !== access.readOnly || roleChanged || revChanged) {
        conn.readOnly = access.readOnly;
        try {
          conn.sendStateless(jsonText({ type: 'access', readOnly: access.readOnly, role: access.role, revisionAdmin: access.revisionAdmin, revisionAdminChanged: revChanged }));
        } catch {
          /* ignore */
        }
      }
    }
  }
}
onAccessChange(recheckConnections);
