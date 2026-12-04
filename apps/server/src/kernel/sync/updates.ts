import * as Y from 'yjs';
import { db, now } from '../../db.js';

const CHECKPOINT_EVERY = 200;

export function loadState(name: string): Uint8Array | null {
  const row = db.prepare('SELECT state FROM ydocs WHERE name = ?').get(name) as { state: Buffer } | undefined;
  if (row) return new Uint8Array(row.state);
  // fall back to replaying the update log
  const ups = db.prepare('SELECT update_data FROM doc_updates WHERE name = ? ORDER BY id').all(name) as { update_data: Buffer }[];
  if (!ups.length) return null;
  return Y.mergeUpdates(ups.map((u) => new Uint8Array(u.update_data)));
}

const insertUpdate = db.prepare('INSERT INTO doc_updates(name, ts, user_id, update_data) VALUES (?, ?, ?, ?)');

export function logUpdate(name: string, update: Uint8Array, userId: string | null) {
  const r = insertUpdate.run(name, now(), userId, Buffer.from(update));
  const n = Number(r.lastInsertRowid);
  if (n % CHECKPOINT_EVERY === 0) queueMicrotask(() => checkpoint(name, n));
}

function checkpoint(name: string, upto: number) {
  try {
    const st = replayUpdates(name, upto);
    db.prepare('INSERT OR IGNORE INTO checkpoints(name, upto, state) VALUES (?, ?, ?)').run(name, upto, Buffer.from(Y.encodeStateAsUpdate(st)));
  } catch (e) {
    console.error('checkpoint failed', e);
  }
}

/** Rebuild a document as it was right after update `upto` (inclusive). */
export function replayUpdates(name: string, upto: number): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  const cp = db.prepare('SELECT upto, state FROM checkpoints WHERE name = ? AND upto <= ? ORDER BY upto DESC LIMIT 1').get(name, upto) as { upto: number; state: Buffer } | undefined;
  let from = 0;
  if (cp) {
    Y.applyUpdate(doc, new Uint8Array(cp.state));
    from = cp.upto;
  }
  const ups = db.prepare('SELECT update_data FROM doc_updates WHERE name = ? AND id > ? AND id <= ? ORDER BY id').all(name, from, upto) as { update_data: Buffer }[];
  if (ups.length) Y.applyUpdate(doc, Y.mergeUpdates(ups.map((u) => new Uint8Array(u.update_data))));
  return doc;
}

export function updateMetadata(name: string) {
  return db.prepare('SELECT id, ts, user_id FROM doc_updates WHERE name = ? ORDER BY id').all(name) as { id: number; ts: number; user_id: string | null }[];
}
