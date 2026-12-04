import { restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { forceSimulation, forceLink, forceManyBody, forceX, forceY, forceCollide, type Simulation, type SimulationNodeDatum } from 'd3-force';
import { Settings2, Maximize, Plus, Minus, X, RotateCcw, Play, Pause } from 'lucide-react';
import { graphBacklinks as graphNeighbors, type GraphNode } from '@inkwell/shared/extensions';
import { useStore } from '../../lib/store.js';
import { useModules } from '../../core/modules/context.js';
import { filterProjectGraph, matchesGraphQuery } from './filter.js';
import { graphKindId, graphKinds } from '../../core/graph/registry.js';
import { openGraphNode } from '../../core/graph/navigation.js';
import { useProjectGraph } from '../../core/graph/service.js';

type Positioned = GraphNode & SimulationNodeDatum;
type Group = { query: string; color: string };
const baseDefaults = {
  show: {} as Record<string, boolean>,
  query: '',
  orphans: true,
  existingOnly: false,
  arrows: false,
  nodeSize: 6,
  linkWidth: 1,
  textFade: 0.65,
  center: 0.025,
  repel: 240,
  strength: 0.35,
  distance: 100,
  groups: [] as Group[],
};
type Prefs = typeof baseDefaults;
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
function load(key: string, defaults: Prefs): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      ...defaults,
      ...p,
      show: { ...defaults.show, ...p.show },
      groups: Array.isArray(p.groups) ? p.groups : [],
    };
  } catch {
    return defaults;
  }
}

export function GraphView() {
  const projectId = useStore((s) => s.projectId);
  // Remount the project-specific camera, settings, and layout when switching projects.
  return <ProjectGraphView key={projectId} projectId={projectId} />;
}
function ProjectGraphView({ projectId }: { projectId: string | null }) {
  const registry = useModules();
  const kinds = useMemo(() => graphKinds(registry), [registry]);
  const kindList = registry.graphKinds.list();
  const defaults = { ...baseDefaults, show: Object.fromEntries(kindList.map(spec => [graphKindId(spec), spec.show])) };
  const key = `inkwell:graph:${projectId}`;
  const [prefs, setPrefs] = useState(() => load(key, defaults));
  const patch = (p: Partial<Prefs>) => setPrefs((v) => ({ ...v, ...p }));
  const { graph: full, error, ready } = useProjectGraph();
  const graphFocus = useStore((s) => s.graphFocus);
  useEffect(() => {
    if (!graphFocus) return;
    setRoot(graphFocus);
    useStore.setState({ graphFocus: null });
  }, [graphFocus]);
  const [root, setRoot] = useState<string | null>(null),
    [depth, setDepth] = useState(1);
  const graph = useMemo(() => filterProjectGraph(full, { ...prefs, root, depth, kind: kinds.node }), [full, prefs, root, depth, kinds]);
  const neighbors = useMemo(() => graphNeighbors(graph), [graph]);
  const [settings, setSettings] = useState(false),
    [hover, setHover] = useState<string | null>(null),
    [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; opener: SVGGElement } | null>(null);
  const inspectorClose = useRef<HTMLButtonElement>(null);
  const inspectorOpener = useRef<SVGGElement | null>(null);
  const inspectFocus = useRef(false);
  useLayoutEffect(() => {
    if (!menu && inspectFocus.current) {
      inspectFocus.current = false;
      inspectorClose.current?.focus();
    }
  }, [menu]);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const camera = useRef(view);
  camera.current = view;
  const [size, setSize] = useState({ w: 800, h: 600 });
  const svg = useRef<SVGSVGElement>(null),
    cache = useRef(new Map<string, Positioned>()),
    simulation = useRef<Simulation<Positioned, undefined> | null>(null);
  const menuFocus = useMenuFocus(menu?.opener ?? null, () => setMenu(null), menu, svg);
  const [, redraw] = useState(0);
  const [pins, setPins] = useState<Record<string, { x: number; y: number }>>(() => {
    try {
      return JSON.parse(localStorage.getItem(`${key}:pins`) || '{}');
    } catch {
      return {};
    }
  });
  const [animated, setAnimated] = useState(false),
    [visible, setVisible] = useState<number | null>(null);
  const nodes = useMemo(
    () =>
      graph.nodes.map((node, i) => {
        let n = cache.current.get(node.id);
        if (!n) {
          const a = i * 2.39996323,
            r = 24 * Math.sqrt(i + 1);
          n = { ...node, x: Math.cos(a) * r, y: Math.sin(a) * r };
          cache.current.set(node.id, n);
        }
        Object.assign(n, node);
        n.fx = pins[n.id]?.x ?? null;
        n.fy = pins[n.id]?.y ?? null;
        return n;
      }),
    [graph.nodes, pins],
  );
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const active = hover || selected;
  const lit = (id: string) => !active || id === active || neighbors.get(active)?.has(id);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify(prefs));
        localStorage.setItem(`${key}:pins`, JSON.stringify(pins));
      } catch {
        /* Settings still work when browser storage is full. */
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [key, prefs, pins]);
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth || 800, h: el.clientHeight || 600 }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let frame = 0;
    const sim = forceSimulation(nodes)
      .force(
        'links',
        forceLink<Positioned, { source: string; target: string }>(graph.edges.map((e) => ({ source: e.source, target: e.target })))
          .id((n) => n.id)
          .distance(prefs.distance)
          .strength(prefs.strength),
      )
      .force('repel', forceManyBody().strength(-prefs.repel))
      .force('x', forceX(0).strength(prefs.center))
      .force('y', forceY(0).strength(prefs.center))
      .force('collide', forceCollide(prefs.nodeSize + 10));
    const render = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          redraw((v) => v + 1);
        });
    };
    sim.on('tick', render);
    simulation.current = sim;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      sim.stop();
      sim.tick(180);
      render();
    }
    return () => {
      sim.stop();
      cancelAnimationFrame(frame);
      simulation.current = null;
    };
  }, [nodes, graph.edges, prefs.distance, prefs.strength, prefs.repel, prefs.center, prefs.nodeSize]);
  useEffect(() => {
    if (!animated) return;
    const timer = setInterval(
      () =>
        setVisible((v) => {
          const next = (v ?? 0) + 1;
          if (next >= nodes.length) {
            setAnimated(false);
            return null;
          }
          return next;
        }),
      130,
    );
    return () => clearInterval(timer);
  }, [animated, nodes.length]);
  const fit = () => {
    if (!nodes.length) return;
    const xs = nodes.map((n) => n.x || 0),
      ys = nodes.map((n) => n.y || 0);
    const x0 = Math.min(...xs),
      x1 = Math.max(...xs),
      y0 = Math.min(...ys),
      y1 = Math.max(...ys);
    const z = clamp(Math.min((size.w - 110) / Math.max(100, x1 - x0), (size.h - 110) / Math.max(100, y1 - y0)), 0.08, 2);
    setView({ x: (-(x0 + x1) / 2) * z, y: (-(y0 + y1) / 2) * z, z });
  };
  const zoom = (factor: number, clientX = size.w / 2, clientY = size.h / 2) =>
    setView((v) => {
      const z = clamp(v.z * factor, 0.08, 6),
        ratio = z / v.z;
      return {
        z,
        x: clientX - size.w / 2 - (clientX - size.w / 2 - v.x) * ratio,
        y: clientY - size.h / 2 - (clientY - size.h / 2 - v.y) * ratio,
      };
    });
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [size.w, size.h]);
  const open = (node: GraphNode) => {
    setMenu(null);
    if (!openGraphNode(registry, node, 'graph')) setSelected(node.id);
  };
  const pin = (node: Positioned) =>
    setPins((p) => {
      const next = { ...p };
      if (next[node.id]) delete next[node.id];
      else next[node.id] = { x: node.x || 0, y: node.y || 0 };
      return next;
    });
  const drag = useRef<{
    pointer: number;
    id?: string;
    x: number;
    y: number;
    moved: boolean;
    origin: { x: number; y: number; z: number };
    pinned: boolean;
  } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{
    distance: number;
    view: typeof view;
    midpoint: { x: number; y: number };
  } | null>(null);
  const suppressClick = useRef(false);
  const down = (e: React.PointerEvent, id?: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setMenu(null);
    svg.current?.focus();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.current?.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        view: camera.current,
        midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
      const prior = drag.current?.id ? cache.current.get(drag.current.id) : null;
      if (prior && !drag.current?.pinned) {
        prior.fx = null;
        prior.fy = null;
      }
      drag.current = null;
      suppressClick.current = true;
      return;
    }
    drag.current = {
      pointer: e.pointerId,
      id,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      origin: camera.current,
      pinned: !!(id && pins[id]),
    };
    suppressClick.current = false;
  };
  const move = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()],
        p = pinch.current,
        r = svg.current!.getBoundingClientRect();
      const z = clamp((p.view.z * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, p.distance), 0.08, 6),
        ratio = z / p.view.z;
      const mx = (a.x + b.x) / 2 - r.left - size.w / 2,
        my = (a.y + b.y) / 2 - r.top - size.h / 2;
      setView({
        z,
        x: mx - (p.midpoint.x - r.left - size.w / 2 - p.view.x) * ratio,
        y: my - (p.midpoint.y - r.top - size.h / 2 - p.view.y) * ratio,
      });
      return;
    }
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    suppressClick.current = true;
    if (d.id) {
      const n = cache.current.get(d.id);
      if (!n) return;
      const r = svg.current!.getBoundingClientRect(),
        v = camera.current;
      n.fx = n.x = (e.clientX - r.left - size.w / 2 - v.x) / v.z;
      n.fy = n.y = (e.clientY - r.top - size.h / 2 - v.y) / v.z;
      simulation.current?.alphaTarget(0.12).restart();
      redraw((v) => v + 1);
    } else setView({ ...d.origin, x: d.origin.x + dx, y: d.origin.y + dy });
  };
  const up = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    const d = drag.current;
    if (d?.pointer === e.pointerId) {
      if (d.id) {
        const n = cache.current.get(d.id)!;
        if (d.pinned) setPins((p) => ({ ...p, [n.id]: { x: n.x || 0, y: n.y || 0 } }));
        else {
          n.fx = null;
          n.fy = null;
        }
      }
      if (d.id && !d.moved && e.type === 'pointerup' && !pinch.current) {
        suppressClick.current = true;
        open(cache.current.get(d.id)!);
      }
      drag.current = null;
      simulation.current?.alphaTarget(0);
    }
    if (svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
  };
  const inspected = full.nodes.find((n) => n.id === selected);
  const connections = inspected
    ? full.edges
        .filter((e) => e.source === inspected.id || e.target === inspected.id)
        .map((e) => full.nodes.find((n) => n.id === (e.source === inspected.id ? e.target : e.source))!)
        .filter(Boolean)
    : [];
  const color = (n: GraphNode) => prefs.groups.find((g) => g.query.trim() && matchesGraphQuery(n, g.query, kinds.node(n.kind)))?.color || kinds.node(n.kind)?.color || '#a3a3ad';
  const shown = new Set(nodes.slice(0, visible ?? nodes.length).map((n) => n.id));
  const toggle = (label: string, checked: boolean, on: (v: boolean) => void) => (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => on(e.target.checked)} />
      {label}
    </label>
  );
  const range = (label: string, value: number, min: number, max: number, step: number, on: (v: number) => void) => (
    <label className="graph-range">
      {label}
      <input aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={(e) => on(Number(e.target.value))} />
    </label>
  );
  return (
    <div className="panel graph-panel">
      {error != null && <div role="alert">The project graph could not load.</div>}
      <div className="view-header">
        <span className="title">Graph view</span>
        <span className="muted graph-count" aria-live="polite">
          {graph.nodes.length} nodes · {graph.edges.length} links
        </span>
        <span className="grow" />
        {root && (
          <button className="btn small" onClick={() => setRoot(null)}>
            Global graph
          </button>
        )}
        <button className="icon-btn" aria-label="Fit graph" data-tooltip="Fit graph (0)" onClick={fit}>
          <Maximize size={16} />
        </button>
        <button className={`icon-btn ${settings ? 'active' : ''}`} aria-label="Graph settings" aria-expanded={settings} onClick={() => setSettings((v) => !v)}>
          <Settings2 size={16} />
        </button>
      </div>
      <div className="graph-workspace">
        <div className="graph-stage">
          <svg
            ref={svg}
            role="group"
            aria-label="Interactive relationship graph"
            tabIndex={0}
            onPointerDown={(e) => down(e)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onClick={() => {
              if (!suppressClick.current) {
                setSelected(null);
                setMenu(null);
              }
            }}
            onKeyDown={(e) => {
              if ((e.target as Element) !== svg.current) return;
              const step = e.shiftKey ? 100 : 30;
              if (e.key.startsWith('Arrow')) {
                e.preventDefault();
                setView((v) => ({
                  ...v,
                  x: v.x + (e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0),
                  y: v.y + (e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0),
                }));
              } else if (e.key === '+' || e.key === '=') {
                e.preventDefault();
                zoom(1.2);
              } else if (e.key === '-') {
                e.preventDefault();
                zoom(1 / 1.2);
              } else if (e.key === '0') fit();
              else if (e.key === 'Escape') {
                setMenu(null);
                setSelected(null);
              }
            }}
          >
            <defs>
              <marker id={`graph-arrow-${projectId}`} viewBox="0 -5 10 10" refX="18" refY="0" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M0,-5L10,0L0,5" fill="var(--text-muted)" />
              </marker>
            </defs>
            <g transform={`translate(${size.w / 2 + view.x},${size.h / 2 + view.y}) scale(${view.z})`}>
              {graph.edges
                .filter((e) => shown.has(e.source) && shown.has(e.target))
                .map((e) => {
                  const a = byId.get(e.source)!,
                    b = byId.get(e.target)!,
                    on = !active || active === a.id || active === b.id;
                  return (
                    <line
                      key={e.id}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={active && on ? 'var(--accent)' : 'var(--border-strong)'}
                      opacity={on ? 0.8 : 0.12}
                      strokeWidth={prefs.linkWidth / view.z}
                      markerEnd={prefs.arrows ? `url(#graph-arrow-${projectId})` : undefined}
                    />
                  );
                })}
              {nodes
                .filter((n) => shown.has(n.id))
                .map((n) => {
                  const radius = (prefs.nodeSize + Math.min(8, Math.sqrt(neighbors.get(n.id)?.size || 0))) / Math.sqrt(view.z);
                  return (
                    <g
                      key={n.id}
                      data-node-id={n.id}
                      data-pinned={!!pins[n.id]}
                      transform={`translate(${n.x},${n.y})`}
                      opacity={lit(n.id) ? 1 : 0.18}
                      role="button"
                      tabIndex={0}
                      aria-label={`${n.kind} ${n.label}`}
                      aria-pressed={selected === n.id}
                      onPointerDown={(e) => down(e, n.id)}
                      onMouseEnter={() => setHover(n.id)}
                      onMouseLeave={() => setHover(null)}
                      onFocus={() => setHover(n.id)}
                      onBlur={() => setHover(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.detail === 0 && !suppressClick.current) open(n);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const r = svg.current!.getBoundingClientRect();
                        setMenu({
                          id: n.id, opener: e.currentTarget,
                          x: e.clientX - r.left,
                          y: e.clientY - r.top,
                        });
                        setSelected(n.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          open(n);
                        } else if (e.key === ' ') {
                          e.preventDefault();
                          inspectorOpener.current = null;
                          setSelected(n.id);
                        } else if (e.key === 'Escape') {
                          setSelected(null);
                          svg.current?.focus();
                        } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
                          e.preventDefault();
                          setMenu({ id: n.id, x: 20, y: 20, opener: e.currentTarget });
                          setSelected(n.id);
                        }
                      }}
                    >
                      <title>
                        {n.label}
                        {n.actor ? ` · Actor: ${n.actor}` : ''}
                        {pins[n.id] ? ' · Pinned' : ''}
                      </title>
                      <circle r={Math.max(radius, 22 / view.z)} fill="transparent" />
                      <circle
                        r={radius}
                        fill={color(n)}
                        fillOpacity={n.exists ? 1 : 0.35}
                        stroke={selected === n.id ? 'var(--text)' : pins[n.id] ? color(n) : 'none'}
                        strokeWidth={2 / view.z}
                        strokeDasharray={n.exists ? undefined : `${3 / view.z} ${2 / view.z}`}
                      />
                      {(view.z >= prefs.textFade || active === n.id) && (
                        <text y={-radius - 7 / view.z} textAnchor="middle" fontSize={12 / view.z} fill="var(--text)" style={{ pointerEvents: 'none' }}>
                          {n.label.length > 48 ? n.label.slice(0, 47) + '…' : n.label}
                        </text>
                      )}
                    </g>
                  );
                })}
            </g>
          </svg>
          {!nodes.length && (
            <div className="graph-empty">
              <strong>{!ready && !error ? 'Loading project relationships…' : 'No matching nodes'}</strong>
              <p>{root ? 'Try a larger depth or return to the global graph.' : 'Write a scene, add a character, or link notes with [[wikilinks]].'}</p>
              <button
                className="btn small"
                onClick={() => {
                  setRoot(null);
                  setPrefs(defaults);
                }}
              >
                Reset filters
              </button>
            </div>
          )}
          <div className="graph-zoom">
            <button className="icon-btn" aria-label="Zoom in" onClick={() => zoom(1.2)}>
              <Plus size={16} />
            </button>
            <span>{Math.round(view.z * 100)}%</span>
            <button className="icon-btn" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>
              <Minus size={16} />
            </button>
          </div>
          <div className="graph-help">Drag nodes · drag background to pan · scroll to zoom · right-click for options</div>
          {menu && byId.has(menu.id) && (
            <div ref={menuFocus.ref} onKeyDown={menuFocus.onKeyDown} className="graph-menu" role="menu">
              <button role="menuitem" onClick={() => open(byId.get(menu.id)!)}>
                Open {byId.get(menu.id)!.kind}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setRoot(menu.id);
                  setSelected(null);
                  menuFocus.dismiss();
                }}
              >
                Focus local graph
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  pin(byId.get(menu.id)!);
                  menuFocus.dismiss();
                }}
              >
                {pins[menu.id] ? 'Unpin' : 'Pin'} position
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  inspectorOpener.current = menu.opener;
                  inspectFocus.current = true;
                  setSelected(menu.id);
                  setMenu(null);
                }}
              >
                Inspect connections
              </button>
            </div>
          )}
          {inspected && !menu && (
            <aside className="graph-inspector" aria-label="Node details">
              <div className="row">
                <strong className="grow">{inspected.label}</strong>
                <button ref={inspectorClose} className="icon-btn" aria-label="Close node details" onClick={() => {
                  setSelected(null);
                  if (inspectorOpener.current) restoreFocus(inspectorOpener.current);
                  inspectorOpener.current = null;
                }}>
                  <X size={14} />
                </button>
              </div>
              <small>
                {kinds.node(inspected.kind)?.label}
                {inspected.sourceName ? ` · ${inspected.sourceName}` : ''}
              </small>
              {inspected.actor && <p>Actor: {inspected.actor}</p>}
              {inspected.description && <p>{inspected.description}</p>}
              {!inspected.exists && <p>This note link does not have a matching document yet.</p>}
              <div className="row wrap">
                {inspected.exists && (
                  <button className="btn small" onClick={() => open(inspected)}>
                    Open
                  </button>
                )}
                <button
                  className="btn small"
                  onClick={() => {
                    setRoot(inspected.id);
                    setSelected(null);
                  }}
                >
                  Local graph
                </button>
              </div>
              <p className="muted">{connections.length} connections</p>
              {connections.map((n, i) => (
                <button className="graph-connection" key={`${n.id}:${i}`} onClick={() => open(n)}>
                  <span className="dot" style={{ background: color(n) }} />
                  {n.label}
                </button>
              ))}
            </aside>
          )}
        </div>
        {settings && (
          <aside className="graph-settings" aria-label="Graph controls">
            <div className="row">
              <strong className="grow">Graph settings</strong>
              <button className="icon-btn" aria-label="Close graph settings" onClick={() => setSettings(false)}>
                <X size={15} />
              </button>
            </div>
            <details open>
              <summary>Filters</summary>
              <input
                type="search"
                aria-label="Search graph"
                placeholder="Search nodes…"
                value={prefs.query}
                onChange={(e) => patch({ query: e.target.value })}
              />
              <p className="graph-hint">Use type:character, path:, tag:, actor:, quoted phrases, -exclusions, or OR.</p>
              {kindList.map(spec => {
                const kind = graphKindId(spec);
                return <div key={kind}>{toggle(spec.label, prefs.show[kind], checked => patch({ show: { ...prefs.show, [kind]: checked } }))}</div>;
              })}
              {toggle('Existing files only', prefs.existingOnly, (existingOnly) => patch({ existingOnly }))}
              {toggle('Show orphans', prefs.orphans, (orphans) => patch({ orphans }))}
            </details>
            <details open>
              <summary>Local graph</summary>
              <label>
                Center node
                <select
                  aria-label="Local graph center"
                  value={root || ''}
                  onChange={(e) => {
                    setRoot(e.target.value || null);
                    setSelected(null);
                  }}
                >
                  <option value="">Global graph</option>
                  {full.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label} ({n.kind})
                    </option>
                  ))}
                </select>
              </label>
              {root && range(`Depth (${depth})`, depth, 1, 6, 1, setDepth)}
            </details>
            <details>
              <summary>Groups</summary>
              <p className="graph-hint">First matching search sets the node color.</p>
              {prefs.groups.map((g, i) => (
                <div className="graph-group" key={i}>
                  <input
                    aria-label={`Group ${i + 1} search`}
                    value={g.query}
                    placeholder="type:character"
                    onChange={(e) =>
                      patch({
                        groups: prefs.groups.map((v, j) => (i === j ? { ...v, query: e.target.value } : v)),
                      })
                    }
                  />
                  <input
                    aria-label={`Group ${i + 1} color`}
                    type="color"
                    value={g.color}
                    onChange={(e) =>
                      patch({
                        groups: prefs.groups.map((v, j) => (i === j ? { ...v, color: e.target.value } : v)),
                      })
                    }
                  />
                  <button className="icon-btn" aria-label={`Remove group ${i + 1}`} onClick={() => patch({ groups: prefs.groups.filter((_, j) => i !== j) })}>
                    <X size={13} />
                  </button>
                </div>
              ))}
              <button
                className="btn small"
                onClick={() =>
                  patch({
                    groups: [...prefs.groups, { query: '', color: '#db61a2' }],
                  })
                }
              >
                <Plus size={12} />
                Add group
              </button>
            </details>
            <details>
              <summary>Display</summary>
              {toggle('Arrows', prefs.arrows, (arrows) => patch({ arrows }))}
              {range('Text fade threshold', prefs.textFade, 0.1, 2, 0.05, (textFade) => patch({ textFade }))}
              {range('Node size', prefs.nodeSize, 2, 14, 1, (nodeSize) => patch({ nodeSize }))}
              {range('Link thickness', prefs.linkWidth, 0.5, 4, 0.5, (linkWidth) => patch({ linkWidth }))}
              <button
                className="btn small"
                onClick={() => {
                  if (animated) {
                    setAnimated(false);
                    setVisible(null);
                  } else {
                    setVisible(0);
                    setAnimated(true);
                  }
                }}
              >
                {animated ? <Pause size={12} /> : <Play size={12} />} {animated ? 'Stop animation' : 'Animate graph'}
              </button>
              <p className="graph-hint">Reveals nodes in script and note order.</p>
            </details>
            <details>
              <summary>Forces</summary>
              {range('Center force', prefs.center, 0, 0.1, 0.005, (center) => patch({ center }))}
              {range('Repel force', prefs.repel, 0, 1000, 20, (repel) => patch({ repel }))}
              {range('Link force', prefs.strength, 0, 1, 0.05, (strength) => patch({ strength }))}
              {range('Link distance', prefs.distance, 30, 300, 5, (distance) => patch({ distance }))}
            </details>
            <button
              className="btn small"
              onClick={() => {
                setPrefs(defaults);
                setPins({});
                setRoot(null);
                setView({ x: 0, y: 0, z: 1 });
              }}
            >
              <RotateCcw size={12} />
              Restore defaults
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
