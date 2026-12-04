import { restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useNamedRecords } from '../../kernel/document/namedRecords.js';
import { useElementRecords } from './data.js';
import { ExternalLink, Tags, X } from 'lucide-react';
import type { EditorView } from 'prosemirror-view';
import { BREAKDOWN_CATEGORIES, MAX_ELEMENT_NAME, categoryLabel, categoryOf, elementName } from '@inkwell/shared/modules/breakdown';
import { useStore } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import type { DocConnection } from '../../kernel/sync/connections.js';
import { hasPendingTagBubble, watchTagBubbleRequest } from './tagBubbleRequest.js';
import { suggestName, tagTarget, tagsAt } from './tagging.js';
import { applyBreakdownTag, breakdownTagsAt, LAST_CATEGORY, resolveBreakdownTags } from './tagActions.js';

/**
 * The breakdown tagger: with breakdown mode on, selecting words in the script
 * opens this bubble next to them. One click on a category tags the words as an
 * element of that category; a caret inside tagged words shows what they are.
 */
export function TagBubble({ view, conn, version }: { view: EditorView; conn: DocConnection; version: number }) {
  const projectId = useStore((s) => s.projectId);
  const pconn = useDoc(projectId ? `project:${projectId}` : null);
  const records = useElementRecords(pconn?.ydoc);
  const characters = useNamedRecords<{ id: string; name: string }>(pconn?.ydoc, 'characters');
  const locations = useNamedRecords<{ id: string; name: string }>(pconn?.ydoc, 'locations');
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement>(view.dom);
  const focusRequested = useRef(hasPendingTagBubble(view));
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [typed, setTyped] = useState<string | null>(null);
  const [category, setCategory] = useState(() => categoryOf(localStorage.getItem(LAST_CATEGORY) || 'props'));
  const [dismissed, setDismissed] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const target = tagTarget(view);
  // each tag shows its element's current name, and opens that element (by identity, not by name)
  const resolved = useMemo(() => resolveBreakdownTags(conn, pconn), [conn, version, pconn, records]); // eslint-disable-line react-hooks/exhaustive-deps
  const { tags } = resolved;
  const existing = breakdownTagsAt(view, tagsAt(view), resolved);
  const selKey = target ? `${target.from}:${target.to}:${target.text}` : existing.map((e) => `${e.id}:${e.from}`).join(',');
  const focusInside = !!box.current && box.current.contains(document.activeElement);
  const show = (!!target || existing.length > 0) && selKey !== dismissed && (view.hasFocus() || focusInside || focusRequested.current || hasPendingTagBubble(view));

  // the name follows the selection until the user types their own
  useEffect(() => setTyped(null), [target?.text]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const on = () => bump();
    // while focus moves (Tab from the name to a category), nothing has focus for a moment:
    // decide once the move is done, or the tagger would close under the keyboard
    const out = (e: FocusEvent) => {
      if (box.current && e.relatedTarget instanceof Node && box.current.contains(e.relatedTarget)) return;
      clearTimeout(timer);
      timer = setTimeout(bump, 0);
    };
    document.addEventListener('focusin', on);
    document.addEventListener('focusout', out);
    window.addEventListener('resize', on);
    document.addEventListener('scroll', on, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('focusin', on);
      document.removeEventListener('focusout', out);
      window.removeEventListener('resize', on);
      document.removeEventListener('scroll', on, true);
    };
  }, []);
  useEffect(() => watchTagBubbleRequest(view, (element) => {
    opener.current = element;
    focusRequested.current = true;
    // the right-click menu may have tagged with another category since
    setCategory(categoryOf(localStorage.getItem(LAST_CATEGORY) || 'props'));
    setDismissed('');
    bump();
  }), [view]);

  useLayoutEffect(() => {
    if (!show) return setPos(null);
    let c: { left: number; right: number; top: number; bottom: number };
    try {
      c = view.coordsAtPos(target ? target.to : view.state.selection.from);
    } catch {
      return setPos(null);
    }
    const w = box.current?.offsetWidth || 340;
    const h = box.current?.offsetHeight || 160;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, c.left - w / 2));
    const below = c.bottom + 8;
    const top = below + h > window.innerHeight - 30 ? Math.max(8, c.top - h - 8) : below;
    setPos((p) => (p && Math.abs(p.left - left) < 1 && Math.abs(p.top - top) < 1 ? p : { left, top }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });

  useLayoutEffect(() => {
    const el = input.current;
    if (!focusRequested.current || !show || !pos || !el) return;
    el.focus();
    if (document.activeElement !== el) return;
    el.select();
    focusRequested.current = false;
  });

  if (!show) return <div ref={box} hidden />;
  const nameFor = (cat: string) => (typed != null ? typed : suggestName(cat, target?.text || ''));
  const apply = (cat: string) => {
    if (applyBreakdownTag(view, conn, pconn, cat, nameFor(cat))) setCategory(cat);
  };
  // names already known in the chosen category, to link the words to an existing element
  const known = [
    ...new Set(
      category === 'cast'
        ? Object.values(characters).map((c) => c.name)
        : category === 'locations'
          ? Object.values(locations).map((l) => l.name)
          : [...Object.values(records).filter((r) => r?.category === category).map((r) => r.name), ...tags.filter((t) => categoryOf(t.category) === category).map((t) => elementName(category, t.name))],
    ),
  ].sort((a, b) => a.localeCompare(b));
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div
      ref={box}
      className="tag-bubble"
      role="dialog"
      aria-label="Breakdown tagger"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setDismissed(selKey);
          restoreFocus(opener.current);
        }
      }}
    >
      {existing.map((t) => (
        <div key={`${t.id}:${t.from}`} className="tag-bubble-row">
          <span className="dot" style={{ background: t.def.color }} />
          <span className="grow">
            <strong>{t.element.name}</strong> <span className="faint">· {categoryLabel(t.element.category)}</span>
          </span>
          <button className="icon-btn" aria-label={`Open ${t.element.name}`} data-tooltip="Open element" onMouseDown={keep} onClick={t.open}>
            <ExternalLink size={13} />
          </button>
          <button className="icon-btn" aria-label={`Remove tag ${t.element.name}`} data-tooltip="Remove tag" onMouseDown={keep} onClick={t.remove}>
            <X size={13} />
          </button>
        </div>
      ))}
      {target && (
        <>
          <div className="tag-bubble-row">
            <Tags size={13} />
            <input
              ref={input}
              className="grow"
              aria-label="Element name"
              list="tag-bubble-known"
              maxLength={MAX_ELEMENT_NAME}
              value={nameFor(category)}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  apply(category);
                }
              }}
            />
            <datalist id="tag-bubble-known">
              {known.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <div className="tag-bubble-cats" role="group" aria-label="Tag as">
            {BREAKDOWN_CATEGORIES.map((c) => (
              <button
                key={c.id}
                className={`tag-cat ${c.id === category ? 'on' : ''}`}
                style={{ '--c': c.color } as React.CSSProperties}
                onMouseDown={keep}
                onMouseEnter={() => setCategory(c.id)}
                onFocus={() => setCategory(c.id)}
                onClick={() => apply(c.id)}
                aria-label={`Tag as ${c.label}`}
              >
                <span className="dot" style={{ background: c.color }} />
                {c.label}
              </button>
            ))}
          </div>
          <div className="faint tag-bubble-hint">Click a category to tag the selected words. Edit the name to link them to an existing element.</div>
        </>
      )}
    </div>
  );
}
