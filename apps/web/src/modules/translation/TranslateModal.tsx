import { useState } from 'react';
import { LANGS } from '@inkwell/shared/modules/formatting';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { refreshProject } from '../../kernel/document/refreshProject.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

const TARGETS: [string, string][] = [...Object.entries(LANGS).map(([k, v]) => [k, v.name] as [string, string]), ['nl', 'Nederlands'], ['pl', 'Polski'], ['ru', 'Русский'], ['ja', '日本語'], ['zh', '中文'], ['ko', '한국어'], ['ar', 'العربية'], ['hi', 'हिन्दी'], ['tr', 'Türkçe'], ['sv', 'Svenska']];

export function TranslateModal({ docId, onClose }: { docId: string; onClose: () => void }) {
  const integ = useStore((s) => s.integrations);
  const me = useStore((s) => s.me);
  const [target, setTarget] = useState('es');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ document: { id: string }; lines: number }>(`docs/${docId}/translate`, { body: { target } });
      await refreshProject();
      useStore.getState().openTab({ kind: 'script', docId: r.document.id }, { split: 'row' });
      useStore.getState().toast(`Translated ${r.lines} lines into a new script.`, 'success');
      onClose();
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalFrame title="AutoTranslate" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!integ?.translate.configured} aria-disabled={busy} aria-busy={busy} onClick={run}>{busy ? 'Translating…' : 'Translate to new script'}</button></>}>
      <div className="modal-body">
        {!integ?.translate.configured ? (
          <div className="card">
            <strong>No translation server configured.</strong>
            <p className="muted" style={{ marginBottom: 0 }}>AutoTranslate uses a self-hosted LibreTranslate server or an OpenAI-compatible local LLM. {me?.isAdmin ? 'Set one up in Settings → Server.' : 'Ask your administrator to configure one.'}</p>
            {me?.isAdmin && <button className="btn" style={{ marginTop: 8 }} onClick={() => useStore.setState({ modal: { kind: 'settings', section: 'server' } })}>Open server settings</button>}
          </div>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>Creates a translated copy. Element types, character names, dual dialogue and structure are kept; INT./EXT., times of day and common transitions use the target language's conventions.</p>
            <label className="field">
              <span>Target language</span>
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                {TARGETS.map(([k, n]) => (
                  <option key={k} value={k}>{n}</option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
    </ModalFrame>
  );
}
