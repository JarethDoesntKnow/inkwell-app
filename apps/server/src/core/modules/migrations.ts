import type { ServerRegistries, ServerServices } from './api.js';

export function migrateModules(db: ServerServices['db'], registry: ServerRegistries['migrations']) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS module_migrations (
      id TEXT NOT NULL,
      version INTEGER NOT NULL,
      PRIMARY KEY (id, version)
    )`);
    const applied = db.prepare('SELECT version FROM module_migrations WHERE id = ? AND version = ?');
    const record = db.prepare('INSERT INTO module_migrations (id, version) VALUES (?, ?)');
    const migrations = registry.list().slice().sort((a, b) => a.version - b.version);
    for (const migration of migrations) {
      const { id, version } = migration;
      if (!Number.isSafeInteger(version) || version < 1) throw new Error(`${id}: invalid migration version`);
      if (applied.get(id, version)) continue;
      migration.up(db);
      record.run(id, version);
    }
  }).immediate();
}
