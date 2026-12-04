import { useEffect, useMemo, useState } from 'react';
import { isUuid } from '@inkwell/shared/modules/shot-list';
import { evaluateUploadGeneration, type DocConnection } from '../../kernel/sync/index.js';
import { uploadStorage } from '../../kernel/sync/uploadStorage.js';
import { useStore } from '../../lib/store.js';
import { applyFrameUpload } from './attachment.js';
import { mayEdit } from './data.js';
import { edit } from './history.js';

export type FrameUpload = {
  id: string;
  userId: string;
  projectId: string;
  docId: string;
  frameId: string;
  chosenAt?: number;
  expectedAssetId: string | null;
  assetOperation?: string;
  file: File;
  generation?: string;
  uploadedAssetId?: string;
};

const access = uploadStorage('inkwell-storyboard-uploads');

const changes = new EventTarget();
const pending = new Map<string, AbortController>();
const failures: Record<string, string> = {};
const checkedGenerations = new Map<string, string>();
const conflicts: Record<string, string> = {};

const pendingUploadLabel = 'Pending upload';

export function useFrameUploads(projectId: string, docId: string, conn: DocConnection | null, error: (message: string) => void = () => {}, canEdit = true) {
  const userId = useStore(state => state.me?.id);
  const [storedRows, setRows] = useState<FrameUpload[]>([]);
  const rows = useMemo(() => storedRows.filter(item =>
    item.projectId === projectId && item.docId === docId && item.userId === userId), [storedRows, projectId, docId, userId]);
  const [, render] = useState(0);

  async function remove(id: string) {
    pending.get(id)?.abort();
    await access('readwrite', store => store.delete(id));
    delete failures[id];
    checkedGenerations.delete(id);
    delete conflicts[id];
    changes.dispatchEvent(new Event('queue'));
  }

  async function persist(item: FrameUpload) {
    await access('readwrite', store => store.put(item));
    changes.dispatchEvent(new Event('queue'));
  }

  const ready = () => !!conn?.canDispatchUpload && mayEdit(conn) &&
    conn.name === 'project:' + projectId && canEdit;

  async function upload(item: FrameUpload, mode: 'automatic' | 'retry' | 'force' = 'automatic') {
    if (!conn || !ready() || !navigator.onLine || pending.has(item.id) ||
        item.projectId !== projectId || item.docId !== docId || useStore.getState().me?.id !== item.userId) return;
    const blocked = failures[item.id] || conflicts[item.id];
    if (mode === 'automatic' && blocked && checkedGenerations.get(item.id) === conn.generation) return;
    const controller = new AbortController();
    pending.set(item.id, controller);
    changes.dispatchEvent(new Event('queue'));
    try {
      const queuedItem = await access('readonly', store => store.get(item.id)) as FrameUpload | undefined;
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

      if (mode === 'automatic' && blocked) return;
      delete failures[item.id];
      delete conflicts[item.id];
      let assetId = queuedItem.uploadedAssetId;
      if (!assetId) {
        const form = new FormData();
        form.set('file', item.file);
        form.set('docId', item.docId);
        const response = await fetch(mediaUrl(item.projectId), {
          method: 'POST', body: form, headers: { 'Idempotency-Key': item.id }, signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        const received: unknown = result?.assetId;
        if (!response.ok || !isUuid(received)) {
          throw new Error(result?.error || result?.message || 'The image could not be uploaded.');
        }
        assetId = received;
      }
      const queued = await access('readonly', store => store.get(item.id)) as FrameUpload | undefined;
      if (controller.signal.aborted || !queued) return;
      if (!queued.uploadedAssetId) await persist({ ...queued, uploadedAssetId: assetId });
      if (controller.signal.aborted) return;
      if (!mayEdit(conn) || useStore.getState().me?.id !== item.userId) {
        throw new Error('Editing access changed. The uploaded image has not been attached.');
      }
      if (!ready()) return;

      const uploadedAssetId = assetId;
      let outcome: ReturnType<typeof applyFrameUpload> | undefined;
      edit(conn.ydoc, item.docId, origin => {
        outcome = applyFrameUpload(
          conn.ydoc,
          { docId: item.docId, frameId: item.frameId, assetId: uploadedAssetId,
            expectedAssetId: item.expectedAssetId, assetOperation: item.assetOperation, chosenAt: item.chosenAt, force: mode === 'force' },
          () => mayEdit(conn) && useStore.getState().me?.id === item.userId,
          origin,
        );
      });
      if (outcome?.status === 'conflict') {
        conflicts[item.id] = outcome.uploadedAssetId;
        return;
      }
      await remove(item.id);
    } catch (exception) {
      if (!controller.signal.aborted) {
        failures[item.id] = (exception as Error).message;
      }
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
        if (live) {
          setRows(items as FrameUpload[]);
        }
      }).catch(() => {});
    };
    load();
    changes.addEventListener('queue', load);
    return () => { live = false; changes.removeEventListener('queue', load); };
  }, [docId, projectId, userId]);

  const editable = canEdit && mayEdit(conn);
  const connected = ready();
  useEffect(() => {
    const retry = () => {
      if (!editable || !connected) return;
      for (const item of rows) {
        void upload(item);
      }
    };
    retry();
    addEventListener('online', retry);
    return () => removeEventListener('online', retry);
    // Queue rows reload after changes. Existing requests are keyed by upload ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, editable, connected, conn]);

  return {
    rows, failures, conflicts, pending,
    forFrame(frameId: string) {
      const item = rows.find(row => row.frameId === frameId);
      if (!item) return undefined;
      const status = conflicts[item.id] ? 'Upload conflict'
        : pending.has(item.id) ? 'Uploading…'
        : failures[item.id] ? 'Upload failed'
        : '';
      return { file: item.file, label: pendingUploadLabel, status };
    },
    retry(item: FrameUpload) {
      void upload(item, 'retry');
    },
    useUploaded(item: FrameUpload) {
      void upload(item, 'force');
    },
    keepCurrent(id: string) {
      void remove(id).catch(() => error('Could not remove the queued upload.'));
    },
    cancel(id: string) {
      void remove(id).catch(() => error('Could not remove the queued upload.'));
    },
    async add(frameId: string, expectedAssetId: string | null, file: File, assetOperation?: string) {
      if (!editable || !userId || !conn) return;
      if (!file.size || file.size > 10 * 1024 * 1024) return error('Choose an image up to 10 MiB.');
      const item: FrameUpload = { id: crypto.randomUUID(), userId, projectId, docId, frameId, expectedAssetId, assetOperation, chosenAt: Date.now(), file, generation: conn.generation };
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

export function mediaUrl(projectId: string, assetId?: string, variant: 'thumb' | 'full' = 'thumb') {
  const base = '/api/projects/' + encodeURIComponent(projectId) + '/production-media';
  return assetId ? base + '/' + encodeURIComponent(assetId) + '?variant=' + variant : base;
}
