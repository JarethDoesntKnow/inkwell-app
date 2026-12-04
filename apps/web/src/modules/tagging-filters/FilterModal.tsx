import { documentPresentation } from '../../kernel/document/presentation.js';
import { useState } from 'react';
import { characterNames } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { setFilter } from './actions.js';
import { scriptConn } from '../../kernel/editor/activeScript.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

export function FilterModal({ mode, onClose }: { mode: 'dialogue' | 'scenes' | 'types'; onClose: () => void }) {
  const conn = scriptConn();
  const script = conn ? ydocToScript(conn.ydoc) : null;
  const names = script ? characterNames(script) : [];
  const [sel, setSel] = useState<string[]>([]);
  if (!script) {
    onClose();
    return null;
  }
  const opts = mode === 'types' ? documentPresentation().lineTypes(script.meta) : names.map((n) => [n, n] as [string, string]);
  const apply = () => {
    if (!sel.length) return onClose();
    if (mode === 'types') setFilter({ kind: 'types', types: sel });
    else setFilter({ kind: 'characters', names: sel, mode: mode === 'scenes' ? 'scenes' : 'dialogue' });
    onClose();
  };
  return (
    <ModalFrame title={mode === 'types' ? 'Show only these line types' : mode === 'scenes' ? 'Show scenes with these characters' : 'Show dialogue of these characters'} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={apply}>Apply filter</button></>}>
      <div className="modal-body">
        {!opts.length && <div className="empty">Nothing to filter yet.</div>}
        <div className="col" style={{ gap: 4 }}>
          {opts.map(([id, label]) => (
            <label key={id} className="check">
              <input type="checkbox" checked={sel.includes(id)} onChange={(e) => setSel(e.target.checked ? [...sel, id] : sel.filter((x) => x !== id))} /> {label}
            </label>
          ))}
        </div>
      </div>
    </ModalFrame>
  );
}
