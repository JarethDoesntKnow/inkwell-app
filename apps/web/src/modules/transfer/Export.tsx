import { useModules } from '../../core/modules/context.js';
import type { DocumentExportSpec } from '../../core/modules/api.js';
import { exportPageIndices, exportSceneExcerpt, loadFonts, pageOptions, rangeBounds, sceneOptions, type ExportRange } from '#modules/pdf';
import { ActionHost, ModalHost } from '../../core/modules/hosts.js';
import { carriedAssets, collectCarried, prepareScript, FRAGMENT } from '@inkwell/shared/kernel';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { zipSync } from 'fflate';
import { paginate } from '@inkwell/shared/modules/pagination';
import { EXPORT_FORMATS, exportText, writeDocx, type ExportFormat } from '@inkwell/shared/modules/transfer';
import { useStore, type PdfPreviewSettings } from '../../lib/store.js';
import { acquire, peek, release } from '../../kernel/sync/connections.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { api, download } from '../../lib/api.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

const CANCELLED = new Error('Export cancelled');
/** Downloads made by an export that is still open. Closing the dialog (Cancel, Escape, ×) stops a running export before it saves anything. */
function useExportDownloads() {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const check = () => {
    if (!open.current) throw CANCELLED;
  };
  const save: typeof download = (...args) => {
    check();
    download(...args);
  };
  return { check, save };
}

function safe(s: string) {
  return s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim() || 'script';
}

export function ExportModal({ docId, onClose, pdfSettings }: { docId: string; onClose: () => void; pdfSettings?: PdfPreviewSettings }) {
  const kind = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === docId)?.kind);
  const spec = useModules().documentExports.list().find(entry => entry.kind === kind);
  if (spec) return <DocExportModal docId={docId} spec={spec} onClose={onClose} />;
  return <ScriptExportModal docId={docId} onClose={onClose} pdfSettings={pdfSettings} />;
}

function DocExportModal({ docId, spec, onClose }: { docId: string; spec: DocumentExportSpec; onClose: () => void }) {
  const doc = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === docId));
  const { formats } = spec;
  const [format, setFormat] = useState(formats[0].id);
  const [busy, setBusy] = useState(false);
  const name = safe(doc?.name || spec.fallbackName);
  const { save } = useExportDownloads();
  const run = async () => {
    if (busy) return;
    setBusy(true);
    const c = acquire(`doc:${docId}`);
    try {
      await new Promise((r) => setTimeout(r, c.localLoaded || c.state === 'synced' ? 0 : 800));
      const f = formats.find((x) => x.id === format)!;
      const body = await spec.serialize(c.ydoc, format, doc?.name || '');
      save(`${name}.${f.ext}`, body, f.mime + ';charset=utf-8');
      useStore.getState().toast(`Exported ${f.label}.`, 'success');
      onClose();
    } catch (e) {
      if (e !== CANCELLED) useStore.getState().toast(`Export failed: ${(e as Error).message}`, 'error');
    } finally {
      release(`doc:${docId}`);
      setBusy(false);
    }
  };
  return (
    <ModalFrame title={spec.title} onClose={onClose} foot={<><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={run} aria-disabled={busy} aria-busy={busy}>{busy ? 'Exporting…' : 'Export'}</button></>}>
      <div className="modal-body">
        <div className="template-grid" role="radiogroup" aria-label="Format">
          {formats.map((f) => (
            <button key={f.id} role="radio" aria-checked={format === f.id} className={`template-opt ${format === f.id ? 'selected' : ''}`} onClick={() => setFormat(f.id)}>
              <strong>{f.label}</strong>
              <small>.{f.ext}</small>
            </button>
          ))}
        </div>
      </div>
    </ModalFrame>
  );
}

function ScriptExportModal({ docId, onClose, pdfSettings }: { docId: string; onClose: () => void; pdfSettings?: PdfPreviewSettings }) {
  const doc = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.documents.find((d) => d.id === docId));
  const conn = useModel(useDoc(`doc:${docId}`));
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [notes, setNotes] = useState(pdfSettings?.notes ?? false);
  const [titlePage, setTitlePage] = useState(pdfSettings?.titlePage ?? true);
  const [recipients, setRecipients] = useState(pdfSettings?.recipients ?? '');
  const [password, setPassword] = useState('');
  const [editingTitlePage, setEditingTitlePage] = useState(false);
  const editTitlePage = useRef<HTMLButtonElement>(null);
  const returningFromTitlePage = useRef(false);
  const closeTitlePage = useCallback(() => {
    returningFromTitlePage.current = true;
    setEditingTitlePage(false);
  }, []);
  useLayoutEffect(() => {
    if (!editingTitlePage && returningFromTitlePage.current) {
      editTitlePage.current?.focus({ preventScroll: true });
      returningFromTitlePage.current = false;
    }
  }, [editingTitlePage]);
  const [busy, setBusy] = useState(false);
  const [rangeKind, setRangeKind] = useState<'all' | ExportRange['kind']>(pdfSettings?.range?.kind ?? 'all');
  const [from, setFrom] = useState(pdfSettings?.range?.from ?? '');
  const [through, setThrough] = useState(pdfSettings?.range?.through ?? '');
  const range: ExportRange | undefined = rangeKind === 'all' ? undefined : { kind: rangeKind, from, through };
  const script = conn && (conn.provider.isSynced || (conn.localLoaded && conn.ydoc.getXmlFragment(FRAGMENT).length > 0)) ? conn.script : null;
  const options = useMemo(() => {
    if (!script || rangeKind === 'all') return [];
    return rangeKind === 'pages' ? pageOptions(paginate(script, { includeNonPrinting: notes })) : sceneOptions(script);
  }, [script, rangeKind, notes]);
  const start = options.findIndex((option) => option.value === from);
  const pageRangeUnavailable = rangeKind === 'pages' && format !== 'pdf';
  const bounds = range && rangeBounds(options, range);
  const ready = !!script && !pageRangeUnavailable && (!range || !!bounds);
  const setRangeMode = (kind: 'all' | ExportRange['kind']) => {
    setRangeKind(kind);
    setFrom('');
    setThrough('');
  };
  const name = safe(doc?.name || 'script');
  const { check, save } = useExportDownloads();
  const openPreview = () => {
    if (!ready || busy) return;
    onClose();
    useStore.getState().openTab({ kind: 'preview', docId, pdfSettings: { recipients, notes, titlePage, range } }, { split: 'row' });
  };
  const run = async () => {
    if (!conn || !ready || busy) return;
    setBusy(true);
    try {
      const fullScript = conn.script;
      const script = range?.kind === 'scenes' ? exportSceneExcerpt(fullScript, range) : fullScript;
      const meta = EXPORT_FORMATS.find((f) => f.id === format)!;
      if (format === 'pdf') {
        const layout = paginate(script, { includeNonPrinting: notes });
        const pages = range?.kind === 'pages' ? exportPageIndices(layout, range) : undefined;
        const { renderPdf } = await import('@inkwell/shared/modules/pdf');
        const fonts = await loadFonts();
        let comments: { lineId: string; author: string; text: string; quote?: string; replies?: { author: string; text: string }[] }[] = [];
        if (notes) {
          const cc = acquire(`comments:${docId}`);
          await new Promise((r) => setTimeout(r, 400));
          const threads = cc.ydoc.getMap('threads').toJSON() as Record<string, { lineId: string; quote?: string; resolved?: boolean; messages: { authorName: string; text: string }[] }>;
          comments = Object.values(threads).filter((t) => !t.resolved && t.messages?.length).map((t) => ({ lineId: t.lineId, quote: t.quote, author: t.messages[0].authorName, text: t.messages[0].text, replies: t.messages.slice(1).map((m) => ({ author: m.authorName, text: m.text })) }));
          release(`comments:${docId}`);
        }
        const list = recipients.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
        const opts = { fonts, includeNotes: notes, comments, password: password || undefined, titlePage, pages };
        if (list.length > 1) {
          const files: Record<string, Uint8Array> = {};
          for (const r of list) {
            check();
            files[`${name} - ${safe(r)}.pdf`] = await renderPdf(script, layout, { ...opts, watermark: r });
          }
          save(`${name} - watermarked.zip`, zipSync(files), 'application/zip');
        } else {
          const bytes = await renderPdf(script, layout, { ...opts, watermark: list[0] });
          save(`${name}${list[0] ? ' - ' + safe(list[0]) : ''}.pdf`, bytes, 'application/pdf');
        }
      } else if (format === 'docx') save(`${name}.docx`, writeDocx(script), meta.mime);
      else if (format === 'json' || format === 'fdx') {
        // Inkwell JSON and Final Draft carry the breakdown kept in the project document
        const projectId = useStore.getState().projectId;
        const project = projectId ? peek(`project:${projectId}`)?.ydoc : undefined;
        const context = project ? { project, docId, script } : null;
        // tags carry their elements' current names, as in server exports.
        // Collecting whole-document breakdown data would treat excluded scenes as deleted.
        const snapshot = context ? (range ? prepareScript(context) : collectCarried(context)) : script;
        if (carriedAssets(snapshot.meta.extensions?.modules ?? {}).size) {
          if (!navigator.onLine) throw new Error('Connect to export the attached images.');
          const response = await fetch('/api/docs/' + encodeURIComponent(docId) + '/export/' + format);
          if (!response.ok) {
            const detail = await response.json().catch(() => null);
            throw new Error(detail?.error || 'The attached images could not be exported.');
          }
          save(`${name}.${meta.ext}`, await response.blob(), meta.mime + ';charset=utf-8');
        } else save(`${name}.${meta.ext}`, exportText(snapshot, format), meta.mime + ';charset=utf-8');
      } else save(`${name}.${meta.ext}`, exportText(script, format), meta.mime + ';charset=utf-8');
      useStore.getState().toast(`Exported ${meta.label}.`, 'success');
      onClose();
    } catch (e) {
      if (e !== CANCELLED) useStore.getState().toast(`Export failed: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (editingTitlePage) {
    return <ModalHost kind="titlepage" value={{ docId }} onClose={closeTitlePage} />;
  }
  return (
    <ModalFrame title="Export" onClose={onClose} className="wide" foot={<><button className="btn" onClick={openPreview} disabled={!ready} aria-disabled={busy}>Print preview</button><span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={run} aria-disabled={!ready || busy} aria-busy={busy}>{busy ? 'Exporting…' : 'Export'}</button></>}>
      <div className="modal-body">
        <div className="template-grid" role="radiogroup" aria-label="Format">
          {EXPORT_FORMATS.map((f) => (
            <button key={f.id} role="radio" aria-checked={format === f.id} className={`template-opt ${format === f.id ? 'selected' : ''}`} onClick={() => setFormat(f.id)}>
              <strong>{f.label}</strong>
              <small>.{f.ext}</small>
            </button>
          ))}
        </div>
        <div className="export-range">
          <label className="field">
            <span>Export range</span>
            <select value={rangeKind} onChange={(event) => setRangeMode(event.target.value as typeof rangeKind)}>
              <option value="all">Entire script</option>
              <option value="pages" disabled={format !== 'pdf'}>Page range (PDF)</option>
              <option value="scenes">Scene range</option>
            </select>
          </label>
          {range && !pageRangeUnavailable && (
            <>
              <label className="field">
                <span>{range.kind === 'pages' ? 'From page' : 'From scene'}</span>
                <select value={start < 0 ? '' : from} disabled={!options.length} onChange={(event) => {
                  const value = event.target.value;
                  setFrom(value);
                  if (!rangeBounds(options, { ...range, from: value })) setThrough(value);
                }}>
                  <option value="" disabled>Select {range.kind === 'pages' ? 'a page' : 'a scene'}</option>
                  {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="field">
                <span>{range.kind === 'pages' ? 'Through page' : 'Through scene'}</span>
                <select value={bounds ? through : ''} disabled={start < 0} onChange={(event) => setThrough(event.target.value)}>
                  <option value="" disabled>Select {range.kind === 'pages' ? 'a page' : 'a scene'}</option>
                  {start >= 0 && options.slice(start).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
        {!script && <p className="export-range-help muted" role="status">Loading script…</p>}
        {script && range && (
          <p className="export-range-help muted" role="status">
            {pageRangeUnavailable ? 'Page ranges are available for PDF. Choose a scene range or the entire script for this format.'
              : !options.length ? 'This script has no scene headings.'
              : from && through && !bounds ? 'The selected range changed. Choose the start and end again.'
              : range.kind === 'pages' ? 'Uses the script’s PDF page labels. The title page is controlled separately.'
              : 'Includes only the selected scenes. PDF excerpts start on page 1.'}
          </p>
        )}
        {format === 'pdf' && (
          <div className="col">
            <div className="row">
              <label className="check">
                <input type="checkbox" className="toggle" checked={titlePage} onChange={(e) => setTitlePage(e.target.checked)} /> Include title page
              </label>
              <button type="button" className="link"
                ref={editTitlePage} aria-disabled={busy} onClick={() => { if (!busy) setEditingTitlePage(true); }}>
                Edit title page…
              </button>
            </div>
            <label className="check">
              <input type="checkbox" className="toggle" checked={notes} onChange={(e) => setNotes(e.target.checked)} /> PDF with notes (prints script notes, synopses and open comments)
            </label>
            <label className="field">
              <span>Watermark recipients (one per line or comma separated; several names produce one PDF each)</span>
              <textarea rows={3} value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="e.g. Jane Producer, Studio Reader" />
            </label>
            <label className="field">
              <span>Password to open the PDF (optional, AES-256)</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
          </div>
        )}
        <ActionHost slot="export.actions" docId={docId} />
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>Exports are generated on this device and work offline.</p>
      </div>
    </ModalFrame>
  );
}
