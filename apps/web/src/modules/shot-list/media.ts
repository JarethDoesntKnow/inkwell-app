import { useEffect, useState } from 'react';
import { isUuid } from '@inkwell/shared/modules/shot-list';
import { evaluateUploadGeneration, type DocConnection } from '../../kernel/sync/index.js';
import { mayEdit } from './data.js';
import { useStore } from '../../lib/store.js';
import { attachUpload } from './attachment.js';
import { edit } from './history.js';

type Upload = { id: string; userId: string; projectId: string; docId: string; shotId: string; file: File; generation?: string; uploadedAssetId?: string };
let database: Promise<IDBDatabase> | undefined;
function db() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('inkwell-production-uploads', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('uploads', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function access<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = database.transaction('uploads', mode);
    const operation = request(tx.objectStore('uploads'));
    tx.oncomplete = () => resolve(operation.result);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

const changes = new EventTarget();
const pending = new Map<string, AbortController>();
const failures: Record<string, string> = {};
const checkedGenerations = new Map<string, string>();
export function useUploads(projectId: string, docId: string, conn: DocConnection | null, error: (message: string) => void) {
  const userId = useStore(state => state.me?.id);
  const [rows, setRows] = useState<Upload[]>([]);
  const [, render] = useState(0);

  async function remove(id: string) {
    pending.get(id)?.abort();
    await access('readwrite', store => store.delete(id));
    delete failures[id];
    checkedGenerations.delete(id);
    changes.dispatchEvent(new Event('queue'));
  }

  async function persist(item: Upload) {
    await access('readwrite', store => store.put(item));
    changes.dispatchEvent(new Event('queue'));
  }

  const ready = () => !!conn?.canDispatchUpload && mayEdit(conn) &&
    conn.name === 'project:' + projectId;

  async function upload(item: Upload, manual = false) {
    if (!conn || !ready() || !navigator.onLine || pending.has(item.id) ||
        item.projectId !== projectId || item.docId !== docId || useStore.getState().me?.id !== item.userId) return;
    const blocked = failures[item.id];
    if (!manual && blocked && checkedGenerations.get(item.id) === conn.generation) return;
    const controller = new AbortController();
    pending.set(item.id, controller);
    changes.dispatchEvent(new Event('queue'));
    try {
      const queuedItem = await access('readonly', store => store.get(item.id)) as Upload | undefined;
      if (!queuedItem || controller.signal.aborted || !ready()) return;
      const generation = conn.generation;
      const verdict = await evaluateUploadGeneration(item, generation);
      if (controller.signal.aborted || !ready()) return;
      if (verdict === 'drop') {
        await remove(item.id);
        useStore.getState().toast('A queued image upload was discarded because its script was restored.', 'error');
        return;
      }
      checkedGenerations.set(item.id, generation);
      if (verdict === 'retry') throw new Error('Could not check whether this script was restored. Retry the upload.');

      if (!manual && blocked) return;
      delete failures[item.id];
      let assetId = manual ? undefined : queuedItem.uploadedAssetId;
      if (!assetId) {
        const form = new FormData();
        form.set('file', item.file);
        form.set('docId', item.docId);
        const response = await fetch(mediaUrl(item.projectId), {
          method: 'POST', body: form, headers: { 'Idempotency-Key': item.id }, signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        const received: unknown = result?.assetId;
        if (!response.ok || !isUuid(received)) throw new Error(result?.error || result?.message || 'The image could not be uploaded.');
        assetId = received;
      }
      const queued = await access('readonly', store => store.get(item.id)) as Upload | undefined;
      if (controller.signal.aborted || !queued) return;
      if (!queued.uploadedAssetId) await persist({ ...queued, uploadedAssetId: assetId });
      if (controller.signal.aborted) return;
      if (!mayEdit(conn) || useStore.getState().me?.id !== item.userId) {
        throw new Error('Editing access changed. The uploaded image has not been attached.');
      }
      if (!ready()) return;
      const uploadedAssetId = assetId;
      edit(conn.ydoc, item.docId, origin => attachUpload(conn.ydoc, { ...item, assetId: uploadedAssetId }, () =>
        mayEdit(conn) && useStore.getState().me?.id === item.userId, origin));
      await remove(item.id);
    } catch (exception) {
      if (!controller.signal.aborted) failures[item.id] = (exception as Error).message;
    } finally {
      pending.delete(item.id);
      changes.dispatchEvent(new Event('queue'));
    }
  }

  useEffect(() => {
    let live = true;
    const load = () => {
      render(value => value + 1);
      void access('readonly', store => store.getAll()).then(items => {
        if (live) setRows((items as Upload[]).filter(item => item.projectId === projectId && item.docId === docId && item.userId === userId));
      }).catch(() => {});
    };
    load();
    changes.addEventListener('queue', load);
    return () => { live = false; changes.removeEventListener('queue', load); };
  }, [docId, projectId, userId]);

  const editable = mayEdit(conn);
  const connected = ready();
  useEffect(() => {
    const retry = () => {
      if (editable && connected) for (const item of rows) void upload(item);
    };
    retry();
    addEventListener('online', retry);
    return () => removeEventListener('online', retry);
    // Queue rows are reloaded after changes. Existing requests are keyed by attachment ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, editable, connected, conn]);

  return {
    rows, failures, pending,
    retry(item: Upload) { void upload(item, true); },
    cancel(id: string) { void remove(id).catch(() => error('Could not remove the queued upload.')); },
    async add(shotId: string, file: File) {
      if (!editable || !userId || !conn) return;
      if (!file.size || file.size > 10 * 1024 * 1024) return error('Choose an image up to 10 MiB.');
      const item = { id: crypto.randomUUID(), userId, projectId, docId, shotId, file, generation: conn.generation };
      try {
        await access('readwrite', store => store.add(item));
        changes.dispatchEvent(new Event('queue'));
      } catch { error('Could not queue this image. Check available browser storage.'); }
    },
  };
}

export function useLocalPreview(file: File) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

export function mediaUrl(projectId: string, assetId?: string) {
  const base = '/api/projects/' + encodeURIComponent(projectId) + '/production-media';
  return assetId ? base + '/' + encodeURIComponent(assetId) + '?variant=thumb' : base;
}
