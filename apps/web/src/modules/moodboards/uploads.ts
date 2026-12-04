import { useEffect, useState } from 'react';
import { finishMoodUpload, moodRestoreScope, moodUploadBasis, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import { productionId } from '@inkwell/shared/kernel';
import { evaluateUploadGeneration, type DocConnection } from '../../kernel/sync/index.js';
import { uploadStorage } from '../../kernel/sync/uploadStorage.js';
import { useStore } from '../../lib/store.js';
import { moodGesture } from './history.js';
import { mayEditMood, moodReplica } from './model.js';

type Upload = {
  id: string; projectId: string; userId: string; boardId: string; cardId: string; historyId: string;
  basis: string; chosenAt?: number; generation: string; file: File; assetId?: string;
};
const access = uploadStorage('inkwell-moodboard-uploads');
const queue = new EventTarget();
const pending = new Map<string, AbortController>();
const failures = new Map<string, string>();
const change = () => queue.dispatchEvent(new Event('change'));

async function remove(id: string) {
  pending.get(id)?.abort();
  await access('readwrite', store => store.delete(id));
  failures.delete(id);
  change();
}

export function useMoodUploads(projectId: string | null, conn: DocConnection | null, report: (message: string) => void) {
  const userId = useStore(state => state.me?.id);
  const [rows, setRows] = useState<Upload[]>([]);
  const items = rows.filter(item => item.projectId === projectId && item.userId === userId);
  const ready = () => !!conn?.canDispatchUpload && mayEditMood(conn) && navigator.onLine;

  async function upload(item: Upload, retry = false) {
    if (!conn || !ready() || pending.has(item.id) || (!retry && failures.has(item.id))) return;
    if (item.projectId !== projectId || item.userId !== useStore.getState().me?.id) return;
    const controller = new AbortController();
    pending.set(item.id, controller);
    failures.delete(item.id);
    change();
    const generation = conn.generation;
    const valid = () => ready() && !controller.signal.aborted && conn.generation === generation;
    try {
      const queued = await access('readonly', store => store.get(item.id)) as Upload | undefined;
      if (!queued || !valid()) return;
      const verdict = await evaluateUploadGeneration({ ...queued, docId: moodRestoreScope }, generation);
      if (!valid()) return;
      if (verdict === 'drop') {
        await remove(item.id);
        report('A queued image was discarded because the project was restored.');
        return;
      }
      if (verdict === 'retry') throw new Error('Could not check for a project restore. Retry the upload.');
      const card = projectMoodBoards(conn.ydoc).byCard.get(item.cardId);
      if (!card?.exists) {
        await remove(item.id);
        report('Image upload cancelled because the card changed.');
        return;
      }
      let assetId = retry ? undefined : queued.assetId;
      if (!assetId) {
        const body = new FormData();
        body.append('file', item.file);
        body.append('scope', 'project');
        const response = await fetch('/api/projects/' + encodeURIComponent(item.projectId) + '/production-media', {
          method: 'POST', body, signal: controller.signal, headers: { 'Idempotency-Key': item.id },
        });
        const result = await response.json().catch(() => ({})) as { assetId?: unknown; error?: string };
        if (!response.ok || !productionId(result.assetId)) throw new Error(result.error || 'Could not upload image.');
        assetId = result.assetId;
        // Persist uploaded assetId so an automatic retry after a brief sync tick avoids duplicate POSTs.
        const latest = await access('readonly', store => store.get(item.id)) as Upload | undefined;
        if (latest && !controller.signal.aborted) {
          await access('readwrite', store => store.put({ ...latest, assetId }));
        }
      }
      if (!valid()) return;
      let attached = false;
      moodGesture(conn.ydoc, item.historyId, origin => {
        attached = finishMoodUpload(conn.ydoc, moodReplica(), item.cardId, item.basis, assetId!, origin, queued.chosenAt);
      });
      await remove(item.id);
      if (!attached) report('Image uploaded. The card changed before it could be attached.');
    } catch (error) {
      if (!controller.signal.aborted) failures.set(item.id, (error as Error).message);
    } finally {
      pending.delete(item.id);
      change();
    }
  }

  useEffect(() => {
    let live = true;
    const update = () => {
      void access('readonly', store => store.getAll()).then(result => { if (live) setRows(result as Upload[]); })
        .catch(() => { if (live) report('Could not read pending image uploads.'); });
    };
    update();
    queue.addEventListener('change', update);
    window.addEventListener('online', update);
    return () => { live = false; queue.removeEventListener('change', update); window.removeEventListener('online', update); };
  }, [projectId, userId, report]);

  useEffect(() => {
    if (items.some(item => !pending.has(item.id) && !failures.has(item.id)) && ready()) {
      const next = items.find(item => !pending.has(item.id) && !failures.has(item.id));
      if (next && !items.some(item => pending.has(item.id))) void upload(next);
    }
  });

  return {
    items,
    status: (item: Upload) => failures.get(item.id) ?? (pending.has(item.id) ? 'Uploading image…' : 'Upload pending'),
    failed: (item: Upload) => failures.has(item.id),
    retry: (item: Upload) => upload(item, true),
    cancel: remove,
    async enqueue(boardId: string, cardId: string, file: File, historyId: string) {
      if (!conn || !projectId || !userId || !mayEditMood(conn)) throw new Error('Editing requires project editor access.');
      const item: Upload = {
        id: String(crypto.randomUUID()), userId, projectId, boardId, cardId, file, historyId,
        generation: conn.generation, chosenAt: Date.now(), basis: moodUploadBasis(conn.ydoc, cardId),
      };
      const stored = await access('readonly', store => store.getAll()) as Upload[];
      for (const prior of stored) {
        if (prior.projectId === projectId && prior.userId === userId && prior.cardId === cardId) {
          await remove(prior.id);
        }
      }
      await access('readwrite', store => store.put(item));
      change();
    },
  };
}

export function mediaUrl(projectId: string, id: string, variant: 'thumb' | 'full' = 'thumb') {
  return '/api/projects/' + encodeURIComponent(projectId) + '/production-media/' + encodeURIComponent(id) + '?variant=' + variant;
}
