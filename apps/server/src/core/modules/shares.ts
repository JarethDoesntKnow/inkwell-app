import { publicProjectFields, publicDocumentFields } from '@inkwell/shared/kernel';
import { randomBytes } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { numberField, textField } from '../../body.js';
import { now, type DocumentRow, type ProjectRow } from '../../db.js';
import type { Contribution, Registry } from '@inkwell/shared/extensions';
import type { ServerServices } from './services.js';

interface ShareLinkRow {
  token: string;
  project_id: string;
  kind: string;
  doc_id: string | null;
  resource_id: string | null;
  label: string;
  created_by: string | null;
  created_at: number;
  expires_at: number | null;
  revoked: number;
  views: number;
  last_viewed_at: number | null;
}

interface ShareContext {
  readonly projectId: string;
  readonly doc: Readonly<Pick<DocumentRow, 'id' | 'name' | 'kind'>> | null;
  readProject(): ReturnType<ServerServices['readDoc']>;
  readDocument(): ReturnType<ServerServices['readDoc']> | null;
}

export interface ShareKind extends Contribution {
  label: string;
  needsDoc: boolean;
  validateResource?(ctx: Pick<ShareContext, 'projectId' | 'doc'>, resourceId: string | null): boolean;
  resolve(ctx: ShareContext, resourceId: string | null): unknown | Promise<unknown>;
  allowsMedia?(data: unknown, assetId: string): boolean;
}

const GONE = 'This link is not valid. It may have been turned off or expired.';
const gone = () => new HTTPException(404, { message: GONE });

export function createShareService({ db, readDoc }: Pick<ServerServices, 'db' | 'readDoc'>, kinds: Registry<ShareKind>) {
  const view = (link: ShareLinkRow) => ({
    token: link.token,
    url: `/share/${link.token}`,
    kind: link.kind,
    kindLabel: kinds.get(link.kind)?.label || link.kind,
    docId: link.doc_id,
    resourceId: link.resource_id,
    label: link.label,
    createdAt: link.created_at,
    expiresAt: link.expires_at,
    views: link.views,
    lastViewedAt: link.last_viewed_at,
  });
  const getLink = (token: string) => db.prepare('SELECT * FROM share_links WHERE token = ?').get(token) as ShareLinkRow | undefined;
  const getDocument = (projectId: string, docId: string | null) => db.prepare(
    "SELECT id, name, kind FROM documents WHERE id = ? AND project_id = ? AND deleted = 0 AND kind = 'script'",
  ).get(docId, projectId) as ShareContext['doc'] | undefined;
  const context = (projectId: string, doc: ShareContext['doc']): ShareContext => ({
    projectId,
    doc,
    readProject: () => readDoc(`project:${projectId}`),
    readDocument: () => doc ? readDoc(`doc:${doc.id}`) : null,
  });
  function active(token: string) {
    const link = /^[\w-]{20,64}$/.test(token) ? getLink(token) : undefined;
    if (!link || link.revoked || (link.expires_at && link.expires_at <= now())) throw gone();
    const project = db.prepare('SELECT name FROM projects WHERE id = ? AND deleted = 0').get(link.project_id) as Pick<ProjectRow, 'name'> | undefined;
    const def = kinds.get(link.kind);
    if (!project || !def) throw gone();
    const doc = def.needsDoc ? getDocument(link.project_id, link.doc_id) : null;
    if (def.needsDoc && !doc) throw gone();
    const ctx = context(link.project_id, doc ?? null);
    if (def.validateResource && !def.validateResource({ projectId: ctx.projectId, doc: ctx.doc }, link.resource_id)) throw gone();
    return { link, project, def, doc, ctx };
  }
  return {
    async mediaProject(token: string, assetId: string, available: (projectId: string) => boolean) {
      const { link, def, ctx } = active(token);
      if (!def.allowsMedia || !available(link.project_id)) throw gone();
      if (!def.allowsMedia(await def.resolve(ctx, link.resource_id), assetId)) throw gone();
      active(token);
      return link.project_id;
    },
    list(projectId: string) {
      const rows = db.prepare('SELECT * FROM share_links WHERE project_id = ? AND revoked = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC').all(projectId, now()) as ShareLinkRow[];
      return rows.map(view);
    },
    create(projectId: string, userId: string, body: Record<string, unknown>) {
      const kind = textField(body, 'kind', 40);
      const def = kinds.get(kind);
      if (!def) throw new HTTPException(400, { message: 'This cannot be shared with a link' });
      const doc = def.needsDoc ? getDocument(projectId, textField(body, 'docId', 100)) : null;
      if (def.needsDoc && !doc) throw new HTTPException(404, { message: 'Document not found' });
      const expiresDays = numberField(body, 'expiresDays');
      if (expiresDays != null && (expiresDays <= 0 || expiresDays > 3650)) throw new HTTPException(400, { message: 'Expiry must be between 1 and 3650 days' });
      const resource = textField(body, 'resourceId', 200) || null;
      const label = textField(body, 'label', 120);
      if (def.validateResource && !def.validateResource({ projectId, doc: doc ?? null }, resource)) throw new HTTPException(404, { message: 'Resource not found' });
      const token = randomBytes(24).toString('base64url');
      db.prepare('INSERT INTO share_links(token, project_id, kind, doc_id, resource_id, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        token, projectId, kind, doc?.id ?? null, resource, label, userId, now(),
        expiresDays != null ? now() + Math.round(expiresDays * 86400_000) : null,
      );
      return view(getLink(token)!);
    },
    revoke(projectId: string, token: string) {
      const result = db.prepare('UPDATE share_links SET revoked = 1 WHERE token = ? AND project_id = ? AND revoked = 0').run(token, projectId);
      if (!result.changes) throw new HTTPException(404, { message: 'Share link not found' });
    },
    async resolve(token: string) {
      const { link, project, def, doc, ctx } = active(token);
      let data: unknown;
      try {
        data = await def.resolve(ctx, link.resource_id);
      } catch (error) {
        if (error instanceof HTTPException && error.status === 404) throw gone();
        throw error;
      }
      active(token);
      db.prepare('UPDATE share_links SET views = views + 1, last_viewed_at = ? WHERE token = ?').run(now(), token);
      return { kind: link.kind, kindLabel: def.label, label: link.label, project: publicProjectFields.pick(project), document: doc ? publicDocumentFields.pick(doc) : null, expiresAt: link.expires_at, data };
    },
  };
}
export type ShareService = ReturnType<typeof createShareService>;
