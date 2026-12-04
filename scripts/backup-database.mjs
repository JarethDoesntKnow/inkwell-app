// Uses SQLite's online backup API so the server can keep running.
import Database from 'better-sqlite3';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dataDirectory = resolve(process.env.DATA_DIR || 'data');
const backupDirectory = resolve(process.env.DB_BACKUP_DIR || join(dataDirectory, 'database-backups'));
const keep = Number(process.env.DB_BACKUP_KEEP || 14);
if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('DB_BACKUP_KEEP must be a positive integer');
await mkdir(backupDirectory, { recursive: true });
const file = `inkwell-db-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`;
const destination = join(backupDirectory, file);
const temporary = `${destination}.tmp`;
const source = new Database(process.env.DB_FILE || join(dataDirectory, 'inkwell.db'), { readonly: true, fileMustExist: true });
try {
  await source.backup(temporary);
  const copy = new Database(temporary, { fileMustExist: true });
  try {
    // Make the snapshot self-contained, without WAL/SHM sidecar files.
    copy.pragma('journal_mode = DELETE');
    if (copy.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Backup failed SQLite integrity check');
  } finally { copy.close(); }
  await rename(temporary, destination);
} catch (error) {
  await rm(temporary, { force: true });
  throw error;
} finally { source.close(); }
const files = (await readdir(backupDirectory)).filter(name => /^inkwell-db-[\dTZ-]+\.sqlite$/.test(name)).sort().reverse();
for (const old of files.slice(keep)) await rm(join(backupDirectory, old));
console.log(`Database backup saved: ${destination}`);
