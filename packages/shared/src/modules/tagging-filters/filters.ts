import { type ScriptDoc, characterName, lineText } from '../../model.js';

import type { FilterSpec } from '../../kernel/document/filter.js';

/** Returns the set of top-level block ids that remain visible under a filter. */
export function applyFilter(doc: ScriptDoc, spec: FilterSpec): Set<string> {
  const vis = new Set<string>();
  const blocks = doc.blocks;
  if (spec.kind === 'none') {
    for (const b of blocks) vis.add(b.id);
    return vis;
  }
  if (spec.kind === 'characters') {
    const names = new Set(spec.names.map((n) => n.toUpperCase()));
    if (spec.mode === 'scenes') {
      let sceneStart = -1;
      let include = false;
      const flush = (end: number) => {
        if (include) for (let j = Math.max(0, sceneStart); j < end; j++) vis.add(blocks[j].id);
      };
      blocks.forEach((b, i) => {
        if (b.kind === 'line' && b.type === 'scene') {
          flush(i);
          sceneStart = i;
          include = false;
        }
        const ls = b.kind === 'line' ? [b] : b.columns.flat();
        if (ls.some((l) => l.type === 'character' && names.has(characterName(lineText(l))))) include = true;
      });
      flush(blocks.length);
      return vis;
    }
    let cur: string | null = null;
    for (const b of blocks) {
      if (b.kind === 'columns') {
        if (b.columns.some((c) => c[0] && names.has(characterName(lineText(c[0]))))) vis.add(b.id);
        cur = null;
        continue;
      }
      if (b.type === 'character') cur = characterName(lineText(b));
      else if (!['dialogue', 'parenthetical', 'lyrics'].includes(b.type)) cur = null;
      if (b.type === 'scene') vis.add(b.id);
      if (cur && names.has(cur)) vis.add(b.id);
    }
    return vis;
  }
  for (const b of blocks) {
    const ls = b.kind === 'line' ? [b] : b.columns.flat();
    const types = ls.map((l) => l.type);
    let show = true;
    if (spec.kind === 'nonDialogue') show = !types.some((t) => ['character', 'dialogue', 'parenthetical', 'lyrics'].includes(t));
    else if (spec.kind === 'shots') show = types.some((t) => t === 'shot' || t === 'scene');
    else if (spec.kind === 'hide') show = !types.every((t) => spec.types.includes(t));
    else if (spec.kind === 'types') show = types.some((t) => spec.types.includes(t));
    else if (spec.kind === 'tags') show = ls.some((l) => l.runs.some((r) => r.tags?.some((t) => spec.tags.includes(t))));
    if (show) vis.add(b.id);
  }
  return vis;
}
