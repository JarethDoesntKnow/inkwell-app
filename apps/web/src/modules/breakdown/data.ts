import { layoutFor } from '#modules/pagination';
import { useEffect, useMemo, useState } from 'react';
import type * as Y from 'yjs';
import { BREAKDOWN_MAP, ELEMENT_ALIASES_MAP, ELEMENT_FIELDS_MAP, readElementRecords, resolveElement, elementResolver, ELEMENT_ALLOCATIONS_MAP, type ElementResolver, categoryOf, computeBreakdown, scriptWithElementNames, elementKey, elementName, manualItemsOf, notesOf, readSceneRecords, sceneChanges, sceneSnapshots, setSceneSnapshot, tagElement, MAX_ELEMENT_NAME, type Breakdown, type ElementRecord, type SceneBreakdown, type SceneChangeKind, type SceneRecord, type SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import { readMeta, writeMeta } from '@inkwell/shared/kernel';
import { sceneList } from '@inkwell/shared/modules/pagination';
import { useStore } from '../../lib/store.js';
import { breakdownEdit } from './history.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useYJson } from '../../lib/hooks.js';
import type { DocConnection } from '../../kernel/sync/connections.js';

export interface SceneSheet extends SceneBreakdown {
  record: SceneRecord | undefined;
  current: SceneSnapshot;
  /** How the scene differs from its reviewed snapshot (empty = up to date). */
  changes: SceneChangeKind[];
}

/** A scene that is gone from the script but still has breakdown data. */
export interface OrphanSheet {
  sceneId: string;
  record: SceneRecord;
}

export interface BreakdownData {
  conn: DocConnection;
  project: Y.Doc | null;
  breakdown: Breakdown;
  sheets: SceneSheet[];
  orphans: OrphanSheet[];
  details: Record<string, ElementRecord>;
  /** Scenes flagged because the script changed, plus the orphans. */
  flagged: number;
  canEdit: boolean;
}

export function useCanEditProject(conn: DocConnection | null): boolean {
  const role = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.role);
  return (role === 'owner' || role === 'editor') && !!conn && !conn.readOnly;
}

/** Everything the breakdown of one script shows, kept live with the script and the project document. */
export function useBreakdown(docId: string): BreakdownData | null {
  const conn = useModel(useDoc(`doc:${docId}`));
  const projectId = useStore((s) => s.projectId);
  const pconn = useDoc(projectId ? `project:${projectId}` : null);
  const stored = useYJson<Record<string, unknown>>(pconn?.ydoc.getMap(BREAKDOWN_MAP), {});
  // sheet notes are shared texts outside the map: follow them too
  const notesVersion = useNoteChanges(pconn?.ydoc);
  const details = useElementRecords(pconn?.ydoc);
  const canEdit = useCanEditProject(pconn);
  const script = conn?.script;
  const core = useMemo(() => {
    if (!conn || !script) return null;
    const records = pconn ? readSceneRecords(pconn.ydoc, docId) : {};
    const breakdown = computeBreakdown(pconn ? scriptWithElementNames(pconn.ydoc, script) : script, layoutFor(conn.script), { manual: manualItemsOf(records), notes: notesOf(records) });
    const current = sceneSnapshots(script, breakdown.scenes.map((s) => s.scene));
    const sheets: SceneSheet[] = breakdown.scenes.map((s) => {
      const cur = current.get(s.scene.id)!;
      const record = records[s.scene.id];
      return { ...s, record, current: cur, changes: sceneChanges(record?.snapshot, cur) };
    });
    const orphans: OrphanSheet[] = Object.entries(records)
      .filter(([id]) => !current.has(id))
      .map(([sceneId, record]) => ({ sceneId, record }));
    // a deleted scene is flagged like any other: only if its sheet was ever reviewed
    return { breakdown, sheets, orphans, flagged: sheets.filter((s) => s.changes.length).length + orphans.filter((o) => sceneChanges(o.record.snapshot, null).length).length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, script, pconn, stored, notesVersion, docId, details]);
  if (!conn || !core) return null;
  return { conn, project: pconn?.ydoc || null, details, canEdit, ...core };
}

/** Every element record with its fields (kept one key per field), live. */
export function useElementRecords(ydoc: Y.Doc | null | undefined): Record<string, ElementRecord> {
  const base = useYJson<Record<string, unknown>>(ydoc?.getMap('elements'), {});
  const fields = useYJson<Record<string, unknown>>(ydoc?.getMap(ELEMENT_FIELDS_MAP), {});
  const aliases = useYJson<Record<string, unknown>>(ydoc?.getMap(ELEMENT_ALIASES_MAP), {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (ydoc ? readElementRecords(ydoc) : {}), [ydoc, base, fields, aliases]);
}

/**
 * The one way views find element records and their uses: by identity (see
 * `elementRefOf` and `elementUsage`). A deleted identity is never matched by
 * name, whatever element later takes it. Live.
 */
export function useElementIndex(ydoc: Y.Doc | null | undefined): ElementResolver | null {
  const base = useYJson<Record<string, unknown>>(ydoc?.getMap('elements'), {});
  const fields = useYJson<Record<string, unknown>>(ydoc?.getMap(ELEMENT_FIELDS_MAP), {});
  const aliases = useYJson<Record<string, unknown>>(ydoc?.getMap(ELEMENT_ALIASES_MAP), {});
  const allocated = useYJson<Record<string, unknown>>(ydoc?.getMap(ELEMENT_ALLOCATIONS_MAP), {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (ydoc ? elementResolver(ydoc) : null), [ydoc, base, fields, aliases, allocated]);
}

/**
 * The current name of one element, by identity (undefined while unknown).
 * Re-renders only when that name changes; with no document it watches nothing.
 */
export function useElementName(ydoc: Y.Doc | null | undefined, id: string | null): string | undefined {
  const [name, setName] = useState<string | undefined>(() => (ydoc && id ? resolveElement(ydoc, id)?.name : undefined));
  useEffect(() => {
    if (!ydoc || !id) return setName(undefined);
    const maps = [ydoc.getMap('elements'), ydoc.getMap(ELEMENT_FIELDS_MAP), ydoc.getMap(ELEMENT_ALIASES_MAP)];
    const update = () => setName(resolveElement(ydoc, id)?.name);
    update();
    for (const m of maps) m.observe(update);
    return () => {
      for (const m of maps) m.unobserve(update);
    };
  }, [ydoc, id]);
  return name;
}

/** A counter that goes up whenever any sheet's notes change. */
function useNoteChanges(ydoc: Y.Doc | undefined): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!ydoc) return;
    const on = (tr: Y.Transaction) => {
      for (const t of tr.changed.keys()) {
        const name = (t as unknown as { _item: unknown })._item ? null : [...ydoc.share.entries()].find(([, v]) => v === t)?.[0];
        if (name?.startsWith('bdnote:')) return setN((x) => x + 1);
      }
    };
    ydoc.on('afterTransaction', on);
    return () => ydoc.off('afterTransaction', on);
  }, [ydoc]);
  return n;
}

/** Mark scenes as reviewed: their breakdown matches the script as it is now. */
export function markReviewed(data: BreakdownData, docId: string, sceneIds?: string[]) {
  if (!data.project) return;
  const project = data.project;
  const want = sceneIds ? new Set(sceneIds) : null;
  breakdownEdit(project, () => {
    for (const s of data.sheets) if (want ? want.has(s.scene.id) : s.changes.length) setSceneSnapshot(project, docId, s.scene.id, s.current);
  });
}

export function sceneLabel(scene: { number: string; heading: string }) {
  return `${scene.number}. ${scene.heading || 'Untitled scene'}`;
}

export function currentScenes(conn: DocConnection) {
  return sceneList(conn.script, layoutFor(conn.script));
}

export { renameElement, storedElementName } from './rename.js';
