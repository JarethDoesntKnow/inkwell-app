import { useEffect, useMemo, useState } from 'react';
import { lineText, allLines, characterNames, locationNames } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { useNamedRecords } from '../../kernel/document/namedRecords.js';
import { useStore } from '../../lib/store.js';
import { peek, acquire } from '../../kernel/sync/connections.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { projectDb } from '../../kernel/document/projectRecords.js';
import { type CharacterEntry } from '@inkwell/shared/kernel';

export interface Target {
  label: string;
  kind: 'doc' | 'scene' | 'character' | 'location';
  docId?: string;
  docKind?: string;
  lineId?: string;
}

/** Everything a [[wikilink]] can point to in the current project. */
export function useTargets(): Target[] {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const db = projectDb(project?.id || null);
  const chars = useNamedRecords<CharacterEntry>(db.ydoc, 'characters');
  const locs = useNamedRecords<{ id: string; name: string }>(db.ydoc, 'locations');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, []);
  // recompute as soon as a script loads or changes (not only on the timer)
  const scriptIds = (project?.documents || []).filter((d) => d.kind === 'script').map((d) => d.id).join(',');
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const bump = () => {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        setTick((x) => x + 1);
      }, 250);
    };
    const docs = scriptIds ? scriptIds.split(',').map((id) => peek(`doc:${id}`) || acquire(`doc:${id}`)) : [];
    for (const c of docs) c.ydoc.on('update', bump);
    return () => {
      if (t) clearTimeout(t);
      for (const c of docs) c.ydoc.off('update', bump);
    };
  }, [scriptIds]);
  return useMemo(() => {
    const out: Target[] = [];
    const scriptChars = new Set<string>();
    const scriptLocs = new Set<string>();
    for (const d of project?.documents || []) {
      if (d.kind === 'folder') continue;
      out.push({ label: d.name, kind: 'doc', docId: d.id, docKind: d.kind });
      if (d.kind === 'script') {
        const c = peek(`doc:${d.id}`) || acquire(`doc:${d.id}`);
        const script = ydocToScript(c.ydoc);
        for (const l of allLines(script)) if (l.type === 'scene' && lineText(l).trim()) out.push({ label: lineText(l).trim(), kind: 'scene', docId: d.id, lineId: l.id });
        for (const n of characterNames(script)) scriptChars.add(n);
        for (const n of locationNames(script)) scriptLocs.add(n);
      }
    }
    const seen = new Set<string>();
    for (const c of Object.values(chars)) {
      out.push({ label: c.name, kind: 'character' });
      seen.add(c.name.toUpperCase());
    }
    for (const n of scriptChars) if (!seen.has(n)) out.push({ label: n, kind: 'character' });
    const seenL = new Set<string>();
    for (const l of Object.values(locs)) {
      out.push({ label: l.name, kind: 'location' });
      seenL.add(l.name.toUpperCase());
    }
    for (const n of scriptLocs) if (!seenL.has(n)) out.push({ label: n, kind: 'location' });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, chars, locs, tick]);
}

export function followLink(t: Target | undefined, name: string) {
  const st = useStore.getState();
  if (!t) {
    st.toast(`No document, scene or character called “${name}”.`, 'info', { label: 'Create note', run: async () => { const { newDocument } = await import('../../kernel/document/createDocument.js'); await newDocument('notes', null, undefined, name); } });
    return;
  }
  if (t.kind === 'doc') st.openTab({ kind: t.docKind === 'notes' ? 'notes' : t.docKind === 'mindmap' ? 'mindmap' : 'script', docId: t.docId });
  else if (t.kind === 'scene') {
    st.openTab({ kind: 'script', docId: t.docId });
    setTimeout(() => focusLine(t.docId!, t.lineId!), 300);
  } else st.openTab({ kind: 'characters' });
}
