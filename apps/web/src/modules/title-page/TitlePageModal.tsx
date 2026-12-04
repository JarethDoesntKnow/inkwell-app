import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import { writeMeta, readMeta, type TitlePage } from '@inkwell/shared/kernel';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { TitlePageSheet } from '../../kernel/ui/TitlePageSheet.js';
import { useMediaQuery } from '../../lib/hooks.js';
import { useStore } from '../../lib/store.js';

const TITLE_PAGE_W = 8.5 * 96;
const TITLE_PAGE_H = 11 * 96;

function ScaledTitlePage({ tp, stageRef, fitHeight, padX = 16, padY = 16, ariaLabel = 'Title page preview' }: { tp: TitlePage; stageRef: React.RefObject<HTMLElement | null>; fitHeight: boolean; padX?: number; padY?: number; ariaLabel?: string }) {
  const [scale, setScale] = useState(0.35);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(0, el.clientWidth - padX);
      const h = Math.max(0, el.clientHeight - padY);
      if (!w) return;
      const s = fitHeight && h > 0 ? Math.min(w / TITLE_PAGE_W, h / TITLE_PAGE_H, 1) : Math.min(w / TITLE_PAGE_W, 1);
      setScale(Math.max(0.15, s));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageRef, fitHeight, padX, padY]);
  return (
    <div className="titlepage-frame" style={{ width: TITLE_PAGE_W * scale, height: TITLE_PAGE_H * scale }}>
      <TitlePageSheet
        tp={tp}
        showPlaceholder
        ariaLabel={ariaLabel}
        style={{ transform: `scale(${scale})`, transformOrigin: 'top left', boxShadow: 'none' }}
      />
    </div>
  );
}

function TitlePageLightbox({ tp, compact, onClose }: { tp: TitlePage; compact: boolean; onClose: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        closeRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const pad = compact ? 8 : 24;
  return createPortal(
    <div className="titlepage-lightbox" role="dialog" aria-modal="true" aria-label="Enlarged preview" onClick={onClose}>
      <button type="button" ref={closeRef} className="btn titlepage-lightbox-close" aria-label="Close enlarged preview" onClick={(e) => { e.stopPropagation(); onClose(); }}>
        <X size={16} /> Close
      </button>
      <div className="titlepage-lightbox-stage" ref={stageRef}>
        <ScaledTitlePage tp={tp} stageRef={stageRef} fitHeight padX={pad} padY={pad} ariaLabel="Enlarged title page preview" />
      </div>
    </div>,
    document.body,
  );
}

export default function TitlePageModal({ value: { docId }, onClose }: { value: { docId: string }; onClose: () => void }) {
  const [draft, setTp] = useState<TitlePage>();
  const [enlarged, setEnlarged] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const stacked = useMediaQuery('(max-width: 899px)');
  const conn = useDoc('doc:' + docId);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const openEnlarged = useCallback(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setEnlarged(true);
  }, []);
  const closeEnlarged = useCallback(() => {
    setEnlarged(false);
    const prev = returnFocusRef.current;
    if (prev && prev.isConnected) requestAnimationFrame(() => prev.focus({ preventScroll: true }));
  }, []);
  const ready = conn?.name === 'doc:' + docId &&
    (conn.provider.isSynced || (conn.localLoaded && conn.ydoc.getMap('meta').size > 0));
  if (!ready) return <ModalFrame key="loading" title="Title page" onClose={onClose}>
    <div className="modal-body" role="status">Loading title page…</div>
  </ModalFrame>;
  const canEdit = !conn.readOnly && (project?.role === 'owner' || project?.role === 'editor');
  const tp = draft ?? readMeta(conn.ydoc).titlePage ?? {};
  const save = () => {
    if (!canEdit) return;
    writeMeta(conn.ydoc, { titlePage: tp });
    onClose();
    useStore.getState().toast('Title page saved.', 'success');
  };
  const update = (k: keyof TitlePage, value: string) => {
    setTp((prev) => ({ ...(prev ?? readMeta(conn.ydoc).titlePage ?? {}), [k]: value }));
  };
  const f = (k: keyof TitlePage, label: string, multi = false, ph = '', rows = 2) => (
    <label className="field">
      <span>{label}</span>
      {multi ? <textarea rows={rows} value={(tp[k] as string) || ''} placeholder={ph} disabled={!canEdit} onChange={(e) => update(k, e.target.value)} /> : <input value={(tp[k] as string) || ''} placeholder={ph} disabled={!canEdit} onChange={(e) => update(k, e.target.value)} />}
    </label>
  );
  return (
    <ModalFrame key="form" title="Title page" onClose={onClose} className="titlepage-modal" foot={<><button className="btn" onClick={onClose}>Cancel</button>{canEdit && <button className="btn primary" onClick={save}>Save title page</button>}</>}>
      <div className="modal-body titlepage-body">
        <div className="col titlepage-form">
          {f('title', 'Title', true, 'THE TITLE', 2)}
          {f('credit', 'Credit', false, 'Written by')}
          {f('authors', 'Author(s)', true, 'One per line', 2)}
          {f('source', 'Source', true, 'Based on the novel by…', 2)}
          <div className="row titlepage-row">
            <div className="grow">{f('draftDate', 'Draft date', false, new Date().toLocaleDateString())}</div>
            <div className="grow">{f('copyright', 'Copyright', false, '© 2026')}</div>
          </div>
          {f('contact', 'Contact', true, 'Agent / email / phone', 3)}
          {f('notes', 'Notes (e.g. WGA registration)', true, '', 2)}
        </div>
        <div className="titlepage-preview-pane">
          <div className="titlepage-preview-bar">
            <span className="muted">Preview</span>
            <button type="button" className="btn small" onClick={openEnlarged}>
              <Maximize2 size={13} /> Enlarge
            </button>
          </div>
          <div className="titlepage-preview-stage" ref={stageRef}>
            <div
              className="titlepage-preview-trigger"
              role="button"
              tabIndex={0}
              aria-label="Enlarge title page preview"
              onClick={openEnlarged}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openEnlarged();
                }
              }}
            >
              <ScaledTitlePage tp={tp} stageRef={stageRef} fitHeight={!stacked} padX={stacked ? 8 : 16} padY={stacked ? 8 : 16} ariaLabel="Title page preview" />
            </div>
          </div>
        </div>
      </div>
      {enlarged && <TitlePageLightbox tp={tp} compact={stacked} onClose={closeEnlarged} />}
    </ModalFrame>
  );
}
