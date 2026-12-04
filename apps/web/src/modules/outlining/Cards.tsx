import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { layoutFor } from '#modules/pagination';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Plus, Trash2, Palette as PaletteIcon, LayoutGrid, Presentation, StickyNote, ZoomIn, ZoomOut, Maximize, Undo2, Redo2 } from 'lucide-react';
import { lineText, parseHeading, newId, readMeta } from '@inkwell/shared/kernel';
import { eighthsLabel, sceneList, type SceneInfo } from '@inkwell/shared/modules/pagination';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useYJson } from '../../lib/hooks.js';
import { useStore } from '../../lib/store.js';
import { sceneMutations } from '../../kernel/document/mutations.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { scriptHistory } from '../../kernel/editor/undo.js';

export const CARD_COLORS = ['', '#e5534b', '#f0883e', '#d29922', '#3fb950', '#39c5cf', '#58a6ff', '#a371f7', '#db61a2'];

interface Row {
  kind: 'section' | 'scene';
  id: string;
  level?: number;
  label?: string;
  scene?: SceneInfo;
}

interface CardGroup {
  section: Row | null;
  scenes: SceneInfo[];
  nextSection: Row | null;
}

type DropTarget =
  | { kind: 'scene'; id: string }
  | { kind: 'section'; id: string }
  | { kind: 'before-section'; id: string }
  | { kind: 'end' };

function groupRows(rows: Row[]): CardGroup[] {
  const groups: CardGroup[] = [];
  let current: CardGroup | null = null;
  for (const r of rows) {
    if (r.kind === 'section') {
      if (current) current.nextSection = r;
      current = { section: r, scenes: [], nextSection: null };
      groups.push(current);
    } else if (r.scene) {
      if (!current) {
        current = { section: null, scenes: [], nextSection: null };
        groups.push(current);
      }
      current.scenes.push(r.scene);
    }
  }
  return groups;
}

function shortSceneLabel(s: SceneInfo) {
  const h = parseHeading(s.heading);
  const name = s.omitted ? 'OMITTED' : h.intExt ? `${h.intExt}. ${h.location}` : s.heading || 'Untitled scene';
  return `${s.number}: ${name}`;
}

function CardMoveSelect({
  scene,
  groups,
  ydoc,
  onMoved,
}: {
  scene: SceneInfo;
  groups: CardGroup[];
  ydoc: import('yjs').Doc;
  onMoved: () => void;
}) {
  const hasSections = groups.some((g) => g.section !== null);
  const onChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (!val) return;
    const ops = sceneMutations();
    if (!ops.unlocked(ydoc, scene.id)) return;
    if (val === 'end') ops.moveScene(ydoc, scene.id, null);
    else if (val.startsWith('before:')) ops.moveScene(ydoc, scene.id, val.slice(7));
    else if (val.startsWith('section:')) ops.moveSceneToSection(ydoc, scene.id, val.slice(8));
    else if (val.startsWith('before-section:')) ops.moveSceneBeforeSection(ydoc, scene.id, val.slice(15));
    onMoved();
  };
  return (
    <select
      className="card-move"
      aria-label={`Move scene ${scene.number} to\u2026`}
      value=""
      onChange={onChange}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDragStart={(e) => e.stopPropagation()}
    >
      <option value="" disabled>
        Move to&#x2026;
      </option>
      {hasSections ? (
        groups.map((g, gi) => {
          const sec = g.section;
          const prefix = sec && (sec.level || 1) > 1 ? '\u2014 '.repeat((sec.level || 1) - 1) : '';
          const groupLabel = sec ? `${prefix}${sec.label || 'Untitled section'}` : 'Before first section';
          const others = g.scenes.filter((other) => other.id !== scene.id);
          const endVal = g.nextSection ? `before-section:${g.nextSection.id}` : 'end';
          const endLabel = sec ? `End of ${sec.label || 'section'}` : `Before ${g.nextSection?.label || 'first section'}`;
          return (
            <optgroup key={sec ? sec.id : `pre-${gi}`} label={groupLabel}>
              {sec && (
                <option value={`section:${sec.id}`}>
                  {g.scenes.length === 0 ? `Into ${sec.label || 'section'}` : `Start of ${sec.label || 'section'}`}
                </option>
              )}
              {others.map((other) => (
                <option key={other.id} value={`before:${other.id}`}>
                  Before {shortSceneLabel(other)}
                </option>
              ))}
              {(g.scenes.length > 0 || !sec) && <option value={endVal}>{endLabel}</option>}
            </optgroup>
          );
        })
      ) : (
        <>
          {groups[0]?.scenes
            .filter((other) => other.id !== scene.id)
            .map((other) => (
              <option key={other.id} value={`before:${other.id}`}>
                Before {shortSceneLabel(other)}
              </option>
            ))}
          <option value="end">End of script</option>
        </>
      )}
    </select>
  );
}

function useScenes(docId: string) {
  const conn = useModel(useDoc(`doc:${docId}`));
  const rows = useMemo(() => {
    if (!conn) return [] as Row[];
    const scenes = sceneList(conn.script, layoutFor(conn.script));
    const byId = new Map(scenes.map((s) => [s.id, s]));
    const out: Row[] = [];
    for (const b of conn.script.blocks) {
      if (b.kind !== 'line') continue;
      if (b.type === 'section') out.push({ kind: 'section', id: b.id, level: b.level || 1, label: lineText(b) });
      else if (b.type === 'scene' && byId.has(b.id)) out.push({ kind: 'scene', id: b.id, scene: byId.get(b.id) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, conn?.script]);
  return { conn, rows };
}

function ColorMenu({ value, onPick, opener, onClose }: {
  value: string; onPick: (c: string) => void; opener: HTMLButtonElement; onClose: () => void;
}) {
  const menuFocus = useMenuFocus(opener, onClose);
  return (
    <div ref={menuFocus.ref} onKeyDown={menuFocus.onKeyDown} className="context-menu" style={{ position: 'absolute', top: 26, right: 4, display: 'flex', gap: 4, padding: 6, minWidth: 0 }} onMouseLeave={menuFocus.dismiss} role="menu">
      {CARD_COLORS.map((c) => (
        <button key={c || 'none'} aria-label={c ? `Color ${c}` : 'No color'} onClick={() => { onPick(c); menuFocus.dismiss(); }} style={{ width: 18, height: 18, borderRadius: '50%', background: c || 'transparent', border: value === c ? '2px solid var(--text)' : '1px solid var(--border-strong)', cursor: 'pointer' }} />
      ))}
    </div>
  );
}

function SceneCard({ s, docId, ydoc, canEdit, style, dragHandlers, className = '', moveControl }: { s: SceneInfo; docId: string; ydoc: import('yjs').Doc; canEdit: boolean; style?: React.CSSProperties; dragHandlers?: React.HTMLAttributes<HTMLDivElement>; className?: string; moveControl?: React.ReactNode }) {
  const [colorOpen, setColorOpen] = useState<HTMLButtonElement | null>(null);
  const [editing, setEditing] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (canEdit || !colorOpen) return;
    setColorOpen(null);
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  }, [canEdit, colorOpen]);
  const h = parseHeading(s.heading);
  return (
    <div ref={card} className={`index-card ${className} ${s.cut ? 'cut' : ''}`} style={{ ...style, ['--card-color' as string]: s.color || undefined }} {...dragHandlers} tabIndex={0} aria-label={`Scene ${s.number}: ${s.heading}${s.cut ? ' (cut in this revision)' : ''}`}>
      <div className="card-head">
        <span className="card-num">{s.number}</span>
        {editing && canEdit ? (
          <input autoFocus defaultValue={s.heading} className="grow mono" style={{ fontSize: 12, padding: '1px 4px' }} onBlur={(e) => { if (sceneMutations().unlocked(ydoc, s.id)) sceneMutations().setHeading(ydoc, s.id, e.target.value); setEditing(false); }} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} onMouseDown={(e) => e.stopPropagation()} aria-label="Scene heading" />
        ) : (
          <span className="grow" onDoubleClick={() => setEditing(true)} data-tooltip="Double-click to edit heading" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {s.omitted ? 'OMITTED' : h.intExt ? `${h.intExt}. ${h.location}` : s.heading || 'Untitled scene'}
          </span>
        )}
        {canEdit && (
          <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label="Card color" aria-haspopup="menu" aria-expanded={!!colorOpen} onClick={(e) => { e.stopPropagation(); setColorOpen(colorOpen ? null : e.currentTarget); }}>
            <PaletteIcon size={12} />
          </button>
        )}
      </div>
      {canEdit && colorOpen && <ColorMenu opener={colorOpen} value={s.color} onPick={(c) => sceneMutations().setLineAttr(ydoc, s.id, 'color', c || null)} onClose={() => setColorOpen(null)} />}
      <div
        className="card-synopsis"
        contentEditable={canEdit}
        suppressContentEditableWarning
        data-placeholder={canEdit ? 'Click to write a synopsis\u2026' : 'No synopsis'}
        onBlur={(e) => {
          const t = e.currentTarget.innerText.trim();
          if (t !== s.synopsis && sceneMutations().unlocked(ydoc, s.id)) sceneMutations().setSynopsis(ydoc, s.id, t);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.target as HTMLElement).blur();
        }}
        aria-label="Synopsis"
        role="textbox"
      >
        {s.synopsis}
      </div>
      <div className="card-foot">
        {h.time && <span className="pill">{h.time}</span>}
        <span>{eighthsLabel(s.eighths)} pg</span>
        <span>p.{s.page}</span>
        <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-tooltip={s.characters.join(', ')}>{s.characters.slice(0, 4).join(', ')}</span>
        {moveControl}
        <button className="link" style={{ fontSize: 11 }} onClick={() => focusLine(docId, s.id) || useStore.getState().openTab({ kind: 'script', docId })}>Go</button>
        {canEdit && (
          <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label="Delete scene" onClick={() => sceneMutations().unlocked(ydoc, s.id) && useStore.setState({ modal: { kind: 'confirm', title: 'Delete scene?', body: readMeta(ydoc).revisions?.current ? `“${s.heading}” and its content are struck through in the current revision. Rejecting the revision brings them back.` : `“${s.heading}” and all of its content will be removed.`, danger: true, okLabel: 'Delete', onOk: () => sceneMutations().deleteScene(ydoc, s.id) } })}>
            <Trash2 size={11} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Stack availability changes immediately, before the debounced screenplay model updates. */
function useCardHistory(doc: import('yjs').Doc | undefined) {
  const history = doc ? scriptHistory(doc) : null;
  const state = useSyncExternalStore(onChange => {
    if (!history) return () => {};
    history.on('stack-item-added', onChange); history.on('stack-item-popped', onChange);
    history.on('stack-item-updated', onChange); history.on('stack-cleared', onChange);
    return () => { history.off('stack-item-added', onChange); history.off('stack-item-popped', onChange); history.off('stack-item-updated', onChange); history.off('stack-cleared', onChange); };
  }, () => history ? Number(history.canUndo()) | (Number(history.canRedo()) << 1) : 0);
  return { history, canUndo: !!(state & 1), canRedo: !!(state & 2) };
}

export function CardsView({ docId }: { docId: string }) {
  const { conn, rows } = useScenes(docId);
  const { history, canUndo, canRedo } = useCardHistory(conn?.ydoc);
  const panel = useRef<HTMLDivElement>(null);
  const focusCards = () => panel.current?.focus({ preventScroll: true });
  const dragRef = useRef<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<DropTarget | null>(null);
  const groups = useMemo(() => groupRows(rows), [rows]);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  if (!conn) return <div className="empty">Loading&#x2026;</div>;
  const showMoveControl = canEdit && (groups.some((g) => g.section !== null) || (groups[0]?.scenes.length ?? 0) > 1);
  const clearDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setOver(null);
  };
  const dragIdFrom = (e: React.DragEvent) => dragRef.current || e.dataTransfer.getData('text/plain') || '';
  const isOver = (kind: DropTarget['kind'], id?: string) =>
    over?.kind === kind && (kind === 'end' || ('id' in over && over.id === id));
  const leaveIfMatches = (kind: DropTarget['kind'], id?: string) => (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null) && isOver(kind, id)) setOver(null);
  };
  const add = () => {
    const id = sceneMutations().insertScene(conn.ydoc, 'INT. NEW SCENE - DAY', null);
    setTimeout(() => document.querySelector<HTMLElement>(`[aria-label^="Scene"][aria-label*="NEW SCENE"] .card-synopsis`)?.focus(), 300);
    void id;
  };
  return (
    <div className="panel" ref={panel} tabIndex={-1} data-card-document={docId}>
      <div className="view-header">
        <span className="title"><LayoutGrid size={14} /> Index cards</span>
        {canEdit && <><button className="icon-btn" aria-label="Undo card change" data-tooltip="Undo (Ctrl/Cmd+Z)" disabled={!canUndo} onClick={() => { history?.undo(); focusCards(); }}><Undo2 size={15} /></button><button className="icon-btn" aria-label="Redo card change" data-tooltip="Redo (Ctrl/Cmd+Shift+Z)" disabled={!canRedo} onClick={() => { history?.redo(); focusCards(); }}><Redo2 size={15} /></button></>}
        <span className="muted" style={{ fontSize: 12 }}>Drag cards to reorder the script. Double-click a heading to rename; click the synopsis to edit.</span>
        <span className="grow" />
        <button className="btn small" onClick={() => useStore.getState().openTab({ kind: 'canvas', docId })}><Presentation size={13} /> Canvas</button>
        {canEdit && <button className="btn small primary" onClick={add}><Plus size={13} /> Scene</button>}
      </div>
      <div className="view-body">
        <div className="cards-grid">
          {groups.map((g, gi) => {
            const sec = g.section;
            const isTrulyEmpty =
              sec !== null &&
              g.scenes.length === 0 &&
              (!g.nextSection || (g.nextSection.level || 1) <= (sec.level || 1));
            return (
              <Fragment key={sec ? sec.id : `pre-${gi}`}>
                {sec && (
                  <div
                    className={`act-row level-${sec.level}${isOver('section', sec.id) ? ' drop-into' : ''}`}
                    role="heading"
                    aria-level={Math.min(6, (sec.level || 1) + 1)}
                    data-section-id={sec.id}
                    onDragOver={(e) => {
                      if (!canEdit || !dragRef.current) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (!isOver('section', sec.id)) setOver({ kind: 'section', id: sec.id });
                    }}
                    onDragLeave={leaveIfMatches('section', sec.id)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = dragIdFrom(e);
                      if (canEdit && id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveSceneToSection(conn.ydoc, id, sec.id);
                      clearDrag();
                      focusCards();
                    }}
                  >
                    {sec.label}
                  </div>
                )}
                {g.scenes.map((s) => (
                  <div key={s.id} style={{ display: 'contents' }}>
                    <SceneCard
                      s={s}
                      docId={docId}
                      ydoc={conn.ydoc}
                      canEdit={canEdit}
                      moveControl={
                        showMoveControl ? (
                          <CardMoveSelect scene={s} groups={groups} ydoc={conn.ydoc} onMoved={focusCards} />
                        ) : undefined
                      }
                      className={`${drag === s.id ? 'dragging' : ''} ${isOver('scene', s.id) && drag !== s.id ? 'drop-before' : ''}`}
                      dragHandlers={{
                        draggable: canEdit,
                        onDragStart: (e) => {
                          e.currentTarget.focus();
                          dragRef.current = s.id;
                          setDrag(s.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', s.id);
                        },
                        onDragEnd: () => {
                          clearDrag();
                          focusCards();
                        },
                        onDragOver: (e) => {
                          if (!dragRef.current) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (!isOver('scene', s.id)) setOver({ kind: 'scene', id: s.id });
                        },
                        onDragLeave: leaveIfMatches('scene', s.id),
                        onDrop: (e) => {
                          e.preventDefault();
                          const id = dragIdFrom(e);
                          if (id && id !== s.id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveScene(conn.ydoc, id, s.id);
                          clearDrag();
                          focusCards();
                        },
                      }}
                    />
                  </div>
                ))}
                {canEdit && isTrulyEmpty && sec && (
                  <div
                    className={`act-drop-zone empty-act${drag ? ' active' : ''}${isOver('section', sec.id) ? ' drop-into' : ''}`}
                    aria-label={`Drop here to move into ${sec.label || 'section'}`}
                    onDragOver={(e) => {
                      if (!dragRef.current) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (!isOver('section', sec.id)) setOver({ kind: 'section', id: sec.id });
                    }}
                    onDragLeave={leaveIfMatches('section', sec.id)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = dragIdFrom(e);
                      if (id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveSceneToSection(conn.ydoc, id, sec.id);
                      clearDrag();
                      focusCards();
                    }}
                  >
                    Drop a scene here
                  </div>
                )}
                {canEdit && g.scenes.length > 0 && g.nextSection && (
                  <div
                    className={`act-drop-zone${drag ? ' active' : ''}${isOver('before-section', g.nextSection.id) ? ' drop-into' : ''}`}
                    aria-label={
                      sec
                        ? `Drop here to move to end of ${sec.label || 'section'}`
                        : `Drop here to move before ${g.nextSection.label || 'section'}`
                    }
                    onDragOver={(e) => {
                      if (!dragRef.current) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (!isOver('before-section', g.nextSection!.id))
                        setOver({ kind: 'before-section', id: g.nextSection!.id });
                    }}
                    onDragLeave={leaveIfMatches('before-section', g.nextSection.id)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = dragIdFrom(e);
                      if (id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveSceneBeforeSection(conn.ydoc, id, g.nextSection!.id);
                      clearDrag();
                      focusCards();
                    }}
                  >
                    {sec ? `End of ${sec.label || 'section'}` : `Before ${g.nextSection.label || 'section'}`}
                  </div>
                )}
              </Fragment>
            );
          })}
          {canEdit && (
            <div
              className={`index-card${isOver('end') ? ' drop-into' : ''}`}
              style={{ borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--text-muted)' }}
              onClick={add}
              onDragOver={(e) => {
                if (!dragRef.current) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (!isOver('end')) setOver({ kind: 'end' });
              }}
              onDragLeave={leaveIfMatches('end')}
              onDrop={(e) => {
                e.preventDefault();
                const id = dragIdFrom(e);
                if (id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveScene(conn.ydoc, id, null);
                clearDrag();
                focusCards();
              }}
              role="button"
              tabIndex={0}
              aria-label="Add scene (drop here to move to the end)"
            >
              <Plus size={20} /> Add scene
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface Geo {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Sticky extends Geo {
  id: string;
  text: string;
  color: string;
}

export function CanvasView({ docId }: { docId: string }) {
  const { conn, rows } = useScenes(docId);
  const geoMap = conn?.ydoc.getMap<Geo>('cards');
  const stickyMap = conn?.ydoc.getMap<Sticky>('canvasNotes');
  const geos = useYJson<Record<string, Geo>>(geoMap, {});
  const stickies = useYJson<Record<string, Sticky>>(stickyMap, {});
  const [view, setView] = useState({ x: 40, y: 40, z: 1 });
  const [panning, setPanning] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  const scenes = rows.filter((r) => r.kind === 'scene').map((r) => r.scene!);
  const geoOf = (id: string, i: number): Geo => geos[id] || { x: (i % 5) * 260, y: Math.floor(i / 5) * 200, w: 240, h: 170 };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        setView((v) => {
          const z = Math.max(0.25, Math.min(2.5, v.z * (e.deltaY < 0 ? 1.1 : 0.9)));
          return { z, x: mx - ((mx - v.x) * z) / v.z, y: my - ((my - v.y) * z) / v.z };
        });
      } else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  if (!conn) return <div className="empty">Loading&#x2026;</div>;
  const startPan = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.index-card')) return;
    setPanning(true);
    const sx = e.clientX;
    const sy = e.clientY;
    const v0 = view;
    const move = (ev: PointerEvent) => setView({ ...v0, x: v0.x + ev.clientX - sx, y: v0.y + ev.clientY - sy });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => { window.removeEventListener('pointermove', move); setPanning(false); }, { once: true });
  };
  const startDrag = (id: string, g: Geo, mode: 'move' | 'resize', map: 'scene' | 'sticky') => (e: React.PointerEvent) => {
    if (!canEdit) return;
    if ((e.target as HTMLElement).closest('[contenteditable="true"], input, button') && mode === 'move') return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / view.z;
      const dy = (ev.clientY - sy) / view.z;
      const ng = mode === 'move' ? { ...g, x: Math.round(g.x + dx), y: Math.round(g.y + dy) } : { ...g, w: Math.max(140, Math.round(g.w + dx)), h: Math.max(90, Math.round(g.h + dy)) };
      if (map === 'scene') geoMap!.set(id, ng);
      else stickyMap!.set(id, { ...(stickyMap!.get(id) as Sticky), ...ng });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  };
  const addSticky = () => {
    const id = newId('n');
    stickyMap!.set(id, { id, text: '', color: '#d29922', x: (-view.x + 100) / view.z, y: (-view.y + 100) / view.z, w: 200, h: 130 });
  };
  return (
    <div className="panel">
      <div className="view-header">
        <span className="title"><Presentation size={14} /> Card canvas</span>
        <span className="muted" style={{ fontSize: 12 }}>Place and size cards anywhere. Drag empty space to pan; Ctrl/&#x2318; + wheel to zoom.</span>
        <span className="grow" />
        <button className="icon-btn" aria-label="Zoom out" onClick={() => setView((v) => ({ ...v, z: Math.max(0.25, v.z * 0.8) }))}><ZoomOut size={15} /></button>
        <span style={{ fontSize: 12, minWidth: 36, textAlign: 'center' }}>{Math.round(view.z * 100)}%</span>
        <button className="icon-btn" aria-label="Zoom in" onClick={() => setView((v) => ({ ...v, z: Math.min(2.5, v.z * 1.25) }))}><ZoomIn size={15} /></button>
        <button className="icon-btn" aria-label="Reset view" onClick={() => setView({ x: 40, y: 40, z: 1 })}><Maximize size={15} /></button>
        {canEdit && <button className="btn small" onClick={addSticky}><StickyNote size={13} /> Note card</button>}
        {canEdit && <button className="btn small" onClick={() => { for (const k of [...geoMap!.keys()]) geoMap!.delete(k); }}>Re-tidy</button>}
        <button className="btn small" onClick={() => useStore.getState().openTab({ kind: 'cards', docId })}><LayoutGrid size={13} /> Grid</button>
      </div>
      <div className={`canvas ${panning ? 'panning' : ''}`} ref={ref} onPointerDown={startPan}>
        <div className="canvas-inner" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          {scenes.map((s, i) => {
            const g = geoOf(s.id, i);
            return (
              <div key={s.id} onPointerDown={startDrag(s.id, g, 'move', 'scene')} style={{ position: 'absolute', left: g.x, top: g.y, width: g.w, height: g.h }}>
                <SceneCard s={s} docId={docId} ydoc={conn.ydoc} canEdit={canEdit} style={{ position: 'absolute', inset: 0 }} />
                {canEdit && <div className="resize-handle" onPointerDown={startDrag(s.id, g, 'resize', 'scene')} aria-hidden />}
              </div>
            );
          })}
          {Object.values(stickies).map((n) => (
            <div key={n.id} className="index-card" style={{ left: n.x, top: n.y, width: n.w, height: n.h, background: `color-mix(in srgb, ${n.color} 22%, var(--bg-alt))`, ['--card-color' as string]: n.color }} onPointerDown={startDrag(n.id, n, 'move', 'sticky')}>
              <div className="row">
                <span className="grow faint" style={{ fontSize: 11 }}>Note</span>
                {canEdit && <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label="Delete note card" onClick={() => stickyMap!.delete(n.id)}><Trash2 size={11} /></button>}
              </div>
              <div className="card-synopsis" contentEditable={canEdit} suppressContentEditableWarning data-placeholder="Write anything&#x2026;" onBlur={(e) => stickyMap!.set(n.id, { ...n, text: e.currentTarget.innerText })} role="textbox" aria-label="Note card text">
                {n.text}
              </div>
              {canEdit && <div className="resize-handle" onPointerDown={startDrag(n.id, n, 'resize', 'sticky')} aria-hidden />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
