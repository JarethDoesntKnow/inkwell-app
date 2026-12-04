import { collectProductionGarbage } from '@inkwell/shared/kernel';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  applyOfflineReplay,
  extractOfflineReplay,
  filterOfflineReplay,
  hasOfflineReplay,
  mergeOfflineReplays,
  type DirtyTargets,
  type OfflineReplay,
} from '@inkwell/shared/kernel';
import { ScriptModel } from '../document/ScriptModel.js';

/** `denied`: access was removed and no local edit was lost; `error`: local edits could not be saved. */
export type SyncState = 'offline' | 'connecting' | 'syncing' | 'synced' | 'error' | 'denied' | 'readonly';

let socket: HocuspocusProviderWebsocket | null = null;
function getSocket() {
  if (!socket) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new HocuspocusProviderWebsocket({ url: `${proto}://${location.host}/collab`, autoConnect: true, delay: 1000, minDelay: 1000, maxDelay: 5000, maxAttempts: 0 });
  }
  return socket;
}

export interface Me {
  id: string;
  name: string;
  color: string;
}
let me: Me | null = null;
export function setCollabUser(u: Me | null) {
  me = u;
  for (const c of conns.values()) if (u) c.provider.setAwarenessField('user', { name: u.name, color: u.color, id: u.id });
}

type Listener = () => void;

const dirtyStorageKey = (name: string, generation: string) => `inkwell:dirty:${name}:${generation}`;
const svStorageKey = (name: string, generation: string) => `inkwell:sv:${name}:${generation}`;
const replayMarkerKey = (name: string, generation: string) => `inkwell:has-replay:${name}:${generation}`;
const replayFallbackKey = (name: string, generation: string) => `inkwell:replay:${name}:${generation}`;
const replayRecordKey = (name: string, generation: string) => `${name}:${generation}`;

const REPLAY_DB_NAME = 'inkwell:pending-replays';
const REPLAY_STORE = 'replays';

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array | undefined {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

function openReplayDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = globalThis.indexedDB.open(REPLAY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(REPLAY_STORE)) {
          req.result.createObjectStore(REPLAY_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function hasPersistedReplayMarker(name: string, generation: string): boolean {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    return storage.getItem(replayMarkerKey(name, generation)) === '1' || storage.getItem(replayFallbackKey(name, generation)) !== null;
  } catch {
    return false;
  }
}

async function writePersistedReplay(name: string, generation: string, replay: OfflineReplay): Promise<void> {
  if (!hasOfflineReplay(replay)) {
    await deletePersistedReplay(name, generation);
    return;
  }
  const key = replayRecordKey(name, generation);
  let storedInIdb = false;
  const db = await openReplayDb();
  if (db) {
    storedInIdb = await new Promise<boolean>(resolve => {
      try {
        const tx = db.transaction(REPLAY_STORE, 'readwrite');
        tx.objectStore(REPLAY_STORE).put(replay, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    db.close();
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      if (!storedInIdb) {
        storage.setItem(replayFallbackKey(name, generation), JSON.stringify(replay));
      } else {
        storage.removeItem(replayFallbackKey(name, generation));
      }
      storage.setItem(replayMarkerKey(name, generation), '1');
    }
  } catch { /* ignore storage quota */ }
}

async function readPersistedReplay(name: string, generation: string): Promise<OfflineReplay | null> {
  if (!hasPersistedReplayMarker(name, generation)) return null;
  const key = replayRecordKey(name, generation);
  const db = await openReplayDb();
  if (db) {
    const fromIdb = await new Promise<OfflineReplay | null>(resolve => {
      try {
        const tx = db.transaction(REPLAY_STORE, 'readonly');
        const req = tx.objectStore(REPLAY_STORE).get(key);
        req.onsuccess = () => resolve((req.result as OfflineReplay | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    db.close();
    if (hasOfflineReplay(fromIdb)) return fromIdb;
  }
  try {
    const raw = globalThis.localStorage?.getItem(replayFallbackKey(name, generation));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineReplay;
    return hasOfflineReplay(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function deletePersistedReplay(name: string, generation: string): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(replayMarkerKey(name, generation));
    globalThis.localStorage?.removeItem(replayFallbackKey(name, generation));
  } catch { /* ignore */ }
  const db = await openReplayDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(REPLAY_STORE, 'readwrite');
      tx.objectStore(REPLAY_STORE).delete(replayRecordKey(name, generation));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

function readPersistedDirty(name: string, generation: string): { maps: Map<string, Set<string>>; texts: Set<string>; overflow: boolean; any: boolean } {
  const maps = new Map<string, Set<string>>();
  const texts = new Set<string>();
  try {
    const raw = globalThis.localStorage?.getItem(dirtyStorageKey(name, generation));
    if (!raw) return { maps, texts, overflow: false, any: false };
    const parsed = JSON.parse(raw) as Partial<DirtyTargets>;
    if (parsed.maps && typeof parsed.maps === 'object') {
      for (const [root, keys] of Object.entries(parsed.maps)) {
        if (Array.isArray(keys)) maps.set(root, new Set(keys.filter((k): k is string => typeof k === 'string')));
      }
    }
    if (Array.isArray(parsed.texts)) {
      for (const root of parsed.texts) if (typeof root === 'string') texts.add(root);
    }
    const overflow = !!parsed.overflow;
    const any = overflow || texts.size > 0 || [...maps.values()].some(set => set.size > 0);
    return { maps, texts, overflow, any };
  } catch {
    return { maps, texts, overflow: false, any: false };
  }
}

function writePersistedDirty(name: string, generation: string, maps: Map<string, Set<string>>, texts: Set<string>, overflow: boolean) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const key = dirtyStorageKey(name, generation);
    const hasAny = overflow || texts.size > 0 || [...maps.values()].some(set => set.size > 0);
    if (!hasAny) {
      storage.removeItem(key);
      return;
    }
    const serialized: DirtyTargets = {
      maps: Object.fromEntries([...maps.entries()].filter(([, set]) => set.size > 0).map(([root, set]) => [root, [...set]])),
      texts: [...texts],
      ...(overflow ? { overflow: true } : {}),
    };
    storage.setItem(key, JSON.stringify(serialized));
  } catch {
    try {
      globalThis.localStorage?.setItem(dirtyStorageKey(name, generation), JSON.stringify({ maps: {}, texts: [], overflow: true }));
    } catch { /* ignore storage quota */ }
  }
}

export type ReplacementCheck =
  | { ok: true; replacedDocs: string[] | null }
  | { ok: false };

export async function checkProjectReplacements(projectId: string, sinceGeneration: string): Promise<ReplacementCheck> {
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sync-replacements?since=${encodeURIComponent(sinceGeneration)}`);
    if (!response.ok) return { ok: false };
    const body = await response.json() as { replacedDocs?: unknown };
    if (body.replacedDocs === null) return { ok: true, replacedDocs: null };
    if (!Array.isArray(body.replacedDocs)) return { ok: false };
    return { ok: true, replacedDocs: body.replacedDocs.filter((id): id is string => typeof id === 'string') };
  } catch {
    return { ok: false };
  }
}

export type UploadGenerationVerdict = 'proceed' | 'advance' | 'drop' | 'retry';

export async function evaluateUploadGeneration(
  item: { projectId: string; docId: string; generation?: string },
  currentGeneration: string,
  check: (projectId: string, sinceGeneration: string) => Promise<ReplacementCheck> = checkProjectReplacements,
): Promise<UploadGenerationVerdict> {
  if (!item.generation) {
    return currentGeneration === '0' ? 'proceed' : 'drop';
  }
  if (item.generation === currentGeneration) return 'proceed';
  const result = await check(item.projectId, item.generation);
  if (!result.ok) return 'retry';
  if (result.replacedDocs === null || result.replacedDocs.includes(item.docId)) return 'drop';
  return 'advance';
}

async function fetchReplacedDocs(projectId: string, sinceGeneration: string): Promise<string[] | null> {
  const result = await checkProjectReplacements(projectId, sinceGeneration);
  return result.ok ? result.replacedDocs : null;
}

/**
 * Connection readiness rule shared by all modules:
 * - Never ready when `conn` is missing, replaced (`conn.replacedBy`), `denied`, or `error`.
 * - Ready once this connection has synced with the server in this session (`conn.hasSynced`),
 *   across all non-terminal states (`connecting`, `offline`, `syncing`, `synced`, `readonly`).
 * - When `cachedOffline` is true and `conn.hasSynced` is false, ready while offline or
 *   attempting to reconnect (`conn.state === 'offline' || conn.state === 'connecting'`) if and
 *   only if this document generation previously completed a server sync (`conn.cachedSync`)
 *   and its local IndexedDB store has finished loading (`conn.localLoaded`).
 * - A generation with neither `hasSynced` nor `cachedSync` is never ready (even offline with
 *   an empty loaded local store); once a generation has `cachedSync` and `localLoaded`, it
 *   stays offline-ready through reconnect attempts (`offline` <-> `connecting`) until it is
 *   synced, replaced, denied, or errored.
 */
export function sourceReady(conn: DocConnection | null | undefined, cachedOffline = false): boolean {
  if (!conn || conn.replacedBy || conn.state === 'denied' || conn.state === 'error') return false;
  if (conn.hasSynced) return true;
  return cachedOffline && conn.cachedSync && conn.localLoaded &&
    (conn.state === 'offline' || conn.state === 'connecting');
}

export class DocConnection {
  name: string;
  generation: string;
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  idb: IndexeddbPersistence;
  refs = 0;
  state: SyncState = 'connecting';
  readOnly = false;
  localLoaded = false;
  wasAuthenticated = false;
  hasSynced = false;
  cachedSync = false;
  /** Access ended because the project password changed (unlock again rather than leave). */
  passwordLocked = false;
  /** Local edits the server has not confirmed yet (made offline, or still in flight, including persisted across reloads). */
  private pendingLocal = false;
  private dirtyMaps = new Map<string, Set<string>>();
  private dirtyTexts = new Set<string>();
  private dirtyOverflow = false;
  private pendingReplay: OfflineReplay | null = null;
  private replayLoaded = false;
  private replayApplied = false;
  private applyingReplay = false;
  private replayReady: Promise<void>;
  /** Set when this copy dropped local edits the server refused. */
  lostEdits = false;
  error = '';
  private listeners = new Set<Listener>();
  private model: ScriptModel;

  /** The fresh connection that took over after refused edits were dropped. */
  replacedBy: DocConnection | null = null;

  constructor(
    name: string,
    readOnly = false,
    generation = globalThis.localStorage?.getItem('inkwell:generation:' + name) ?? '0',
    pendingReplay: OfflineReplay | null = null,
  ) {
    this.name = name;
    this.generation = generation;
    this.readOnly = readOnly;
    const restored = readPersistedDirty(name, generation);
    this.dirtyMaps = restored.maps;
    this.dirtyTexts = restored.texts;
    this.dirtyOverflow = restored.overflow;
    this.pendingLocal = restored.any;
    this.cachedSync = Boolean(this.readSyncedSV());

    if (hasOfflineReplay(pendingReplay)) {
      this.pendingReplay = pendingReplay;
      this.replayLoaded = true;
      this.replayReady = Promise.resolve();
    } else if (hasPersistedReplayMarker(name, generation)) {
      this.pendingLocal = true;
      this.replayReady = readPersistedReplay(name, generation).then(r => {
        if (hasOfflineReplay(r)) {
          this.pendingReplay = this.pendingReplay ? mergeOfflineReplays(r!, this.pendingReplay) : r!;
        }
        this.replayLoaded = true;
        if (this.replacedBy || this.replacing) return;
        if (this.provider.isSynced) this.finishSyncAfterReplay();
        else this.emit();
      });
    } else {
      this.replayLoaded = true;
      this.replayReady = Promise.resolve();
    }

    this.ydoc = new Y.Doc({ gcFilter: collectProductionGarbage });
    this.model = new ScriptModel(this.ydoc);
    this.idb = new IndexeddbPersistence(generation === '0' ? `inkwell:${name}` : `inkwell:${name}:${generation}`, this.ydoc);
    this.idb.once('synced', () => {
      this.localLoaded = true;
      if (this.provider.isSynced && this.replayLoaded && !this.provider.hasUnsyncedChanges && !this.pendingReplay) {
        this.clearDirty();
        this.recordSyncedSV();
      }
      this.emit();
      this.model.invalidate();
    });
    this.provider = new HocuspocusProvider({
      name,
      document: this.ydoc,
      websocketProvider: getSocket(),
      token: 'session:' + generation,
      // Replies still in flight for the previous provider belong to its session.
      sessionAwareness: true,
      onStatus: ({ status }) => {
        const fullySynced = this.provider.isSynced && this.replayLoaded && !this.pendingReplay && !this.provider.hasUnsyncedChanges;
        this.state = this.error ? 'error' : status === 'connected' ? (fullySynced ? 'synced' : 'syncing') : status === 'connecting' ? 'connecting' : 'offline';
        if (!this.error && this.readOnly && status === 'connected' && this.provider.isSynced) this.state = 'readonly';
        this.emit();
      },
      onSynced: ({ state }) => {
        if (state) {
          const firstSync = !this.hasSynced;
          this.hasSynced = true;
          this.finishSyncAfterReplay();
          if (firstSync) this.emit();
        }
      },
      onUnsyncedChanges: ({ number }) => {
        if (number === 0 && this.provider.isSynced && this.replayLoaded) {
          if (this.pendingReplay && this.replayApplied) {
            this.clearPendingReplay();
          }
          if (this.localLoaded && !this.pendingReplay) {
            this.clearDirty();
            this.recordSyncedSV();
          }
        }
        // the provider counts its own sync messages too: refused edits are judged on real local edits only
        if (this.state === 'offline' || this.state === 'connecting') return;
        this.state = this.error
          ? 'error'
          : this.readOnly
            ? 'readonly'
            : (number > 0 || !this.replayLoaded || !!this.pendingReplay)
              ? 'syncing'
              : 'synced';
        this.emit();
      },
      onAuthenticated: ({ scope }) => {
        this.wasAuthenticated = true;
        this.readOnly = scope === 'readonly';
        if (this.readOnly && (this.pendingLocal || this.pendingReplay || !this.replayLoaded)) this.refusedEdits();
        this.emit();
      },
      onStateless: ({ payload }) => {
        try {
          const m = JSON.parse(payload) as { type?: string; readOnly?: boolean; revoked?: boolean; locked?: boolean; reason?: string; docId?: string; role?: string; generation?: string; replacedDocs?: string[] };
          if (m.type === 'replacement' && m.generation && m.generation !== generation) {
            return this.replaceGeneration(m.generation, Array.isArray(m.replacedDocs) ? m.replacedDocs : null);
          }
          if (m.type !== 'access') return;
          if (m.revoked) {
            if (this.unsavedEdits()) this.refusedEdits(true, m.reason === 'document-deleted');
            this.clearSyncedSV();
            this.passwordLocked = m.reason === 'project-locked' || !!m.locked;
            this.readOnly = true;
            this.state = 'error';
            this.error = m.reason === 'document-deleted' ? 'document deleted' : 'access revoked';
          } else {
            this.readOnly = !!m.readOnly;
            if (this.readOnly && (this.pendingLocal || this.pendingReplay || !this.replayLoaded)) this.refusedEdits();
            if (this.state === 'synced' || this.state === 'readonly') this.state = this.readOnly ? 'readonly' : 'synced';
          }
          this.emit();
          window.dispatchEvent(new CustomEvent('inkwell:access-changed', { detail: m }));
        } catch {
          /* not ours */
        }
      },
      onAuthenticationFailed: ({ reason }) => {
        if (reason.startsWith('replacement:')) return this.replaceGeneration(reason.slice(12), null);
        this.clearSyncedSV();
        const wasIn = this.wasAuthenticated;
        if (wasIn && this.unsavedEdits()) this.refusedEdits(true, reason === 'document-deleted');
        this.state = 'error';
        this.error = reason;
        this.emit();
        if (reason === 'document-deleted' && /^(doc|comments):/.test(this.name)) {
          window.dispatchEvent(new CustomEvent('inkwell:access-changed', { detail: {
            revoked: true, reason, docId: this.name.split(':')[1],
          } }));
        } else if (wasIn) {
          window.dispatchEvent(new CustomEvent('inkwell:access-changed', { detail: {
            revoked: true, reason, locked: this.passwordLocked,
          } }));
        }
      },
    });
    this.provider.attach();
    if (getSocket().status === 'connected') this.state = 'syncing';
    else if (getSocket().status === 'disconnected') this.state = 'offline';
    if (me) this.provider.setAwarenessField('user', { name: me.name, color: me.color, id: me.id });
    this.ydoc.on('afterTransaction', (tr: Y.Transaction) => {
      // edits from this browser (not from the server or local storage) are pending until confirmed
      // (a change made while this copy knew it was read-only is not an edit anyone could make)
      if (tr.origin === this.provider || tr.origin === this.idb || this.readOnly || !tr.changed.size) return;
      let recorded = false;
      for (const [type, subs] of tr.changed) {
        let top = type as Y.AbstractType<unknown>;
        while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
        let rootName: string | undefined;
        for (const [n, root] of this.ydoc.share) {
          if (root === top) { rootName = n; break; }
        }
        if (!rootName) continue;
        if (top instanceof Y.Map) {
          let set = this.dirtyMaps.get(rootName);
          for (const sub of subs) {
            if (typeof sub !== 'string') continue;
            if (!set) this.dirtyMaps.set(rootName, set = new Set());
            set.add(sub);
            recorded = true;
          }
        } else {
          this.dirtyTexts.add(rootName);
          recorded = true;
        }
      }
      if (recorded) {
        this.pendingLocal = true;
        writePersistedDirty(this.name, this.generation, this.dirtyMaps, this.dirtyTexts, this.dirtyOverflow);
      }
    });
    this.ydoc.on('update', (_u: Uint8Array, origin: unknown) => {
      if (origin !== this.provider && origin !== this.idb && !this.readOnly) this.pendingLocal = true;
      this.model.invalidate();
    });
  }

  private finishSyncAfterReplay() {
    if (!this.provider.isSynced || !this.replayLoaded || this.replacedBy || this.replacing) return;
    if (this.pendingReplay && !this.replayApplied) {
      if (this.readOnly) {
        this.pendingLocal = true;
        this.refusedEdits();
        return;
      }
      if (this.applyingReplay) return;
      this.applyingReplay = true;
      try {
        const applied = applyOfflineReplay(this.ydoc, this.pendingReplay);
        this.replayApplied = true;
        if (!applied && !this.provider.hasUnsyncedChanges) {
          this.clearPendingReplay();
        }
      } finally {
        this.applyingReplay = false;
      }
    }
    if (this.pendingReplay && this.replayApplied && !this.provider.hasUnsyncedChanges) {
      this.clearPendingReplay();
    }
    if (this.localLoaded && !this.provider.hasUnsyncedChanges && !this.pendingReplay) {
      this.clearDirty();
      this.recordSyncedSV();
    }
    if (!this.error) {
      this.state = this.readOnly
        ? 'readonly'
        : (this.provider.hasUnsyncedChanges || !!this.pendingReplay)
          ? 'syncing'
          : 'synced';
    }
    this.emit();
  }

  private clearPendingReplay() {
    this.pendingReplay = null;
    this.replayApplied = false;
    void deletePersistedReplay(this.name, this.generation);
  }

  private recordSyncedSV() {
    this.cachedSync = true;
    try {
      const storage = globalThis.localStorage;
      if (!storage) return;
      const sv = Y.encodeStateVector(this.ydoc);
      storage.setItem(svStorageKey(this.name, this.generation), bytesToBase64(sv));
    } catch { /* ignore storage quota */ }
  }

  private readSyncedSV(): Uint8Array | undefined {
    try {
      const raw = globalThis.localStorage?.getItem(svStorageKey(this.name, this.generation));
      return raw ? base64ToBytes(raw) : undefined;
    } catch {
      return undefined;
    }
  }

  private clearSyncedSV() {
    this.cachedSync = false;
    try { globalThis.localStorage?.removeItem(svStorageKey(this.name, this.generation)); } catch { /* ignore */ }
  }

  private hasDirty(): boolean {
    return this.pendingLocal || this.dirtyOverflow || this.dirtyTexts.size > 0 || [...this.dirtyMaps.values()].some(set => set.size > 0);
  }

  private dirtySnapshot(): DirtyTargets {
    return {
      maps: Object.fromEntries([...this.dirtyMaps.entries()].filter(([, set]) => set.size > 0).map(([root, set]) => [root, [...set]])),
      texts: [...this.dirtyTexts],
      ...(this.dirtyOverflow ? { overflow: true } : {}),
    };
  }

  private clearDirty() {
    this.pendingLocal = false;
    this.dirtyMaps.clear();
    this.dirtyTexts.clear();
    this.dirtyOverflow = false;
    try { globalThis.localStorage?.removeItem(dirtyStorageKey(this.name, this.generation)); } catch { /* ignore */ }
  }

  /** Local edits the server has not confirmed. A read-only copy's provider counts only its own sync messages. */
  private unsavedEdits() {
    return this.pendingLocal || !!this.pendingReplay || !this.replayLoaded || (!this.readOnly && this.provider.hasUnsyncedChanges);
  }

  private refusedEdits(accessRemoved = false, documentDeleted = false) {
    if (!this.error) onOfflineEditsLost(documentDeleted ? 'document-deleted' : 'access');
    this.clearPendingReplay();
    this.clearDirty();
    this.clearSyncedSV();
    if (accessRemoved) {
      this.lostEdits = true;
      this.error = documentDeleted
        ? 'Your offline edits were not saved because the document was deleted.'
        : 'Your offline edits were not saved because your access changed.';
      this.state = 'error';
      // Access is gone: drop the local copy that still holds the refused edits and stop this connection,
      // so restoring access later can't quietly publish them. Reopening loads the server's copy.
      this.idb.clearData().catch(() => {});
      this.provider.destroy();
      return;
    }
    this.replaceConnection(true);
  }

  private replaceGeneration(generation: string, hintedReplacedDocs: string[] | null) {
    if (conns.get(this.name) !== this || this.replacing) return;
    this.replacing = true;
    const prevReadOnly = this.readOnly;
    this.provider.destroy();
    this.state = 'connecting';
    this.readOnly = true;
    this.emit();

    void (async () => {
      await this.replayReady;
      let replay: OfflineReplay | null = null;
      let dropped = false;
      const hadLocal = this.hasDirty();
      const carry = this.pendingReplay;

      if (hadLocal || hasOfflineReplay(carry)) {
        // Wait for IndexedDB to finish loading persisted edits (e.g. after closing and reopening a tab)
        // before inspecting or discarding this document.
        await Promise.race([
          this.idb.whenSynced.catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 3000)),
        ]);
        let replacedDocs: string[] | null = hintedReplacedDocs;
        if (replacedDocs === null && this.name.startsWith('project:')) {
          replacedDocs = await fetchReplacedDocs(this.name.slice('project:'.length), this.generation);
        }
        if (this.name.startsWith('project:') && replacedDocs !== null) {
          const sinceSV = this.readSyncedSV();
          const extracted = hadLocal
            ? extractOfflineReplay(this.ydoc, this.dirtySnapshot(), replacedDocs, sinceSV)
            : { replay: { segments: [] }, dropped: false };
          const filteredCarry = carry
            ? filterOfflineReplay(carry, replacedDocs)
            : { replay: { segments: [] }, dropped: false };
          dropped = extracted.dropped || filteredCarry.dropped;
          const merged = mergeOfflineReplays(filteredCarry.replay, extracted.replay);
          if (hasOfflineReplay(merged)) replay = merged;
        } else {
          dropped = true;
        }
      }

      // Persist salvaged replay for the new generation BEFORE advancing localStorage generation
      // or clearing old dirty state/IDB so reloading mid-replay can never lose edits.
      if (hasOfflineReplay(replay)) {
        await writePersistedReplay(this.name, generation, replay!);
      }
      try { globalThis.localStorage?.setItem('inkwell:generation:' + this.name, generation); } catch { /* ignore */ }
      this.clearPendingReplay();
      this.clearDirty();
      this.clearSyncedSV();
      if (dropped) onOfflineEditsLost('replacement');
      // The old database can be open in another tab. A new generation uses a different store.
      void this.idb.clearData().catch(() => {});
      if (conns.get(this.name) !== this) {
        this.ydoc.destroy();
        return;
      }
      const next = new DocConnection(this.name, prevReadOnly, generation, replay);
      next.refs = this.refs;
      conns.set(this.name, next);
      this.replacedBy = next;
      this.emit();
      this.ydoc.destroy();
    })();
  }

  private replacing = false;
  get canDispatchUpload() {
    return !this.replacing && !this.replacedBy && !this.readOnly && this.localLoaded &&
      this.wasAuthenticated && this.provider.isSynced && this.state === 'synced';
  }
  private replaceConnection(readOnly: boolean, generation?: string) {
    if (this.replacing) return;
    this.replacing = true;
    this.provider.destroy();
    this.state = 'connecting';
    this.readOnly = true;
    this.emit();
    const cleared = this.idb.clearData().catch(() => {});
    // The old database can be open in another tab. A new generation uses a different store.
    void (generation ? Promise.resolve() : cleared).then(() => {
      if (conns.get(this.name) !== this) return;
      const next = new DocConnection(this.name, readOnly, generation);
      next.refs = this.refs;
      conns.set(this.name, next);
      this.replacedBy = next;
      this.emit();
      this.ydoc.destroy();
    });
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  onModel(listener: Listener) {
    return this.model.onChange(listener);
  }
  get script() {
    return this.model.script;
  }
  setBrowserOnline(online: boolean) {
    if (this.error || this.replacing || this.replacedBy) return;
    if (!online) {
      if (this.state !== 'offline') {
        this.state = 'offline';
        this.emit();
      }
      return;
    }
    if (this.state !== 'offline') return;
    const ws = socket;
    if (ws?.status === 'connected' && ws.webSocket?.readyState === 1) {
      const fullySynced = this.provider.isSynced && this.replayLoaded && !this.pendingReplay && !this.provider.hasUnsyncedChanges;
      this.state = this.readOnly && this.provider.isSynced ? 'readonly' : (fullySynced ? 'synced' : 'syncing');
      this.emit();
    }
  }

  get awareness() {
    return this.provider.awareness!;
  }
}

const conns = new Map<string, DocConnection>();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('offline', () => { for (const c of conns.values()) c.setBrowserOnline(false); });
  window.addEventListener('online', () => { for (const c of conns.values()) c.setBrowserOnline(true); });
}

export function acquire(name: string): DocConnection {
  let c = conns.get(name);
  if (!c) {
    c = new DocConnection(name);
    conns.set(name, c);
  }
  c.refs++;
  return c;
}

export function release(name: string) {
  const c = conns.get(name);
  if (!c) return;
  c.refs--;
  if (c.refs <= 0) {
    // keep briefly so quick tab switches don't reconnect
    setTimeout(() => {
      if (c!.refs <= 0 && conns.get(name) === c) {
        c!.provider.destroy();
        void c!.idb.destroy;
        c!.ydoc.destroy();
        conns.delete(name);
      }
    }, 30000);
  }
}

/** The connection that currently stands for `c` (itself, or the one that took over from it). */
export function latestConnection(c: DocConnection): DocConnection {
  while (c.replacedBy) c = c.replacedBy;
  return c;
}

export function peek(name: string): DocConnection | undefined {
  return conns.get(name);
}

export function allConnections() {
  return [...conns.values()];
}

/** Overall sync state across open documents. */
export function globalSync(): SyncState {
  const cs = allConnections().filter((c) => c.refs > 0);
  if (!navigator.onLine) return 'offline';
  if (!cs.length) return socket && socket.status === 'connected' ? 'synced' : 'connecting';
  if (cs.some((c) => c.state === 'error')) return cs.some((c) => c.state === 'error' && c.lostEdits) ? 'error' : 'denied';
  if (cs.some((c) => c.state === 'offline')) return 'offline';
  if (cs.some((c) => c.state === 'connecting')) return 'connecting';
  if (cs.some((c) => c.state === 'syncing')) return 'syncing';
  return 'synced';
}
(globalThis as unknown as { __inkConns: typeof conns }).__inkConns = conns;

let onOfflineEditsLost: (reason: 'access' | 'replacement' | 'document-deleted') => void = () => {};
export function onLostOfflineEdits(notify: typeof onOfflineEditsLost) { onOfflineEditsLost = notify; }
