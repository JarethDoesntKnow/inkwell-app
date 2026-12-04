import { useEffect, useRef, useState } from 'react';
import type { EditorView } from 'prosemirror-view';
import { TextSelection } from 'prosemirror-state';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { findKey } from './plugins.js';

export function FindBar({ view, replace, onClose, readOnly }: { view: EditorView; replace: boolean; onClose: () => void; readOnly: boolean }) {
  const [q, setQ] = useState(findKey.getState(view.state)?.query || '');
  const [r, setR] = useState('');
  const [cs, setCs] = useState(false);
  const [re, setRe] = useState(false);
  const [ww, setWw] = useState(false);
  const [showReplace, setShowReplace] = useState(replace);
  const input = useRef<HTMLInputElement>(null);
  const [, force] = useState(0);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  useEffect(() => {
    setShowReplace(replace);
  }, [replace]);
  useEffect(() => {
    view.dispatch(view.state.tr.setMeta(findKey, { query: q, caseSensitive: cs, regex: re, wholeWord: ww, current: 0 }));
    go(0);
    force((x) => x + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, cs, re, ww]);
  useEffect(
    () => () => {
      view.dispatch(view.state.tr.setMeta(findKey, { query: '' }));
    },
    [view],
  );
  const st = findKey.getState(view.state);
  const go = (i: number) => {
    const s = findKey.getState(view.state);
    if (!s || !s.matches.length) return;
    const k = ((i % s.matches.length) + s.matches.length) % s.matches.length;
    const m = s.matches[k];
    view.dispatch(view.state.tr.setMeta(findKey, { current: k }).setSelection(TextSelection.create(view.state.doc, m.from, m.to)));
    // ProseMirror skips scrolling when the browser selection is outside the editor.
    const scroller = view.dom.closest('.editor-scroll');
    const match = view.dom.querySelector('.find-match.current');
    const rect = match?.getClientRects()[0];
    if (scroller && rect) {
      const viewport = scroller.getBoundingClientRect();
      const right = viewport.left + scroller.clientWidth;
      const left = rect.left < viewport.left ? rect.left - viewport.left : Math.max(0, rect.right - right);
      scroller.scrollBy({
        top: rect.top - viewport.top - (scroller.clientHeight - rect.height) / 2,
        left,
        behavior: 'instant',
      });
    }
    force((x) => x + 1);
  };
  const draft = () => {
    const y = (view.dom as HTMLElement).closest('.script-tab') ? null : null;
    void y;
    return null as string | null;
  };
  void draft;
  const replaceOne = () => {
    const s = findKey.getState(view.state);
    if (!s || !s.matches.length) return;
    const m = s.matches[s.current];
    const tr = view.state.tr.insertText(r, m.from, m.to);
    view.dispatch(tr);
    go(s.current);
  };
  const replaceAll = () => {
    const s = findKey.getState(view.state);
    if (!s || !s.matches.length) return;
    let tr = view.state.tr;
    for (const m of [...s.matches].reverse()) tr = tr.insertText(r, m.from, m.to);
    view.dispatch(tr);
    force((x) => x + 1);
  };
  const count = st?.matches.length || 0;
  return (
    <div className="find-bar" role="search" onKeyDown={(e) => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }}>
      <div className="find-row">
        <input
          ref={input}
          aria-label="Find"
          placeholder="Find"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              go((st?.current || 0) + (e.shiftKey ? -1 : 1));
            }
          }}
        />
        <span className="find-count" aria-live="polite">
          {q ? (count ? `${(st?.current || 0) + 1} of ${count}` : 'No results') : ''}
        </span>
        <button className={`chip ${cs ? 'on' : ''}`} aria-pressed={cs} data-tooltip="Match case" onClick={() => setCs(!cs)}>
          Aa
        </button>
        <button className={`chip ${ww ? 'on' : ''}`} aria-pressed={ww} data-tooltip="Whole word" onClick={() => setWw(!ww)}>
          “ab”
        </button>
        <button className={`chip ${re ? 'on' : ''}`} aria-pressed={re} data-tooltip="Regular expression" onClick={() => setRe(!re)}>
          .*
        </button>
        <button className="icon-btn" data-tooltip="Previous (Shift+Enter)" aria-label="Previous match" onClick={() => go((st?.current || 0) - 1)}>
          <ChevronUp size={16} />
        </button>
        <button className="icon-btn" data-tooltip="Next (Enter)" aria-label="Next match" onClick={() => go((st?.current || 0) + 1)}>
          <ChevronDown size={16} />
        </button>
        {!readOnly && (
          <button className="link" onClick={() => setShowReplace(!showReplace)}>
            {showReplace ? 'Hide replace' : 'Replace…'}
          </button>
        )}
        <button className="icon-btn" aria-label="Close find" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {showReplace && !readOnly && (
        <div className="find-row">
          <input aria-label="Replace with" placeholder="Replace with" value={r} onChange={(e) => setR(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && replaceOne()} />
          <button className="btn small" onClick={replaceOne} disabled={!count}>
            Replace
          </button>
          <button className="btn small" onClick={replaceAll} disabled={!count}>
            Replace all ({count})
          </button>
        </div>
      )}
    </div>
  );
}
