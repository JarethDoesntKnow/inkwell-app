import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { layoutFor } from '#modules/pagination';
import { useEffect } from 'react';
import { BREAKDOWN_MAP, computeBreakdown, manualItemsOf, readSceneRecords, sceneSnapshots, setSceneSnapshot, type SceneBreakdown, type SceneRecord } from '@inkwell/shared/modules/breakdown';
import { type ProjectEffectContext } from '../../core/modules/api.js';
import { useYJson } from '../../lib/hooks.js';

/** A scene has breakdown work on it once something is tagged, added by hand or noted. */
const worked = (s: SceneBreakdown, record: SceneRecord | undefined) => !!record?.items.length || !!record?.notes.trim() || Object.values(s.items).some((list) => list.some((i) => i.tagId));

/**
 * Take the first snapshot of every scene that has breakdown work but was never
 * reviewed. From then on an edit to the scene flags its breakdown. Runs for
 * editors only, a moment after the script settles.
 */
export default function BaselineEffect({ conn: pconn, canEdit }: ProjectEffectContext) {
  const documents = useProjectDocuments();
  const stored = useYJson<Record<string, unknown>>(pconn?.ydoc.getMap(BREAKDOWN_MAP), {});
  useEffect(() => {
    if (!canEdit) return;
    const timer = setTimeout(() => {
      if (pconn.readOnly || (!['synced', 'readonly'].includes(pconn.state) && !pconn.localLoaded)) return;
      for (const item of documents) {
        if (!item.ready || !item.script) continue;
        const records = readSceneRecords(pconn.ydoc, item.doc.id);
        const manual = manualItemsOf(records);
        // cheap pass first: nothing tagged and nothing recorded means nothing to baseline
        if (!Object.keys(records).length && !(item.script.meta.tags || []).length) continue;
        const b = computeBreakdown(item.script, layoutFor(item.conn.script), { manual });
        const missing = b.scenes.filter((s) => !records[s.scene.id]?.snapshot && worked(s, records[s.scene.id]));
        if (!missing.length) continue;
        const current = sceneSnapshots(item.script, b.scenes.map((s) => s.scene));
        pconn.ydoc.transact(() => {
          for (const s of missing) setSceneSnapshot(pconn.ydoc, item.doc.id, s.scene.id, current.get(s.scene.id)!);
        }, 'breakdown-baseline');
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [pconn, canEdit, documents, stored]);
  return null;
}
