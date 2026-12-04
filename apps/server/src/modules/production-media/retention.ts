import type { Doc } from 'yjs';
import type { ServerServices } from '../../core/modules/api.js';
import { assetIdValid, removeFiles, type Asset } from './files.js';

export type MediaRetainer = {
  id: string;
  collect(ctx: { db: ServerServices['db']; projectId: string; project: Doc }): Iterable<string>;
};

export const defaultMediaGracePeriodMs = 7 * 24 * 60 * 60 * 1000;

const retainers = new Map<string, MediaRetainer>();

export function registerMediaRetainer(retainer: MediaRetainer) {
  retainers.set(retainer.id, retainer);
}

/** Collect every asset ID retained by any module (frames, live/tombstoned/historical cards, releases, or backups). */
export function collectRetainedMedia(
  db: ServerServices['db'],
  projectId: string,
  project: Doc,
  extraRetained?: Iterable<string>,
) {
  const retained = new Set<string>();
  for (const retainer of retainers.values()) {
    for (const id of retainer.collect({ db, projectId, project })) {
      if (assetIdValid(id)) retained.add(id);
    }
  }
  if (extraRetained) {
    for (const id of extraRetained) {
      if (assetIdValid(id)) retained.add(id);
    }
  }
  return retained;
}

/**
 * Remove only unreferenced project media older than the grace period.
 * Never deletes any blob referenced by Storyboard, Shot List, Mood Boards (including tombstones/history),
 * published releases, or extra retained backup/undo IDs.
 */
export function gcUnreferencedMedia(
  db: ServerServices['db'],
  projectId: string,
  project: Doc,
  options: { now?: number; gracePeriodMs?: number; extraRetained?: Iterable<string> } = {},
) {
  const now = options.now ?? Date.now();
  const gracePeriodMs = options.gracePeriodMs ?? defaultMediaGracePeriodMs;
  const cutoff = now - gracePeriodMs;
  const retained = collectRetainedMedia(db, projectId, project, options.extraRetained);
  const rows = db.prepare('SELECT id, created_at FROM production_media WHERE project_id = ?').all(projectId) as
    (Pick<Asset, 'id'> & { created_at: number })[];
  const removed: string[] = [];
  const del = db.prepare('DELETE FROM production_media WHERE project_id = ? AND id = ?');
  for (const row of rows) {
    if (retained.has(row.id) || row.created_at > cutoff) continue;
    try {
      const result = del.run(projectId, row.id);
      if (result.changes > 0) {
        removeFiles(row.id);
        removed.push(row.id);
      }
    } catch {
      // Foreign-key RESTRICT (e.g. a release asset reference) fail-closes deletion.
    }
  }
  return removed;
}
