import type { Migration } from '../../core/modules/api.js';

export const shareMigration: Migration = {
  id: 'share.links',
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS share_links (
        token TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        doc_id TEXT,
        resource_id TEXT,
        label TEXT NOT NULL DEFAULT '',
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        revoked INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        last_viewed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS share_links_project ON share_links(project_id);
    `);
  },
};
