/** Mind map → indented outline, children ordered by position. */
export function mindOutline(mind: { nodes?: Record<string, { id: string; text: string; x: number; y: number }>; edges?: Record<string, { from: string; to: string }> }, bullet: string): string {
  const nodes = Object.entries(mind.nodes || {}).map(([id, n]) => ({ ...n, id }));
  const edges = Object.values(mind.edges || {});
  const kids = (id: string | null) => nodes.filter((n) => (id === null ? !edges.some((e) => e.to === n.id) : edges.some((e) => e.from === id && e.to === n.id))).sort((a, b) => a.y - b.y || a.x - b.x);
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string | null, depth: number) => {
    for (const n of kids(id)) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      out.push(`${'  '.repeat(depth)}${bullet}${n.text || '(untitled)'}`);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  // nodes only reachable through a loop (e.g. a child connected back to its
  // parent) have no root: start from each one not yet listed
  for (const n of [...nodes].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(`${bullet}${n.text || '(untitled)'}`);
    walk(n.id, 1);
  }
  return out.join('\n') + '\n';
}
