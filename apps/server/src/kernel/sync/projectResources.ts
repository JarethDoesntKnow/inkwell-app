import type { Doc } from 'yjs';
import type { Contribution } from '@inkwell/shared/extensions';
import type { Database } from 'better-sqlite3';

export interface ProjectResources extends Contribution {
  collect(doc: Doc): Iterable<string>;
}

let update: ((projectId: string, doc: Doc) => boolean) | undefined;

export function syncProjectResources(projectId: string, doc: Doc) {
  return update?.(projectId, doc) ?? false;
}

/** Index public resource eligibility before serving requests, including existing projects. */
export function installProjectResources({ db, readDoc }: { db: Database; readDoc(name: string): Doc }, indexes: readonly ProjectResources[]) {
  db.exec(`CREATE TABLE IF NOT EXISTS public_project_resources (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    PRIMARY KEY (project_id, namespace, resource_id)
  ) WITHOUT ROWID`);
  const existing = db.prepare('SELECT resource_id FROM public_project_resources WHERE project_id = ? AND namespace = ?');
  const add = db.prepare('INSERT INTO public_project_resources VALUES (?, ?, ?)');
  const remove = db.prepare('DELETE FROM public_project_resources WHERE project_id = ? AND namespace = ? AND resource_id = ?');
  const refresh = (projectId: string, doc: Doc) => {
    let changed = false;
    for (const { id, collect } of indexes) {
      const next = new Set(collect(doc));
      for (const { resource_id } of existing.all(projectId, id) as { resource_id: string }[]) {
        if (next.delete(resource_id)) continue;
        remove.run(projectId, id, resource_id);
        changed = true;
      }
      for (const resourceId of next) {
        add.run(projectId, id, resourceId);
        changed = true;
      }
    }
    return changed;
  };
  db.transaction(() => {
    // Also clear namespaces removed since the last startup.
    db.prepare('DELETE FROM public_project_resources').run();
    // Soft-deleted projects may be restored. The request still checks the project row.
    for (const { id } of db.prepare('SELECT id FROM projects').all() as { id: string }[]) {
      const doc = readDoc('project:' + id);
      try { refresh(id, doc); }
      finally { doc.destroy(); }
    }
  })();
  update = refresh;
}

export function hasProjectResource(db: Database, projectId: string, namespace: string, resourceId: string) {
  return !!db.prepare('SELECT 1 FROM public_project_resources WHERE project_id = ? AND namespace = ? AND resource_id = ?')
    .get(projectId, namespace, resourceId);
}
