import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorView, keymap, Decoration, ViewPlugin, type DecorationSet, type ViewUpdate, MatchDecorator } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
import { searchKeymap } from '@codemirror/search';
import { yCollab } from 'y-codemirror.next';
import { parseWikiLinks, wikiLinkPattern, parseBacklinkNames } from './wikiLinks.js';
import { renderNotesPreview } from './preview.js';
import { followLink, useTargets, type Target } from './targets.js';
import { Eye, Pencil, Columns2 } from 'lucide-react';
import { lineText, allLines } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useStore } from '../../lib/store.js';
import { peek, acquire } from '../../kernel/sync/connections.js';
import { projectDb } from '../../kernel/document/projectRecords.js';

const wikiMatcher = new MatchDecorator({ regexp: wikiLinkPattern(), decoration: () => Decoration.mark({ class: 'cm-wikilink' }) });
const wikiHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(v: EditorView) {
      this.decorations = wikiMatcher.createDeco(v);
    }
    update(u: ViewUpdate) {
      this.decorations = wikiMatcher.updateDeco(u, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

export function NotesView({ docId }: { docId: string }) {
  const conn = useDoc(`doc:${docId}`);
  const host = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>(() => (localStorage.getItem('inkwell:notesMode') as 'edit') || 'split');
  const [md, setMd] = useState('');
  const [hover, setHover] = useState<null | { name: string; x: number; y: number }>(null);
  const targets = useTargets();
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  useEffect(() => {
    localStorage.setItem('inkwell:notesMode', mode);
  }, [mode]);
  useEffect(() => {
    if (!conn || !host.current || mode === 'preview') return;
    const ytext = conn.ydoc.getText('md');
    const complete = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/\[\[[^\]]*$/);
      if (!m) return null;
      return { from: m.from + 2, options: targetsRef.current.map((t) => ({ label: t.label, detail: t.kind, apply: `${t.label}]]` })), validFor: /^[^\]]*$/ };
    };
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          markdown(),
          EditorView.lineWrapping,
          wikiHighlight,
          autocompletion({ override: [complete] }),
          yCollab(ytext, conn.awareness),
          EditorState.readOnly.of(!canEdit),
          EditorView.contentAttributes.of({ 'aria-label': 'Note', spellcheck: 'true' }),
          EditorView.domEventHandlers({
            mousedown(e, v) {
              if (!(e.ctrlKey || e.metaKey)) return false;
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              if (pos == null) return false;
              const line = v.state.doc.lineAt(pos);
              for (const { from, to, name } of parseWikiLinks(line.text)) {
                if (pos >= line.from + from && pos <= line.from + to) {
                  followLink(targetsRef.current.find((t) => t.label.toLowerCase() === name.toLowerCase()), name);
                  e.preventDefault();
                  return true;
                }
              }
              return false;
            },
          }),
        ],
      }),
    });
    return () => view.destroy();
  }, [conn, mode, canEdit]);
  useEffect(() => {
    if (!conn) return;
    const t = conn.ydoc.getText('md');
    const f = () => setMd(t.toString());
    f();
    t.observe(f);
    return () => t.unobserve(f);
  }, [conn]);
  const html = useMemo(() => renderNotesPreview(md, targets), [md, targets]);
  return (
    <div className="panel">
      <div className="view-header">
        <span className="muted" style={{ fontSize: 12 }}>Markdown · type <code>[[</code> to link a scene, character, location or document · Ctrl/⌘-click a link to follow it</span>
        <span className="grow" />
        <button className={`icon-btn ${mode === 'edit' ? 'on' : ''}`} aria-pressed={mode === 'edit'} aria-label="Edit" onClick={() => setMode('edit')}><Pencil size={15} /></button>
        <button className={`icon-btn ${mode === 'split' ? 'on' : ''}`} aria-pressed={mode === 'split'} aria-label="Split" onClick={() => setMode('split')}><Columns2 size={15} /></button>
        <button className={`icon-btn ${mode === 'preview' ? 'on' : ''}`} aria-pressed={mode === 'preview'} aria-label="Preview" onClick={() => setMode('preview')}><Eye size={15} /></button>
      </div>
      <div className="notes-split">
        {mode !== 'preview' && <div className="notes-editor" ref={host} />}
        {mode !== 'edit' && (
          <div
            className="md-preview"
            style={{ borderLeft: mode === 'split' ? '1px solid var(--border)' : undefined }}
            onClick={(e) => {
              const a = (e.target as HTMLElement).closest('a.wikilink') as HTMLElement | null;
              if (!a) return;
              e.preventDefault();
              const name = decodeURIComponent(a.dataset.target || '');
              followLink(targets.find((t) => t.label.toLowerCase() === name.toLowerCase()), name);
            }}
            onMouseOver={(e) => {
              const a = (e.target as HTMLElement).closest('a.wikilink') as HTMLElement | null;
              if (!a) return setHover(null);
              const name = decodeURIComponent(a.dataset.target || '');
              const r = a.getBoundingClientRect();
              setHover({ name, x: r.left, y: r.bottom + 6 });
            }}
            onMouseLeave={() => setHover(null)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
      <Backlinks docId={docId} />
      {hover && <LinkPreview name={hover.name} x={hover.x} y={hover.y} target={targets.find((t) => t.label.toLowerCase() === hover.name.toLowerCase())} />}
    </div>
  );
}

/** Hover preview of a [[wikilink]] target (Obsidian-style page preview). */
function LinkPreview({ name, x, y, target }: { name: string; x: number; y: number; target?: Target }) {
  const projectId = useStore((s) => s.projectId);
  let title = name;
  let body = 'No document, scene or character with this name yet. Click to create a note.';
  if (target?.kind === 'doc' && target.docId) {
    const c = peek(`doc:${target.docId}`) || acquire(`doc:${target.docId}`);
    body = target.docKind === 'notes' ? c.ydoc.getText('md').toString().slice(0, 400) : allLines(ydocToScript(c.ydoc)).next().value ? [...allLines(ydocToScript(c.ydoc))].slice(0, 6).map((l) => lineText(l)).join('\n') : '(empty)';
    title = target.label;
  } else if (target?.kind === 'scene' && target.docId) {
    const c = peek(`doc:${target.docId}`) || acquire(`doc:${target.docId}`);
    const lines = [...allLines(ydocToScript(c.ydoc))];
    const i = lines.findIndex((l) => l.id === target.lineId);
    body = lines.slice(i + 1, i + 6).map((l) => lineText(l)).filter(Boolean).join('\n');
  } else if (target?.kind === 'character') {
    const ch = projectDb(projectId).characters().find((c) => c.name.toLowerCase() === name.toLowerCase());
    body = [ch?.gender, ch?.age, ch?.description, ch?.notes].filter(Boolean).join(' · ') || 'Character in the script. Add notes in the characters database.';
  }
  return (
    <div className="context-menu" role="tooltip" style={{ left: Math.min(x, window.innerWidth - 380), top: y, width: 360, padding: 12, pointerEvents: 'none' }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{title} <span className="pill">{target?.kind || 'missing'}</span></div>
      <div className={target?.kind === 'scene' || (target?.kind === 'doc' && target.docKind === 'script') ? 'mono' : ''} style={{ whiteSpace: 'pre-wrap', fontSize: 12, color: 'var(--text-muted)', maxHeight: 180, overflow: 'hidden' }}>{body}</div>
    </div>
  );
}

/** Notes that link here ("Linked mentions"). */
function Backlinks({ docId }: { docId: string }) {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 4000);
    return () => clearInterval(t);
  }, []);
  const me = project?.documents.find((d) => d.id === docId);
  const links = useMemo(() => {
    if (!project || !me) return [];
    const out: { docId: string; name: string; line: string }[] = [];
    for (const d of project.documents) {
      if (d.kind !== 'notes' || d.id === docId) continue;
      const c = peek(`doc:${d.id}`) || acquire(`doc:${d.id}`);
      const text = c.ydoc.getText('md').toString();
      for (const line of text.split('\n')) {
        for (const name of parseBacklinkNames(line)) {
          if (name.toLowerCase() === me.name.toLowerCase()) out.push({ docId: d.id, name: d.name, line: line.trim() });
        }
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, me, tick]);
  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '6px 16px', maxHeight: '28%', overflow: 'auto', flex: 'none' }} aria-label="Backlinks">
      <button className="link" style={{ padding: 0, color: 'var(--text-muted)', fontSize: 12 }} onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? '▾' : '▸'} Linked mentions ({links.length})
      </button>
      {open && !links.length && <div className="faint" style={{ fontSize: 12, padding: '4px 0' }}>No other notes link to “{me?.name}” yet.</div>}
      {open &&
        links.map((l, i) => (
          <div key={i} className="list-item" style={{ padding: '4px 0', border: 0, fontSize: 13 }} role="button" tabIndex={0} onClick={() => useStore.getState().openTab({ kind: 'notes', docId: l.docId })}>
            <strong style={{ minWidth: 120 }}>{l.name}</strong>
            <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.line}</span>
          </div>
        ))}
    </div>
  );
}
