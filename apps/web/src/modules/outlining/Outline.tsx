import { layoutFor } from '#modules/pagination';
import { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { lineText, parseHeading } from '@inkwell/shared/kernel';
import { eighthsLabel } from '@inkwell/shared/modules/pagination';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { plural, screenTime } from '../../lib/format.js';
import { sceneMutations } from '../../kernel/document/mutations.js';

const SCENE_MIME = 'application/x-inkwell-scene';

type DropTarget =
  | { kind: 'before' | 'after'; id: string }
  | { kind: 'section' | 'section-zone'; id: string }
  | { kind: 'end' };

interface OutlineNode {
  id: string;
  kind: 'section' | 'scene';
  level: number;
  label: string;
  number?: string;
  eighths?: number;
  synopsis?: string;
  color?: string;
  children: OutlineNode[];
}

/** Acts / sequences / scenes as a collapsible tree. */
export function OutlinePanel({ docId }: { docId: string }) {
  const conn = useModel(useDoc(`doc:${docId}`));
  const cursor = useStore((s) => s.cursor);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const dragRef = useRef<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<DropTarget | null>(null);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const kind = project?.documents.find((d) => d.id === docId)?.kind;
  const canEdit = (project?.role === 'owner' || project?.role === 'editor') && !conn?.readOnly;
  const tree = useMemo(() => {
    if (!conn) return [];
    const script = conn.script;
    const layout = layoutFor(conn.script);
    const pos = new Map<string, number>();
    layout.pages.forEach((p, pi) => p.lines.forEach((l) => !pos.has(l.lineId) && pos.set(l.lineId, pi * layout.linesPerPage + l.slot)));
    const roots: OutlineNode[] = [];
    const stack: OutlineNode[] = [];
    const scenes: OutlineNode[] = [];
    let currentSceneNode: OutlineNode | null = null;
    for (const b of script.blocks) {
      if (b.kind !== 'line') continue;
      if (b.type === 'section') {
        currentSceneNode = null;
        const lvl = b.level || 1;
        const n: OutlineNode = { id: b.id, kind: 'section', level: lvl, label: lineText(b) || 'Untitled section', children: [] };
        while (stack.length && stack[stack.length - 1].level >= lvl) stack.pop();
        (stack.length ? stack[stack.length - 1].children : roots).push(n);
        stack.push(n);
      } else if (b.type === 'scene') {
        const n: OutlineNode = {
          id: b.id,
          kind: 'scene',
          level: 9,
          label: b.omitted ? 'OMITTED' : lineText(b) || (b.runs.length && b.runs.every((r) => r.del) ? `${lineText(b, { includeDeleted: true })} (cut)` : '(untitled scene)'),
          number: layout.sceneNumbers.get(b.id),
          children: [],
          color: b.color,
        };
        (stack.length ? stack[stack.length - 1].children : roots).push(n);
        scenes.push(n);
        currentSceneNode = n;
      } else if (b.type === 'synopsis' && currentSceneNode && !currentSceneNode.synopsis) {
        currentSceneNode.synopsis = lineText(b);
      }
    }
    const total = (layout.pages.length - 1) * layout.linesPerPage + layout.pages[layout.pages.length - 1].used;
    scenes.forEach((s, i) => {
      const a = pos.get(s.id) ?? 0;
      const b = i + 1 < scenes.length ? pos.get(scenes[i + 1].id) ?? total : total;
      s.eighths = Math.max(1, Math.round(((b - a) / layout.linesPerPage) * 8));
    });
    return roots;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, conn?.script]);
  if (!conn) return null;
  const clearDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setOver(null);
  };
  const dragIdFrom = (e: React.DragEvent) =>
    dragRef.current || e.dataTransfer.getData(SCENE_MIME) || e.dataTransfer.getData('text/plain') || '';
  const hasSceneDrag = (e: React.DragEvent) =>
    Boolean(dragRef.current) || Array.from(e.dataTransfer.types).includes(SCENE_MIME);
  const isOver = (targetKind: DropTarget['kind'], id?: string) =>
    over?.kind === targetKind && (targetKind === 'end' || ('id' in over && over.id === id));
  const dropEdge = (e: React.DragEvent<HTMLDivElement>): 'before' | 'after' => {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
  };
  const currentScene = cursor?.docId === docId ? cursor.sceneIndex : -1;
  let sceneCounter = 0;
  const render = (nodes: OutlineNode[], depth: number): React.ReactNode =>
    nodes.map((n) => {
      if (n.kind === 'scene') {
        sceneCounter++;
        const idx = sceneCounter;
        const h = parseHeading(n.label);
        const dropClass =
          drag !== n.id && isOver('before', n.id)
            ? ' drop-before'
            : drag !== n.id && isOver('after', n.id)
              ? ' drop-after'
              : '';
        return (
          <div
            key={n.id}
            data-scene-id={n.id}
            className={`outline-item${idx === currentScene ? ' current' : ''}${drag === n.id ? ' dragging' : ''}${dropClass}`}
            style={{ paddingLeft: 6 + depth * 12 }}
            role="treeitem"
            tabIndex={0}
            data-tooltip={n.synopsis || n.label}
            draggable={canEdit}
            onDragStart={(e) => {
              if (!canEdit) return;
              dragRef.current = n.id;
              setDrag(n.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData(SCENE_MIME, n.id);
              e.dataTransfer.setData('text/plain', n.id);
            }}
            onDragEnd={clearDrag}
            onDragOver={(e) => {
              if (!canEdit || !hasSceneDrag(e)) return;
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';
              if (dragRef.current === n.id) {
                if (over) setOver(null);
                return;
              }
              const edge = dropEdge(e);
              if (over?.kind !== edge || !('id' in over) || over.id !== n.id) setOver({ kind: edge, id: n.id });
            }}
            onDragLeave={(e) => {
              if (
                !e.currentTarget.contains(e.relatedTarget as Node | null) &&
                (over?.kind === 'before' || over?.kind === 'after') &&
                over.id === n.id
              ) {
                setOver(null);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const id = dragIdFrom(e);
              const edge =
                e.clientX !== 0 || e.clientY !== 0
                  ? dropEdge(e)
                  : over && (over.kind === 'before' || over.kind === 'after') && over.id === n.id
                    ? over.kind
                    : 'before';
              if (canEdit && id && id !== n.id && sceneMutations().unlocked(conn.ydoc, id)) {
                if (edge === 'after') sceneMutations().moveSceneAfter(conn.ydoc, id, n.id);
                else sceneMutations().moveScene(conn.ydoc, id, n.id);
              }
              clearDrag();
            }}
            onClick={() => focusLine(docId, n.id) || useStore.getState().openTab({ kind: 'script', docId })}
            onKeyDown={(e) => e.key === 'Enter' && focusLine(docId, n.id)}
          >
            <span className="dot" style={{ background: n.color || 'transparent', border: n.color ? 0 : '1px solid var(--border-strong)' }} />
            <span className="num">{n.number}</span>
            <span className="label">{h.intExt ? `${h.location}${h.time ? ' \u2013 ' + h.time : ''}` : n.label}</span>
            <span className="len">{eighthsLabel(n.eighths || 1)}</span>
          </div>
        );
      }
      const isCollapsed = collapsed[n.id];
      return (
        <div key={n.id} role="group">
          <div
            data-section-id={n.id}
            className={`outline-item section${isOver('section', n.id) ? ' drop-into' : ''}`}
            style={{ paddingLeft: 2 + depth * 12 }}
            onDragOver={(e) => {
              if (!canEdit || !hasSceneDrag(e)) return;
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';
              if (!isOver('section', n.id)) setOver({ kind: 'section', id: n.id });
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && isOver('section', n.id)) setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const id = dragIdFrom(e);
              if (canEdit && id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveSceneToSection(conn.ydoc, id, n.id);
              clearDrag();
            }}
          >
            <button className="twisty" aria-label={isCollapsed ? 'Expand' : 'Collapse'} aria-expanded={!isCollapsed} onClick={() => setCollapsed({ ...collapsed, [n.id]: !isCollapsed })}>
              {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
            <span className="label" onClick={() => focusLine(docId, n.id)} role="button" tabIndex={0}>
              {n.label}
            </span>
          </div>
          {!isCollapsed && n.children.length === 0 && canEdit && (
            <div
              data-empty-section-id={n.id}
              className={`outline-drop-zone${drag ? ' active' : ''}${isOver('section-zone', n.id) ? ' drop-into' : ''}`}
              style={{ marginLeft: 18 + depth * 12 }}
              aria-label={`Drop here to move into ${n.label}`}
              onDragOver={(e) => {
                if (!canEdit || !hasSceneDrag(e)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                if (!isOver('section-zone', n.id)) setOver({ kind: 'section-zone', id: n.id });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && isOver('section-zone', n.id)) setOver(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const id = dragIdFrom(e);
                if (canEdit && id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveSceneToSection(conn.ydoc, id, n.id);
                clearDrag();
              }}
            >
              {drag ? 'Drop a scene here' : 'Empty'}
            </div>
          )}
          {!isCollapsed && render(n.children, depth + 1)}
          {isCollapsed && (() => {
            const count = (x: OutlineNode[]): number => x.reduce((a, c) => a + (c.kind === 'scene' ? 1 : count(c.children)), 0);
            sceneCounter += count(n.children);
            return null;
          })()}
        </div>
      );
    });
  return (
    <div className="panel">
      <div className="panel-tools">
        <span className="muted" style={{ fontSize: 12 }} aria-live="polite">
          {plural(layoutFor(conn.script).pages.length, 'page')} · {screenTime(layoutFor(conn.script).minutes)}
        </span>
        <span className="grow" />
        {canEdit && (
          <>
            <button className="btn small" data-tooltip="Add act" onClick={() => sceneMutations().insertSection(conn.ydoc, 'ACT ' + ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'][Math.min(4, tree.filter((t) => t.kind === 'section' && t.level === 1).length)], 1, null)}>
              <Plus size={12} /> Act
            </button>
            <button className="btn small" data-tooltip="Add sequence" onClick={() => sceneMutations().insertSection(conn.ydoc, 'New sequence', 2, null)}>
              <Plus size={12} /> Sequence
            </button>
          </>
        )}
      </div>
      <div className="outline-tree" role={tree.length ? 'tree' : undefined} aria-label="Outline">
        {tree.length ? (
          <>
            {render(tree, 0)}
            {canEdit && (
              <div
                data-outline-end="true"
                className={`outline-end-zone${isOver('end') ? ' drop-end' : ''}`}
                onDragOver={(e) => {
                  if (!canEdit || !hasSceneDrag(e)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (!isOver('end')) setOver({ kind: 'end' });
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null) && isOver('end')) setOver(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = dragIdFrom(e);
                  if (canEdit && id && sceneMutations().unlocked(conn.ydoc, id)) sceneMutations().moveScene(conn.ydoc, id, null);
                  clearDrag();
                }}
              />
            )}
          </>
        ) : (
          <div className="empty">
            {kind === 'mindmap'
              ? 'Mind maps have no scene outline. Add and connect ideas on the canvas.'
              : kind === 'notes'
                ? 'Notes have no scene outline. Write in the document.'
                : 'No scenes yet. Start a line with INT. or EXT. to add one.'}
          </div>
        )}
      </div>
    </div>
  );
}
