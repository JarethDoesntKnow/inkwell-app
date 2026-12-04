import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { linePosById } from '../../kernel/editor/lines.js';
import { focusLine, viewsFor } from '../../kernel/editor/registry.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';

export function LineVersionsModal({ docId, lineId, onClose }: { docId: string; lineId: string; onClose: () => void }) {
  const [data, setData] = useState<null | { current: string | null; versions: { label: string; when: number; ref: string; type: string; runs: { text: string; bold?: boolean; italic?: boolean; underline?: boolean }[]; text: string }[] }>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<NonNullable<typeof data>>(`docs/${docId}/lines/${lineId}/versions`).then(setData, (e) => setErr(e.message));
  }, [docId, lineId]);
  const revert = (v: NonNullable<typeof data>['versions'][number]) => {
    const view = viewsFor(docId)[0];
    if (!view) return;
    const p = linePosById(view.state.doc, lineId);
    if (p < 0) return;
    const node = view.state.doc.nodeAt(p)!;
    const content = v.runs.filter((r) => r.text).map((r) => schema.text(r.text, [r.bold && schema.marks.bold.create(), r.italic && schema.marks.italic.create(), r.underline && schema.marks.underline.create()].filter(Boolean) as never));
    // change only what differs from the chosen version: in a revision the
    // differing words are struck/added, and words that are already the same
    // (e.g. the original words of a line revised in this draft) stay untouched
    const tr = view.state.tr;
    const visible: { pos: number; ch: string }[] = [];
    node.forEach((t, off) => {
      if (!t.isText || t.marks.some((m) => m.type === schema.marks.del)) return;
      for (let k = 0; k < t.text!.length; k++) visible.push({ pos: p + 1 + off + k, ch: t.text![k] });
    });
    const target = content.map((c) => c.text).join('');
    let pre = 0;
    while (pre < visible.length && pre < target.length && visible[pre].ch === target[pre]) pre++;
    let suf = 0;
    while (suf < visible.length - pre && suf < target.length - pre && visible[visible.length - 1 - suf].ch === target[target.length - 1 - suf]) suf++;
    const from = pre < visible.length ? visible[pre].pos : p + 1 + node.content.size;
    const to = visible.length - suf > pre ? visible[visible.length - 1 - suf].pos + 1 : from;
    const middle = target.slice(pre, target.length - suf);
    if (to > from || middle) {
      if (middle) tr.insertText(middle, from, to);
      else tr.delete(from, to);
    }
    if (node.attrs.type !== v.type) tr.setNodeMarkup(tr.mapping.map(p), undefined, { ...tr.doc.nodeAt(tr.mapping.map(p))!.attrs, type: v.type });
    view.dispatch(tr);
    onClose();
    focusLine(docId, lineId);
    useStore.getState().toast('Line reverted.', 'success');
  };
  return (
    <ModalFrame title="Revert line to a previous draft" onClose={onClose} className="wide">
      <div className="modal-body">
        {err && <div className="danger-text">{err}</div>}
        {!data && !err && <div className="muted">Looking through drafts and history…</div>}
        {data && (
          <>
            <div className="card mono" style={{ whiteSpace: 'pre-wrap' }}>
              <div className="faint" style={{ fontFamily: 'var(--ui-font)', fontSize: 12 }}>Current</div>
              {data.current ?? '(line not found)'}
            </div>
            {!data.versions.length && <div className="empty">No earlier versions of this line. Save named drafts to keep milestones.</div>}
            {data.versions.map((v) => (
              <div key={v.ref} className="card row" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <div className="faint" style={{ fontSize: 12 }}>
                    {v.label} · {v.type}
                  </div>
                  <div className="mono" style={{ whiteSpace: 'pre-wrap' }}>{v.text || <em className="faint">(empty)</em>}</div>
                </div>
                <button className="btn small" onClick={() => revert(v)}>
                  <RotateCcw size={12} /> Revert
                </button>
              </div>
            ))}
          </>
        )}
      </div>
    </ModalFrame>
  );
}
