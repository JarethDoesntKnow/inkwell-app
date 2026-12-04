import { useMemo, useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { revisionDateLabel } from '@inkwell/shared/kernel';
import { type ScriptDoc } from '@inkwell/shared/kernel';
import { charsFor } from '@inkwell/shared/modules/formatting';
import { paginate, pageLineText, type PageLine, type Layout } from '@inkwell/shared/modules/pagination';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { TitlePageSheet } from '../../kernel/ui/TitlePageSheet.js';
import { useFitZoom } from '../../lib/hooks.js';
import { plural, screenTime } from '../../lib/format.js';
import { useStore, type PdfPreviewSettings } from '../../lib/store.js';
import { exportPageIndices, exportSceneExcerpt } from './exportRange.js';

/** Exact print preview: the same page layout the PDF exporter draws. */
export function PreviewView({ docId, pdfSettings }: { docId: string; pdfSettings?: PdfPreviewSettings }) {
  const conn = useModel(useDoc(`doc:${docId}`));
  if (!conn) return <div className="empty">Loading…</div>;
  return <PreviewDocument docId={docId} script={conn.script} pdfSettings={pdfSettings} />;
}

function PreviewDocument({ docId, script, pdfSettings }: { docId: string; script: ScriptDoc; pdfSettings?: PdfPreviewSettings }) {
  const [notes, setNotes] = useState(pdfSettings?.notes ?? false);
  const [recipients, setRecipients] = useState(() => {
    const raw = pdfSettings?.recipients ?? '';
    const list = raw.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    return list.length > 1 ? raw : list[0] || '';
  });
  const [recipientIndex, setRecipientIndex] = useState(0);
  const [titlePage, setTitlePage] = useState(pdfSettings?.titlePage ?? true);
  const recipientList = recipients.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const watermark = recipientList[recipientIndex] || recipientList[0] || '';
  const bodyRef = useRef<HTMLDivElement>(null);
  const fit = useFitZoom(bodyRef, 8.5 * 96, 48, 0.1);
  const range = pdfSettings?.range;
  const preview = useMemo(() => {
    try {
      const document = range?.kind === 'scenes' ? exportSceneExcerpt(script, range) : script;
      const layout = paginate(document, { includeNonPrinting: notes });
      const pages = range?.kind === 'pages' ? exportPageIndices(layout, range) : undefined;
      return { document, layout, pages };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }, [script, notes, range]);
  return (
    <div className="panel">
      <div className="view-header">
        <span className="title"><Printer size={14} /> Print preview</span>
        {preview.layout && <span className="muted" style={{ fontSize: 12 }}>
          {plural(preview.pages?.length ?? preview.layout.pages.length, 'page')}
          {range ? ` · ${range.kind === 'pages' ? 'Page range' : 'Scene excerpt'}` : ` · ${screenTime(preview.layout.minutes)}`}
        </span>}
        <span className="grow" />
        <label className="check" style={{ fontSize: 12 }}><input type="checkbox" checked={titlePage} onChange={(e) => setTitlePage(e.target.checked)} /> Title page</label>
        <button className="btn small" onClick={() => useStore.setState({ modal: { kind: 'titlepage', docId } })}>Edit title page</button>
        <label className="check" style={{ fontSize: 12 }}><input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} /> With notes</label>
        {recipientList.length > 1 ? (
          <label className="check" style={{ fontSize: 12, minWidth: 0 }}>Preview recipient
            <select aria-label="Preview recipient" value={recipientIndex} onChange={(e) => setRecipientIndex(Number(e.target.value))} style={{ maxWidth: 180, minWidth: 0 }}>
              {recipientList.map((recipient, i) => <option key={i} value={i}>{recipient}</option>)}
            </select>
          </label>
        ) : <input placeholder="Watermark" value={recipients} onChange={(e) => setRecipients(e.target.value)} style={{ width: 130, padding: '3px 6px' }} aria-label="Watermark" />}
        <button className="btn small primary" onClick={() => useStore.setState({ modal: { kind: 'export', docId, pdfSettings: { recipients, notes, titlePage, range } } })}><Download size={13} /> Export PDF…</button>
      </div>
      <div className="view-body" style={{ background: 'var(--bg-alt)' }} ref={bodyRef}>
        {preview.layout
          ? <ScriptPages script={preview.document} layout={preview.layout} pages={preview.pages} zoom={fit} titlePage={titlePage} watermark={watermark} />
          : <div className="empty" role="status">{preview.error} Open Export PDF to choose another range.</div>}
      </div>
    </div>
  );
}

/** Script pages laid out exactly as printed (used by print preview and history). */
export function ScriptPages({ script, layout: given, pages, zoom = 1, titlePage = true, watermark = '' }: { script: ScriptDoc; layout?: Layout; pages?: number[]; zoom?: number; titlePage?: boolean; watermark?: string }) {
  const layout = useMemo(() => given || paginate(script), [given, script]);
  const f = layout.format;
  const meta = script.meta;
  const tp = meta.titlePage || {};
  const revs = meta.revisions?.drafts || [];
  const showNums = meta.sceneNumbers?.show !== false && f.sceneNumberSide !== 'none';
  const line = (l: PageLine, k: number) => {
    const text = pageLineText(l);
    const cols = charsFor(l.width);
    const style: React.CSSProperties = { top: `${f.page.marginTop + l.slot / 6}in`, left: `${l.x}in`, width: `${cols / 10}in`, textAlign: l.align, fontWeight: l.bold ? 700 : undefined, fontStyle: l.italic ? 'italic' : undefined, textDecoration: l.underline ? 'underline' : undefined };
    return (
      <div key={k}>
        <div className={`pl ${l.nonPrinting ? 'np' : ''}`} style={style}>
          {l.runs.filter((r) => !r.del && r.text).map((r, i) => (
            <span key={i} style={{ fontWeight: r.bold ? 700 : undefined, fontStyle: r.italic ? 'italic' : undefined, textDecoration: r.underline ? 'underline' : undefined }}>{r.text}</span>
          )) || text}
        </div>
        {l.sceneNumber && showNums && (f.sceneNumberSide === 'left' || f.sceneNumberSide === 'both') && <div className="pl" style={{ top: style.top, left: `${f.page.sceneNumberLeftX}in` }}>{l.sceneNumber}</div>}
        {l.sceneNumber && showNums && (f.sceneNumberSide === 'right' || f.sceneNumberSide === 'both') && <div className="pl" style={{ top: style.top, right: `${f.page.pageWidth - f.page.sceneNumberRightX}in` }}>{l.sceneNumber}</div>}
        {l.revised && <div className="pl" style={{ top: style.top, left: `${f.page.revisionMarkX}in` }}>{meta.revisions?.mark || '*'}</div>}
      </div>
    );
  };
  return (
    <div className="preview-pages" style={{ zoom }}>
          {titlePage && (tp.title || tp.authors) && <TitlePageSheet tp={tp} watermark={watermark} />}
          {layout.pages.map((p, pi) => {
            if (pages && !pages.includes(pi)) return null;
            const rev = p.revisions.map((id) => revs.find((r) => r.id === id)).filter(Boolean).sort((a, b) => revs.indexOf(a!) - revs.indexOf(b!)).pop() || (meta.revisions?.headerAllPages ? revs[revs.length - 1] : undefined);
            return (
              <div key={pi} className="ppage" aria-label={`Page ${p.label}`} style={rev ? { boxShadow: `0 2px 12px rgba(0,0,0,.35), inset 0 0 0 6px ${rev.color}` } : undefined}>
                {(pi > 0 || f.firstPageNumber) && <div className="pnum" style={{ top: `${f.page.headerY}in`, right: `${f.page.pageWidth - f.page.pageNumberRight}in` }}>{p.label}.</div>}
                {rev && <div className="pnum" style={{ top: `${f.page.headerY}in`, right: `${f.page.pageWidth - f.page.pageNumberRight + 0.3 + (p.label.length + 1) / 10}in` }}>{rev.name} {rev.date ? revisionDateLabel(rev.date) : ''}</div>}
                {p.lines.map(line)}
                {watermark && <div className="wm">{watermark.toUpperCase()}</div>}
              </div>
            );
          })}
        </div>
  );
}
