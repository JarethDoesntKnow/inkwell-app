import { useCallback, useEffect, useState } from 'react';
import { Download, RotateCcw, Trash2, HardDriveDownload } from 'lucide-react';
import { writeFountain, writeJson } from '@inkwell/shared/modules/transfer';
import { lineText, allLines } from '@inkwell/shared/kernel';
import { deleteLocalBackup, listLocalBackups, onLocalBackupsChanged, type LocalBackup } from './localBackups.js';
import { download } from '../../lib/api.js';
import { acquire, release } from '../../kernel/sync/connections.js';
import { useStore } from '../../lib/store.js';

export function BackupsView() {
  const [list, setList] = useState<LocalBackup[]>([]);
  const [sel, setSel] = useState<LocalBackup | null>(null);
  const load = useCallback(() => listLocalBackups().then(next => {
    setList(next);
    setSel(prev => prev && !next.some(b => b.key === prev.key) ? null : prev);
  }), []);
  useEffect(() => {
    void load();
    const off = onLocalBackupsChanged(() => { void load(); });
    const onFocus = () => { void load(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      off();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [load]);
  const restore = (b: LocalBackup) =>
    useStore.setState({
      modal: {
        kind: 'confirm',
        title: `Restore “${b.docName}” from ${new Date(b.savedAt).toLocaleString()}?`,
        body: 'The document is replaced with this local copy. The current version remains in the server history.',
        okLabel: 'Restore',
        onOk: () => {
          if (b.incomplete) return;
          if (b.script) {
            const form = new FormData();
            form.set('file', new Blob([writeJson(b.script)], { type: 'application/json' }), 'Local-backup.json');
            void fetch('/api/docs/' + encodeURIComponent(b.docId) + '/import?mode=restore', { method: 'POST', body: form })
              .then(async response => {
                if (!response.ok) {
                  const body = await response.json().catch(() => null);
                  throw new Error(body?.error || 'Could not restore this backup.');
                }
                useStore.getState().toast('Restored from local backup.', 'success');
              }).catch(error => useStore.getState().toast((error as Error).message, 'error'));
            return;
          }
          const c = acquire(`doc:${b.docId}`);
          if (b.markdown != null) {
            const t = c.ydoc.getText('md');
            c.ydoc.transact(() => {
              t.delete(0, t.length);
              t.insert(0, b.markdown!);
            });
          }
          setTimeout(() => release(`doc:${b.docId}`), 3000);
          useStore.getState().toast('Restored from local backup.', 'success');
        },
      },
    });
  return (
    <div className="panel">
      <div className="view-header">
        <span className="title"><HardDriveDownload size={14} /> Local backups</span>
        <span className="muted" style={{ fontSize: 12 }}>Copies of your open documents saved in this browser every few minutes, even offline. They never leave this device.</span>
      </div>
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{ width: 360, borderRight: '1px solid var(--border)', overflow: 'auto', flex: 'none' }}>
          {!list.length && <div className="empty">No local backups yet. They appear after you've had a document open for a few minutes.</div>}
          {list.map((b) => (
            <div key={b.key} className={`timeline-item ${sel?.key === b.key ? 'selected' : ''}`}>
              <button className="grow" aria-current={sel?.key === b.key || undefined} style={{ textAlign: 'left', background: 'none', border: 0, color: 'inherit', font: 'inherit', padding: 0, cursor: 'pointer' }} onClick={() => setSel(b)}>
                <strong>{b.docName}</strong> <span className="faint">· {b.projectName}</span>
                <div className="faint" style={{ fontSize: 11 }}>{new Date(b.savedAt).toLocaleString()} · {b.incomplete ? 'Incomplete' : b.words + ' words'}</div>
              </button>
              <button className="icon-btn" aria-label="Delete backup" onClick={async (e) => { e.stopPropagation(); await deleteLocalBackup(b.key); void load(); }}><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
        <div className="view-body" style={{ padding: 16 }}>
          {sel ? (
            <div className="col">
              <div className="row">
                {!sel.incomplete && <button className="btn primary" onClick={() => restore(sel)}><RotateCcw size={13} /> Restore</button>}
                {sel.script && <button className="btn" onClick={() => download(`${sel.docName}.fountain`, writeFountain(sel.script!), 'text/plain')}><Download size={13} /> Fountain</button>}
                {sel.script && <button className="btn" onClick={() => download(`${sel.docName}.json`, writeJson(sel.script!), 'application/json')}><Download size={13} /> JSON</button>}
                {sel.markdown != null && <button className="btn" onClick={() => download(`${sel.docName}.md`, sel.markdown!, 'text/markdown')}><Download size={13} /> Markdown</button>}
              </div>
              {sel.incomplete && <p role="status">{sel.incomplete}</p>}
              <pre className="card mono" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>
                {sel.script ? [...allLines(sel.script)].map((l) => lineText(l)).join('\n') : sel.markdown}
              </pre>
            </div>
          ) : (
            <div className="empty">Select a backup to preview it.</div>
          )}
        </div>
      </div>
    </div>
  );
}
