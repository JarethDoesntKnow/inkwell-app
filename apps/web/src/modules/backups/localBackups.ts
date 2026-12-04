/** Locally cached backups: periodic copies of documents kept in IndexedDB on this device. */
import type { ScriptDoc } from '@inkwell/shared/kernel';

export interface LocalBackup {
  key: string;
  docId: string;
  docName: string;
  projectId: string;
  projectName: string;
  kind: string;
  savedAt: number;
  words: number;
  script?: ScriptDoc;
  markdown?: string;
  incomplete?: string;
}

const DB = 'inkwell-local-backups';
const BACKUP_CHANNEL = 'inkwell-local-backups';
const listeners = new Set<() => void>();

export function onLocalBackupsChanged(fn: () => void): () => void {
  listeners.add(fn);
  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BACKUP_CHANNEL);
      bc.onmessage = () => fn();
    } catch { bc = null; }
  }
  return () => {
    listeners.delete(fn);
    bc?.close();
  };
}

function notifyLocalBackupsChanged() {
  for (const fn of listeners) fn();
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const bc = new BroadcastChannel(BACKUP_CHANNEL);
      bc.postMessage('changed');
      bc.close();
    } catch { /* ignore */ }
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore('backups', { keyPath: 'key' });
      s.createIndex('doc', 'docId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

const PER_DOC = 25;

export async function saveLocalBackup(b: Omit<LocalBackup, 'key' | 'savedAt'>) {
  const db = await open();
  const all = await listLocalBackups(b.docId);
  const last = all.find(copy => !copy.incomplete);
  const incomplete = all.filter(copy => copy.incomplete);
  // a new copy when the text or the breakdown kept with it changed
  // a new copy when anything restorable changed: text, settings, tag definitions or the breakdown kept with it
  const sign = (x: Pick<LocalBackup, 'script' | 'markdown'>) => JSON.stringify(x.script ?? x.markdown);
  if (!b.incomplete && last && sign(last) === sign(b) && !incomplete.length) { db.close(); return; }
  const tx = db.transaction('backups', 'readwrite');
  const store = tx.objectStore('backups');
  const rec: LocalBackup = { ...b, key: `${b.docId}:${Date.now()}`, savedAt: Date.now() };
  store.put(rec);
  for (const old of incomplete) store.delete(old.key);
  if (!b.incomplete) for (const old of all.filter(copy => !copy.incomplete).slice(PER_DOC - 1)) store.delete(old.key);
  try {
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    notifyLocalBackupsChanged();
  } finally { db.close(); }
}

export async function listLocalBackups(docId?: string): Promise<LocalBackup[]> {
  const db = await open();
  return new Promise((res) => {
    const tx = db.transaction('backups', 'readonly');
    const req = docId ? tx.objectStore('backups').index('doc').getAll(docId) : tx.objectStore('backups').getAll();
    req.onsuccess = () => res((req.result as LocalBackup[]).sort((a, b) => b.savedAt - a.savedAt));
    req.onerror = () => res([]);
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

export async function deleteLocalBackup(key: string) {
  const db = await open();
  const tx = db.transaction('backups', 'readwrite');
  tx.objectStore('backups').delete(key);
  try {
    await new Promise((r) => (tx.oncomplete = r));
    notifyLocalBackupsChanged();
  } finally { db.close(); }
}
