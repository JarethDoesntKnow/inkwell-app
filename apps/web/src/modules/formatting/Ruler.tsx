import { useEffect, useRef, useState } from 'react';
import type { EditorView } from 'prosemirror-view';
import { type Format, elementFormat } from '@inkwell/shared/modules/formatting';
import type { ScriptMeta } from '@inkwell/shared/kernel';
import { currentLine } from '../../kernel/editor/lines.js';

/**
 * Draggable margin ruler. Dragging a marker changes the current line's
 * margins; holding Shift applies the change to every line of that type
 * (updates the document's format overrides).
 */
export function Ruler({ view, format, meta, onMeta, version, readOnly }: { view: EditorView | null; format: Format; meta: ScriptMeta; onMeta: (patch: Partial<ScriptMeta>) => void; version: number; readOnly: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<null | { side: 'l' | 'r'; value: number; shift: boolean }>(null);
  void version;
  const l = view ? currentLine(view.state) : null;
  const type = (l?.node.attrs.type as string) || 'action';
  const e = elementFormat(format, type);
  const ml = (l?.node.attrs.ml as number | null) ?? e.marginLeft;
  const mrEdge = l?.node.attrs.mr != null ? format.page.pageWidth - (l!.node.attrs.mr as number) : (l?.node.attrs.ml != null ? e.marginLeft + e.width + 0 : e.marginLeft + e.width);
  const left = drag?.side === 'l' ? drag.value : ml;
  const right = drag?.side === 'r' ? drag.value : mrEdge;
  const W = format.page.pageWidth;

  /** Set a margin for the current line, or (all = true) for every line of this type. */
  const apply = (side: 'l' | 'r', value: number, all: boolean) => {
    if (!view) return;
    const lc = currentLine(view.state);
    if (!lc) return;
    if (all) {
      const cur = meta.formatOverrides?.[type] || {};
      const nl = side === 'l' ? value : e.marginLeft;
      const nr = side === 'r' ? value : e.marginLeft + e.width;
      onMeta({ formatOverrides: { ...(meta.formatOverrides || {}), [type]: { ...cur, marginLeft: Math.min(nl, nr - 0.5), width: Math.max(0.5, nr - nl) } } });
    } else {
      const attrs = { ...lc.node.attrs };
      if (side === 'l') attrs.ml = Math.max(0.2, Math.min(value, right - 0.5));
      else attrs.mr = Math.max(0.2, W - Math.max(value, left + 0.5));
      view.dispatch(view.state.tr.setNodeMarkup(lc.pos, undefined, attrs));
    }
  };
  const onKey = (side: 'l' | 'r') => (ev: React.KeyboardEvent) => {
    const cur = side === 'l' ? left : right;
    let next: number | null = null;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = cur - 0.1;
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = cur + 0.1;
    else if (ev.key === 'PageDown') next = cur - 1;
    else if (ev.key === 'PageUp') next = cur + 1;
    else if (ev.key === 'Home') {
      ev.preventDefault();
      reset();
      return;
    }
    if (next == null) return;
    ev.preventDefault();
    apply(side, Math.round(Math.max(0.2, Math.min(W - 0.2, next)) * 10) / 10, ev.shiftKey);
  };

  useEffect(() => {
    if (!drag) return;
    const move = (ev: PointerEvent) => {
      const r = ref.current!.getBoundingClientRect();
      const inch = Math.round(((ev.clientX - r.left) / r.width) * W * 10) / 10;
      setDrag((d) => (d ? { ...d, value: Math.max(0.2, Math.min(W - 0.2, inch)), shift: ev.shiftKey } : d));
    };
    const up = (ev: PointerEvent) => {
      const d = drag;
      setDrag(null);
      if (d) apply(d.side, d.value, ev.shiftKey || d.shift);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  const ticks = [];
  for (let i = 0; i <= W * 4; i++) ticks.push(<span key={i} className={`tick ${i % 4 === 0 ? 'major' : ''}`} style={{ left: `${(i / 4 / W) * 100}%` }}>{i % 4 === 0 && i > 0 && i < W * 4 ? i / 4 : ''}</span>);
  const reset = () => {
    if (!view) return;
    const lc = currentLine(view.state);
    if (!lc) return;
    view.dispatch(view.state.tr.setNodeMarkup(lc.pos, undefined, { ...lc.node.attrs, ml: null, mr: null }));
  };
  const custom = l?.node.attrs.ml != null || l?.node.attrs.mr != null;
  return (
    <div className="ruler-wrap" data-tooltip="Drag to change this line's margins. Hold Shift to change every line of this type.">
      <div className="ruler" ref={ref} style={{ width: `${W}in` }} aria-label={`Ruler for ${e.label}: left ${left.toFixed(1)} inches, right ${right.toFixed(1)} inches`}>
        <div className="ruler-active" style={{ left: `${(left / W) * 100}%`, width: `${((right - left) / W) * 100}%` }} />
        {ticks}
        {!readOnly && (
          <>
            <button className="ruler-handle left" role="slider" aria-orientation="horizontal" aria-valuemin={0.2} aria-valuemax={W} aria-valuenow={Math.round(left * 10) / 10} aria-valuetext={`${left.toFixed(1)} inches`} style={{ left: `${(left / W) * 100}%` }} aria-label={`Left margin of ${e.label}. Arrow keys move 0.1 inch, Shift applies to all ${e.label} lines, Home resets.`} onKeyDown={onKey('l')} onPointerDown={(ev) => { ev.preventDefault(); setDrag({ side: 'l', value: left, shift: ev.shiftKey }); }} />
            <button className="ruler-handle right" role="slider" aria-orientation="horizontal" aria-valuemin={0.2} aria-valuemax={W} aria-valuenow={Math.round(right * 10) / 10} aria-valuetext={`${right.toFixed(1)} inches`} style={{ left: `${(right / W) * 100}%` }} aria-label={`Right margin of ${e.label}. Arrow keys move 0.1 inch, Shift applies to all ${e.label} lines, Home resets.`} onKeyDown={onKey('r')} onPointerDown={(ev) => { ev.preventDefault(); setDrag({ side: 'r', value: right, shift: ev.shiftKey }); }} />
          </>
        )}
        {drag && <div className="ruler-tip" style={{ left: `${(drag.value / W) * 100}%` }}>{drag.value.toFixed(1)}″{drag.shift ? ` · all ${e.label}` : ''}</div>}
      </div>
      <div className="ruler-label">
        {e.label} {left.toFixed(1)}″–{right.toFixed(1)}″
        {custom && !readOnly && (
          <button className="link" onClick={reset}>
            reset
          </button>
        )}
      </div>
    </div>
  );
}
