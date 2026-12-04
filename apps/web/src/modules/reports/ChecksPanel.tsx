import { layoutFor } from '#modules/pagination';
import { useMemo, useState } from 'react';
import { Wand2 } from 'lucide-react';
import { TextSelection } from 'prosemirror-state';
import { allLines, lineText, screenplaySchema as schema } from '@inkwell/shared/kernel';
import { checkFormat, checkTense, shorteningSuggestions } from '@inkwell/shared/modules/reports';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';
import { linePosById } from '../../kernel/editor/lines.js';
import { revealLine, visibleOffset } from '../../editor/navigation.js';

export function ChecksPanel({ docId }: { docId: string }) {
  const conn = useModel(useDoc(`doc:${docId}`));
  const [tab, setTab] = useState<'format' | 'tense' | 'shorten'>('format');
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  const results = useMemo(() => {
    if (!conn) return null;
    return { format: checkFormat(conn.script), tense: checkTense(conn.script), shorten: shorteningSuggestions(conn.script, layoutFor(conn.script)) };
  }, [conn, conn?.script]);
  if (!conn || !results) return null;
  const excerpts = new Map([...allLines(conn.script)].map(l => [l.id, lineText(l).trim()]));
  const context = (id: string) => <span className="issue-context">{excerpts.get(id)?.slice(0, 140) || 'Scene structure'}</span>;
  const openIssue = (id: string, start?: number, end?: number) => void revealLine(docId, id, start == null ? undefined : { start, end: end ?? start });
  const fixText = async (lineId: string, text?: string, type?: string, expected?: string) => {
    const v = await revealLine(docId, lineId);
    if (!v) return useStore.getState().toast('Open the script to apply fixes.');
    const p = linePosById(v.state.doc, lineId);
    if (p < 0) return;
    const node = v.state.doc.nodeAt(p)!;
    let visible = ''; node.forEach(n => { if (!n.marks.some(m => m.type.name === 'del')) visible += n.textContent; });
    if (expected != null && expected !== visible) return useStore.getState().toast('The text has changed. Review the updated check.', 'info');
    const tr = v.state.tr;
    if (type) tr.setNodeMarkup(p, undefined, { ...node.attrs, type });
    if (text != null) tr.replaceWith(p + 1, p + 1 + node.content.size, text ? schema.text(text) : []);
    v.dispatch(tr);
  };
  const fixRange = async (lineId: string, start: number, end: number, text: string, original: string) => {
    const v = await revealLine(docId, lineId, { start, end });
    if (!v) return useStore.getState().toast('Open the script to apply fixes.');
    const p = linePosById(v.state.doc, lineId);
    if (p < 0) return;
    const node = v.state.doc.nodeAt(p)!;
    let visible = ''; node.forEach(n => { if (!n.marks.some(m => m.type.name === 'del')) visible += n.textContent; });
    if (visible.slice(start, end) !== original) return useStore.getState().toast('The text has changed. Review the updated suggestion.', 'info');
    const tr = v.state.tr.insertText(text, p + 1 + visibleOffset(node, start), p + 1 + visibleOffset(node, end));
    v.dispatch(tr.setSelection(TextSelection.create(tr.doc, p + 1)).scrollIntoView());
  };
  return (
    <div className="panel">
      <div className="panel-tools">
        <button className={`chip ${tab === 'format' ? 'on' : ''}`} onClick={() => setTab('format')}>Format ({results.format.length})</button>
        <button className={`chip ${tab === 'tense' ? 'on' : ''}`} onClick={() => setTab('tense')}>Tense ({results.tense.length})</button>
        <button className={`chip ${tab === 'shorten' ? 'on' : ''}`} onClick={() => setTab('shorten')}>Shorten ({results.shorten.suggestions.length})</button>
      </div>
      {tab === 'format' && (
        <>
          {!results.format.length && <div className="empty">No format problems found.</div>}
          {results.format.map((i, k) => (
            <div key={k} className="issue" onClick={() => openIssue(i.lineId)}>
              <span className={`sev ${i.severity}`} aria-label={i.severity} />
              {/* The row's own control sits beside Fix, never around it. */}
              <span className="grow" role="button" tabIndex={0}>{i.message}{context(i.lineId)}</span>
              {i.fix && canEdit && (
                <button className="btn small" onClick={(e) => { e.stopPropagation(); fixText(i.lineId, i.fix!.text, i.fix!.type, excerpts.get(i.lineId)); }}>
                  <Wand2 size={11} /> Fix
                </button>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'tense' && (
        <>
          <p className="faint" style={{ fontSize: 12, padding: '6px 12px', margin: 0 }}>Possible present-tense rewrites. Review the context before applying a suggestion.</p>
          {!results.tense.length && <div className="empty">No present-progressive action found.</div>}
          {results.tense.map((t, k) => (
            <div key={k} className="issue" onClick={() => openIssue(t.lineId, t.start, t.end)}>
              <span className="sev warning" />
              <span className="grow" role="button" tabIndex={0}>
                “{t.original}” → <strong>{t.suggestion}</strong>{context(t.lineId)}
              </span>
              {canEdit && (
                <button className="btn small" onClick={(e) => { e.stopPropagation(); void fixRange(t.lineId, t.start, t.end, t.suggestion, t.original); }}>
                  Apply
                </button>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'shorten' && (
        <>
          <div className="card" style={{ margin: 10, fontSize: 13 }}>
            <strong>{results.shorten.suggestions.length}</strong> possible tightening opportunities. Estimates can overlap; check pagination after each edit.
          </div>
          {results.shorten.suggestions.map((s, k) => (
            <div key={k} className="issue" role="button" tabIndex={0} onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openIssue(s.lineId); } }} onClick={() => openIssue(s.lineId)}>
              <span className="sev info" />
              <span className="grow">{s.message}{context(s.lineId)}</span>
              <span className="faint" style={{ fontSize: 11 }}>−{s.linesSaved}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default function ChecksPanelEntry() {
  const docId = useStore(s => s.activeDocId);
  return docId ? <ChecksPanel docId={docId} /> : null;
}
