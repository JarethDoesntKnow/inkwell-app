import type { EditorView } from 'prosemirror-view';
import { type ScriptMeta, newId } from '@inkwell/shared/kernel';
import { writeMeta } from '@inkwell/shared/kernel';
import { revisionColor } from '@inkwell/shared/modules/revisions';
import { activeMeta, scriptConn } from '../../kernel/editor/activeScript.js';
import { refreshProject } from '../../kernel/document/refreshProject.js';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { viewsFor } from '../../kernel/editor/registry.js';
import { revisionDecision } from './decision.js';

const s = () => useStore.getState();
const docId = () => s().activeDocId;
const project = () => s().projects.find((p) => p.id === s().projectId);
const revAdmin = () => !!project()?.revisionAdmin || project()?.role === 'owner';
function setMeta(p: Partial<ScriptMeta>) {
  const c = scriptConn();
  if (c) writeMeta(c.ydoc, p);
}

export async function startRevision() {
  if (!revAdmin()) return s().toast('Only revision admins can start a revision.', 'error');
  const meta = activeMeta();
  if (!meta) return;
  const drafts = meta.revisions?.drafts || [];
  const next = revisionColor(drafts.length + 1);
  const id = newId('r');
  const draft = { id, name: `${next.name} Rev.`, color: next.color, date: new Date().toISOString().slice(0, 10) };
  await api(`docs/${docId()}/snapshots`, { body: { name: `Before ${next.name} revision`, kind: 'revision' } }).catch(() => undefined);
  setMeta({ revisions: { ...(meta.revisions || { drafts: [] }), drafts: [...drafts, draft], current: id } });
  s().toast(`${next.name} revision started. Changes are now tracked.`, 'success');
}
export function stopTracking() {
  const meta = activeMeta();
  if (!meta?.revisions) return;
  setMeta({ revisions: { ...meta.revisions, current: undefined } });
  s().toast('Revision tracking paused.');
}
export function resumeTracking() {
  const meta = activeMeta();
  const d = meta?.revisions?.drafts;
  if (!d?.length) return startRevision();
  setMeta({ revisions: { ...meta!.revisions!, current: d[d.length - 1].id } });
}
/** The editor showing a script, opening one if needed (for edits that must be undoable). */
async function editorFor(id: string): Promise<EditorView | null> {
  const open = () => viewsFor(id).find((v) => !(v as unknown as { isDestroyed?: boolean }).isDestroyed) || null;
  if (open()) return open();
  s().openTab({ kind: 'script', docId: id });
  for (let i = 0; i < 50 && !open(); i++) await new Promise((r) => setTimeout(r, 100));
  return open();
}

export async function decideRevisions(mode: 'accept' | 'reject', draftId?: string) {
  const id = docId();
  if (!id) return s().toast('Open a script first.');
  if (!revAdmin()) return s().toast('Only revision admins can accept or reject revisions.', 'error');
  // the permission is checked by the server at the moment of deciding (it may have changed)
  try {
    await api(`docs/${id}/revisions/can-decide`);
  } catch (e) {
    void refreshProject();
    return s().toast((e as Error).message || 'Only revision admins can accept or reject revisions.', 'error');
  }
  const verb = mode === 'accept' ? 'Accept' : 'Reject';
  const name = draftId ? activeMeta()?.revisions?.drafts?.find((d) => d.id === draftId)?.name : null;
  const v = await editorFor(id);
  if (!v) {
    // no editor could be opened: decide on the server (History keeps the previous version)
    return s().set({
      modal: {
        kind: 'confirm',
        title: `${verb} all ${name ? `${name} ` : ''}revisions?`,
        body: 'This is applied on the server and cannot be undone with Ctrl/⌘+Z. The previous version stays in History.',
        okLabel: verb,
        danger: mode === 'reject',
        onOk: async () => {
          const r = await api<{ changes: number }>(`docs/${id}/revisions/decide`, { body: { mode, draftId } });
          s().toast(`${mode === 'accept' ? 'Accepted' : 'Rejected'} ${r.changes} change${r.changes === 1 ? '' : 's'}. The previous version is in History.`, 'success');
        },
      },
    });
  }
  const { changes } = revisionDecision(v.state, mode, draftId);
  if (!changes) return s().toast(`No revisions to ${mode}.`);
  const apply = async () => {
    // the permission may have been revoked while the dialog was open: ask again
    if (!revAdmin()) return s().toast('You can no longer accept or reject revisions.', 'error');
    try {
      await api(`docs/${id}/revisions/can-decide`);
    } catch (e) {
      void refreshProject();
      return s().toast((e as Error).message || 'Only revision admins can accept or reject revisions.', 'error');
    }
    // recompute against the current state (it may have changed while the dialog was open)
    const r = revisionDecision(v.state, mode, draftId);
    if (!r.changes) return;
    v.dispatch(r.tr);
    // after the dialog has given focus back to whatever opened it, put it in the
    // script so Ctrl/⌘+Z undoes the decision straight away
    setTimeout(() => v.focus(), 30);
    s().toast(`${mode === 'accept' ? 'Accepted' : 'Rejected'} ${r.changes} change${r.changes === 1 ? '' : 's'}. Undo with Ctrl/⌘+Z.`, 'success');
  };
  const onAccess = (e: Event) => {
    const m = (e as CustomEvent).detail as { revisionAdmin?: boolean; revoked?: boolean; reason?: string; docId?: string };
    const modal = s().modal;
    const revoked = m.reason === 'document-deleted' ? m.docId === id : m.revoked;
    if ((revoked || m.revisionAdmin === false) && modal?.kind === 'confirm' && modal.onOk === apply) s().set({ modal: null });
  };
  window.addEventListener('inkwell:access-changed', onAccess);
  const unsub = useStore.subscribe((st) => {
    if (st.modal?.kind !== 'confirm' || st.modal.onOk !== apply) {
      window.removeEventListener('inkwell:access-changed', onAccess);
      unsub();
    }
  });
  s().set({
    modal: {
      kind: 'confirm',
      title: `${verb} ${changes} ${name ? `${name} ` : ''}change${changes === 1 ? '' : 's'}?`,
      body:
        mode === 'accept'
          ? 'Added text keeps its words and loses its revision colour; struck-through text is removed. You can undo this with Ctrl/⌘+Z.'
          : 'Added text is removed and struck-through text comes back. You can undo this with Ctrl/⌘+Z.',
      okLabel: verb,
      danger: mode === 'reject',
      onOk: apply,
    },
  });
}
