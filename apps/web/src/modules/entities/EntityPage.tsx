import { useProjectGraph } from '../../core/graph/service.js';
import { useMemo } from 'react';
import { Database, FileText, Waypoints } from 'lucide-react';
import type { GraphNode } from '@inkwell/shared/extensions';
import { entityFor, graphKinds } from '../../core/graph/registry.js';
import { openEntity, openGraphNode } from '../../core/graph/navigation.js';
import { useModules } from '../../core/modules/context.js';
import { ActionHost, EntityBodyHost } from '../../core/modules/hosts.js';
import { useStore, allLeaves } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { usePaneLabel } from '../../lib/pane.js';

function nodeColor(node: GraphNode, kinds: ReturnType<typeof graphKinds>) {
  const kind = kinds.node(node.kind);
  return kind?.linkColor?.(node) || kind?.color || '#a3a3ad';
}

/** Everything linked to a node, grouped by what it is. This is the backlinks list. */
export function LinkList({ nodeId, compact = false }: { nodeId: string; compact?: boolean }) {
  const label = usePaneLabel();
  const registries = useModules();
  const kinds = useMemo(() => graphKinds(registries), [registries]);
  const { neighbors, byId } = useProjectGraph();
  const groups = useMemo(() => {
    const out = new Map<string, GraphNode[]>();
    const linked = [...(neighbors.get(nodeId) || [])].flatMap((id) => byId.get(id) || []).sort((a, b) => a.order - b.order);
    for (const n of linked) {
      // scenes are listed under their script
      const key = n.kind === 'scene' ? `scene\u0000${n.sourceName || ''}` : n.kind;
      out.set(key, [...(out.get(key) || []), n]);
    }
    return [...out.entries()].sort((a, b) => (kinds.node(a[0].split('\u0000')[0])?.linkOrder ?? 0) - (kinds.node(b[0].split('\u0000')[0])?.linkOrder ?? 0));
  }, [neighbors, byId, nodeId, kinds]);
  if (!groups.length) return <div className="faint link-empty">Nothing links here yet.</div>;
  return (
    <div className={`link-list ${compact ? 'compact' : ''}`}>
      {groups.map(([key, nodes]) => {
        const [kind, source] = key.split('\u0000');
        return (
          <section key={key} aria-label={label(kind === 'scene' ? `Scenes in ${source}` : kinds.node(kind)?.label || kind) + (compact ? ', Links panel' : '')}>
            {/* group headings sit one level under the panel's own heading (h2), so h3 */}
            <h3 className="link-group-title">
              {kind === 'scene' ? `Scenes${source ? ` in ${source}` : ''}` : kinds.node(kind)?.label || kind} <span className="faint">{nodes.length}</span>
            </h3>
            {nodes.map((n) => (
              <button key={n.id} className="link-row" onClick={() => openGraphNode(registries, n, 'links')} disabled={!n.exists}>
                <span className="dot" style={{ background: nodeColor(n, kinds) }} />
                <span className="grow">{n.label}</span>
                {n.category && kinds.node(n.kind)?.categoryLabel && <span className="faint">{kinds.node(n.kind)?.categoryLabel?.(n.category)}</span>}
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function EntityPage({ nodeId }: { nodeId: string }) {
  const registries = useModules();
  const kinds = useMemo(() => graphKinds(registries), [registries]);
  const { byId, ready, error } = useProjectGraph();
  const node = byId.get(nodeId);
  if (error) return <div className="empty" role="alert">The project graph could not load.</div>;
  if (!node) return <div className="empty">{ready ? 'This is no longer in the project. It may have been renamed or removed.' : 'Loading…'}</div>;
  const spec = entityFor(registries, node.kind);
  const links = <>
    <h2 className="entity-links-title">{node.kind === 'scene' ? 'Linked in this scene' : 'Linked mentions'}</h2>
    <LinkList nodeId={nodeId} />
  </>;
  const showGraph = <button className="btn small" onClick={() => {
    useStore.setState({ graphFocus: nodeId });
    useStore.getState().openTab({ kind: 'graph' });
  }}><Waypoints size={12} /> Show in graph</button>;
  if (spec?.load) return <EntityBodyHost key={spec.id} spec={spec} node={node} links={links} showGraph={showGraph} />;
  const named = node.kind === 'character' || node.kind === 'location';
  return (
    <div className="panel entity-page">
      <div className="view-body">
        <div className="entity-inner">
          <header>
            <span className="dot big" style={{ background: nodeColor(node, kinds) }} />
            <div className="grow">
              <h1>{node.label}</h1>
              <div className="faint">
                {kinds.node(node.kind)?.singular}
                {node.sourceName && node.kind === 'scene' ? ` · ${node.sourceName}` : ''}
                {node.actor ? ` · played by ${node.actor}` : ''}
              </div>
            </div>
            {node.kind === 'scene' && <button className="btn small" onClick={() => openGraphNode(registries, node, 'links')}><FileText size={12} /> Go to scene</button>}
            {named && <button className="btn small" onClick={() => openGraphNode(registries, node, 'graph')}><Database size={12} /> Open record</button>}
            {showGraph}
          </header>
          {node.description && node.kind !== 'scene' && <p className="muted">{node.description}</p>}
          <ActionHost slot={'entity.' + node.kind + '.actions'} docId={node.recordId ?? node.id} context={node} />
          {links}
        </div>
      </div>
    </div>
  );
}

/** Right sidebar: the links of the scene under the caret, or of the open entity. */
export function LinksPanel() {
  const registries = useModules();
  const kinds = useMemo(() => graphKinds(registries), [registries]);
  const cursor = useStore((s) => s.cursor);
  const active = useStore((s) => {
    const leaf = allLeaves(s.layout).find((l) => l.id === s.activeLeaf);
    return leaf?.tabs.find((t) => t.id === leaf.active) || null;
  });
  const docId = active?.kind === 'entity' ? null : active?.docId || null;
  const conn = useModel(useDoc(docId && active?.kind !== 'notes' && active?.kind !== 'mindmap' ? `doc:${docId}` : null));
  const { byId, lines } = useProjectGraph();
  let nodeId: string | null = null;
  if (active?.kind === 'entity') nodeId = active.ref || null;
  else if (active?.kind === 'notes' && docId) nodeId = `note:${docId}`;
  else if (conn && docId && cursor?.docId === docId) {
    let scene: string | null = null;
    outer: for (const b of conn.script.blocks) {
      const lines = b.kind === 'line' ? [b] : b.columns.flat();
      if (b.kind === 'line' && b.type === 'scene') scene = b.id;
      for (const l of lines) if (l.id === cursor.lineId) break outer;
    }
    nodeId = scene ? `scene:${docId}:${scene}` : `document:${docId}`;
  } else if (docId) nodeId = `document:${docId}`;
  const node = nodeId ? byId.get(nodeId) : null;
  const exact = docId && cursor?.docId === docId ? lines.get(docId)?.get(cursor.lineId) : undefined;
  if (!node) return <div className="empty">Put the caret in a scene, or open a note or an element, to see what it links to.</div>;
  return (
    <div className="links-panel">
      <h2 className="sr-only">Links and backlinks of {node.label}</h2>
      <button className="links-head" onClick={() => openEntity(node.id)} data-tooltip="Open its page">
        <span className="dot" style={{ background: nodeColor(node, kinds) }} />
        <span className="grow">{node.label}</span>
      </button>
      {exact && exact.size > 0 && <section aria-label="Links on this line">
        <h3 className="link-group-title">On this line</h3>
        {[...exact].flatMap(id => {
          const target = byId.get(id);
          return target ? [<button key={id} className="link-row" onClick={() => openGraphNode(registries, target, 'links')}>{target.label}</button>] : [];
        })}
      </section>}
      <LinkList nodeId={node.id} compact />
    </div>
  );
}
