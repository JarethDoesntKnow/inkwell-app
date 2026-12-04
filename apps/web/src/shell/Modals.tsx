import { LazySuspense } from '../kernel/ui/lazyLoading.js';
import { flushSync } from 'react-dom';
import { ModalFocusScope, ModalFrame } from '../kernel/ui/ModalFrame.js';
import { LoadingModal, ModalHost, ShellSlot } from '../core/modules/hosts.js';
import { webModules } from '../core/modules/current.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FileText, StickyNote, Network, Clapperboard } from 'lucide-react';
import { lineText, screenplaySchema as schema } from '@inkwell/shared/kernel';
import { useStore, type Modal } from '../lib/store.js';
import { buildCommands, executeCommand, displayKey, effectiveHotkey } from '../lib/commands.js';
import { onAdminPage } from '../kernel/navigation/location.js';
import { navigate } from '../kernel/navigation/location.js';
import { focusLine, viewsFor } from '../kernel/editor/registry.js';


export function Modals() {
  const modal = useStore((s) => s.modal);
  const close = useCallback(() => useStore.setState({ modal: null }), []);
  return (
    <>
      {modal && <ModalFocusScope key={modal.kind === 'extension' ? modal.modalKind : modal.kind} opener={'opener' in modal ? modal.opener : undefined}>
        <LazySuspense lockEditor fallback={<LoadingModal onClose={close} />}>
          <ModalSwitch modal={modal} close={close} />
        </LazySuspense>
      </ModalFocusScope>}
      <ShellSlot slot="modal" />
    </>
  );
}

function ModalSwitch({ modal, close }: { modal: NonNullable<Modal>; close: () => void }) {
  if (modal.kind === 'extension') return <ModalHost kind={modal.modalKind} value={modal.payload} version={modal.version} onClose={close} />;
  if (webModules().modals.list().some(s => s.alias === modal.kind)) return <ModalHost kind={modal.kind} value={modal} onClose={close} />;
  switch (modal.kind) {
    case 'loading-command':
      return <LoadingModal onClose={() => { modal.onCancel?.(); close(); }} />;
    case 'palette':
      return <Palette onClose={close} />;
    case 'switcher':
      return <Switcher onClose={close} />;
    case 'shortcuts':
      return <Shortcuts onClose={close} />;
    case 'export':
      return <ModalHost kind={'export'} value={modal} onClose={close} />;
    case 'format':
      return <ModalHost kind={'format'} value={modal} onClose={close} />;
    case 'prompt':
      return <PromptModal {...modal} onClose={close} />;
    case 'confirm':
      return (
        <ModalFrame title={modal.title} onClose={close} foot={<><button className="btn" onClick={close}>Cancel</button><button className={`btn ${modal.danger ? 'danger' : 'primary'}`} onClick={() => { close(); modal.onOk(); }}>{modal.okLabel || 'OK'}</button></>}>
          <div className="modal-body">{modal.body}</div>
        </ModalFrame>
      );
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Fuzzy matching

export function fuzzy(q: string, s: string): number {
  if (!q) return 1;
  const a = q.toLowerCase();
  const b = s.toLowerCase();
  const i = b.indexOf(a);
  if (i >= 0) return 100 - i + (i === 0 ? 50 : 0) + (b.length < 30 ? 10 : 0);
  let j = 0;
  let score = 0;
  let last = -1;
  for (const ch of a) {
    const k = b.indexOf(ch, j);
    if (k < 0) return 0;
    score += k === last + 1 ? 3 : 1;
    last = k;
    j = k + 1;
  }
  return score;
}

function highlight(q: string, s: string) {
  if (!q) return s;
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i >= 0)
    return (
      <>
        {s.slice(0, i)}
        <mark>{s.slice(i, i + q.length)}</mark>
        {s.slice(i + q.length)}
      </>
    );
  return s;
}

function ListPicker<T>({ items, placeholder, render, onPick, onClose, footer, label }: { items: (q: string) => T[]; placeholder: string; render: (t: T, q: string, selected: boolean) => React.ReactNode; onPick: (t: T, e: { ctrl: boolean }) => void; onClose: () => void; footer?: React.ReactNode; label: string }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const labelId = useId();
  const listId = useId();
  const list = useMemo(() => items(q), [q, items]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setI(0);
  }, [q]);
  useEffect(() => {
    ref.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }, [i]);
  return (
    <ModalFrame onClose={onClose} className="palette" labelledBy={labelId}>
      <span id={labelId} className="sr-only">{label}</span>
      <input
        className="palette-input"
        autoFocus
        placeholder={placeholder}
        value={q}
        aria-label={label}
        role="combobox"
        aria-expanded
        aria-controls={listId}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setI((x) => Math.min(list.length - 1, x + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setI((x) => Math.max(0, x - 1));
          } else if (e.key === 'Enter' && list[i]) {
            e.preventDefault();
            onPick(list[i], { ctrl: e.ctrlKey || e.metaKey });
          }
        }}
      />
      {!list.length && <div className="palette-list empty" role="status">No matches</div>}
      <div className="palette-list" ref={ref} id={listId} role="listbox" aria-label={label} hidden={!list.length}>
        {list.map((t, k) => (
          <div key={k} className={`palette-item ${k === i ? 'selected' : ''}`} role="option" aria-selected={k === i} onMouseMove={() => setI(k)} onClick={(e) => onPick(t, { ctrl: e.ctrlKey || e.metaKey })}>
            {render(t, q, k === i)}
          </div>
        ))}
      </div>
      <div className="palette-foot">
        <span><kbd>↑↓</kbd> navigate</span>
        <span><kbd>↵</kbd> select</span>
        <span><kbd>Esc</kbd> close</span>
        {footer}
      </div>
    </ModalFrame>
  );
}

function Palette({ onClose }: { onClose: () => void }) {
  const cmds = useMemo(() => buildCommands().filter((c) => (!c.when || c.when()) && (!onAdminPage() || c.category === 'App')), []);
  const recent = JSON.parse(localStorage.getItem('inkwell:recentCmds') || '[]') as string[];
  return (
    <ListPicker
      label="Command palette"
      placeholder="Type a command…"
      items={(q) =>
        cmds
          .map((c) => ({ c, s: fuzzy(q, `${c.category}: ${c.name}`) + (recent.includes(c.id) && !q ? 1000 - recent.indexOf(c.id) : 0) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.c)
      }
      render={(c, q) => (
        <>
          <span className="pi-title">
            <span className="faint">{c.category}: </span>
            {highlight(q, c.name)}
          </span>
          {(effectiveHotkey(c) || c.editorKey) && <kbd>{displayKey(effectiveHotkey(c) || c.editorKey)}</kbd>}
        </>
      )}
      onPick={(c) => {
        const palette = useStore.getState().modal;
        localStorage.setItem('inkwell:recentCmds', JSON.stringify([c.id, ...recent.filter((x) => x !== c.id)].slice(0, 8)));
        void executeCommand(c.id, () => {
          const current = useStore.getState().modal;
          // Dismissing the palette while the command loads cancels it. A dialog opened
          // over the palette in the meantime stays open and the command still runs.
          if (!current) return false;
          if (current === palette) flushSync(onClose);
          return true;
        }).finally(() => {
          if (useStore.getState().modal === palette) onClose();
        });
      }}
      onClose={onClose}
    />
  );
}

interface SwitchItem {
  kind: 'doc' | 'project' | 'scene' | 'new';
  id: string;
  title: string;
  sub: string;
  docKind?: string;
  projectId?: string;
  docId?: string;
}

function Switcher({ onClose }: { onClose: () => void }) {
  const projects = useStore((s) => s.projects);
  const projectId = useStore((s) => s.projectId);
  const activeDocId = useStore((s) => s.activeDocId);
  const items = useMemo(() => {
    const out: SwitchItem[] = [];
    const recent = JSON.parse(localStorage.getItem('inkwell:recentDocs') || '[]') as string[];
    for (const p of projects) {
      for (const d of p.documents) if (d.kind !== 'folder') out.push({ kind: 'doc', id: d.id, title: d.name, sub: p.name, docKind: d.kind, projectId: p.id, docId: d.id });
      out.push({ kind: 'project', id: p.id, title: p.name, sub: 'Project', projectId: p.id });
    }
    // scenes of the active script
    const v = activeDocId ? viewsFor(activeDocId)[0] : null;
    if (v)
      v.state.doc.forEach((n) => {
        if (n.type === schema.nodes.line && n.attrs.type === 'scene' && n.textContent) out.push({ kind: 'scene', id: n.attrs.id, title: n.textContent, sub: 'Scene in current script', docId: activeDocId! });
      });
    out.sort((a, b) => (recent.indexOf(b.id) >= 0 ? 100 - recent.indexOf(b.id) : 0) - (recent.indexOf(a.id) >= 0 ? 100 - recent.indexOf(a.id) : 0) || (a.projectId === projectId ? -1 : 1) - (b.projectId === projectId ? -1 : 1));
    return out;
  }, [projects, projectId, activeDocId]);
  return (
    <ListPicker<SwitchItem>
      label="Quick switcher"
      placeholder="Find a document, project or scene…"
      items={(q) => {
        const r = items
          .map((x) => ({ x, s: fuzzy(q, x.title) * (x.kind === 'doc' ? 1.2 : 1) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .slice(0, 60)
          .map((x) => x.x);
        if (q && projectId) r.push({ kind: 'new', id: 'new', title: `Create note “${q}”`, sub: 'New note', docKind: 'notes' });
        return r;
      }}
      render={(x, q) => (
        <>
          {x.kind === 'scene' ? <Clapperboard size={14} /> : x.docKind === 'notes' ? <StickyNote size={14} /> : x.docKind === 'mindmap' ? <Network size={14} /> : <FileText size={14} />}
          <span className="pi-title">{highlight(q, x.title)}</span>
          <span className="pi-sub">{x.sub}</span>
        </>
      )}
      onPick={async (x, e) => {
        onClose();
        if (x.kind === 'new') {
          const name = x.title.replace(/^Create note “|”$/g, '');
          const { newDocument } = await import('../kernel/document/createDocument.js');
          await newDocument('notes', null, undefined, name);
          return;
        }
        if (x.kind === 'scene') return void focusLine(x.docId!, x.id);
        const recent = JSON.parse(localStorage.getItem('inkwell:recentDocs') || '[]') as string[];
        localStorage.setItem('inkwell:recentDocs', JSON.stringify([x.id, ...recent.filter((r) => r !== x.id)].slice(0, 20)));
        if (x.kind === 'project') return navigate(`/p/${x.projectId}`);
        if (x.projectId !== useStore.getState().projectId) navigate(`/p/${x.projectId}/d/${x.docId}`);
        else useStore.getState().openTab({ kind: x.docKind === 'notes' ? 'notes' : x.docKind === 'mindmap' ? 'mindmap' : 'script', docId: x.docId }, e.ctrl ? { split: 'row' } : {});
      }}
      onClose={onClose}
      footer={<span><kbd>Ctrl/⌘ ↵</kbd> open to the right</span>}
    />
  );
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  const cmds = buildCommands();
  const [q, setQ] = useState('');
  const cats = [...new Set(cmds.map((c) => c.category))];
  return (
    <ModalFrame title="Keyboard shortcuts" onClose={onClose} className="wide">
      <div className="modal-body">
        <div className="row">
          <input type="search" placeholder="Filter shortcuts…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter shortcuts" className="grow" />
          <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'settings', section: 'hotkeys' } })}>
            Customize…
          </button>
        </div>
        <div style={{ columns: '2 320px', columnGap: 24 }}>
          {cats.map((cat) => {
            const list = cmds.filter((c) => c.category === cat && (effectiveHotkey(c) || c.editorKey) && fuzzy(q, c.name) > 0);
            if (!list.length) return null;
            return (
              <div key={cat} style={{ breakInside: 'avoid', marginBottom: 14 }}>
                <div className="section-title" style={{ padding: '4px 0' }}>{cat}</div>
                {list.map((c) => (
                  <div key={c.id} className="row" style={{ padding: '3px 0', fontSize: 13 }}>
                    <span className="grow">{c.name}</span>
                    <kbd>{displayKey(effectiveHotkey(c) || c.editorKey)}</kbd>
                  </div>
                ))}
              </div>
            );
          })}
          <div style={{ breakInside: 'avoid' }}>
            <div className="section-title" style={{ padding: '4px 0' }}>Writing</div>
            {[
              ['Tab', 'Cycle element type (empty line) / add parenthetical (end of dialogue)'],
              ['Shift+Tab', 'Previous element type'],
              ['Enter', 'Next element (Scene → Action, Character → Dialogue …)'],
              ['Enter on empty line', 'Cycle element (Action → Scene → Character → Action)'],
              ['↑ ↓ then ↵', 'Pick an autocomplete suggestion'],
              ['INT. / EXT.', 'Typing these on an action line makes a scene heading'],
              ['(', 'On an empty dialogue line makes a parenthetical'],
            ].map(([k, d]) => (
              <div key={k} className="row" style={{ padding: '3px 0', fontSize: 13 }}>
                <span className="grow">{d}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
          </div>
        </div>
      </div>
    </ModalFrame>
  );
}

function PromptModal({ title, label, value, onSubmit, okLabel, onClose }: { title: string; label: string; value: string; onSubmit: (v: string) => void; okLabel?: string; onClose: () => void }) {
  const [v, setV] = useState(value);
  const submit = () => {
    onClose();
    onSubmit(v);
  };
  return (
    <ModalFrame title={title} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={submit}>{okLabel || 'OK'}</button></>}>
      <div className="modal-body">
        <label className="field">
          <span>{label}</span>
          <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} onFocus={(e) => e.target.select()} />
        </label>
      </div>
    </ModalFrame>
  );
}

export { lineText };
