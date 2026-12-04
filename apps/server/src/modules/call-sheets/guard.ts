import * as Y from 'yjs';
import { productionLimits, readOperation } from '@inkwell/shared/kernel';
import { callSheetMaps, callSheetSchema, canonicalJson, parseSheetText, readCallSheetRegisters,
  type CallSheetMap, type DaySource } from '@inkwell/shared/modules/call-sheets';
import type { DocumentValidator, ServerServices } from '../../core/modules/api.js';
import { validateTextContribution } from '../../kernel/sync/productionText.js';
import { encodeStructs, updateMayTouchRoots } from '../../kernel/sync/validation.js';

export const isSheetText = (root: string) => parseSheetText(root) !== null;

const ownsRoot = (root: string) => callSheetMaps.includes(root as CallSheetMap) || root.startsWith('pptext:["callsheets",');

export function callSheetGuard({ db }: ServerServices): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ name, document, structs, update, owners, userId }) => {
    if (!updateMayTouchRoots(document, structs, ownsRoot)) return;
    const scratch = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(document));
      const clocks = Y.decodeStateVector(Y.encodeStateVector(scratch));
      const changed = new Set<string>();
      scratch.on('afterTransaction', transaction => {
        for (const type of transaction.changed.keys()) {
          let root = type as Y.AbstractType<unknown>;
          while (root._item?.parent instanceof Y.AbstractType) root = root._item.parent as Y.AbstractType<unknown>;
          changed.add(Y.findRootTypeKey(root));
        }
      });
      Y.applyUpdate(scratch, update ?? encodeStructs(structs));
      const hasModuleChange = [...changed].some(ownsRoot);
      if (!hasModuleChange) return;
      if (scratch.store.pendingStructs || scratch.store.pendingDs) throw new Error('Incomplete Call Sheets update.');
      if (readCallSheetRegisters(scratch).blocked) throw new Error('Call Sheets storage limit reached.');
      const projectId = name.slice('project:'.length);
      const script = db.prepare("SELECT project_id FROM documents WHERE id = ? AND kind = 'script'");
      const day = db.prepare('SELECT 1 FROM projects WHERE id = ?');
      if (!day.get(projectId)) throw new Error('Call Sheets require a project.');
      for (const root of changed) {
        if (root.startsWith('pptext:["callsheets",')) {
          if (!isSheetText(root)) throw new Error('Invalid Call Sheets text address.');
          validateTextContribution(scratch.getText(root), clocks, productionLimits.storedNote);
        }
        const map = root as CallSheetMap;
        if (!callSheetMaps.includes(map)) continue;
        const values = scratch.getMap(root);
        if (values._start) throw new Error('Call Sheets maps accept field operations only.');
        const before = document.share.get(root);
        for (const [key, latest] of values._map) {
          const prior = before?._map.get(key);
          if (prior && !prior.deleted && (latest.deleted || latest.id.client !== prior.id.client || latest.id.clock !== prior.id.clock) &&
            owners && owners.get(prior.id.client)?.id !== userId) throw new Error('Cannot remove someone else’s Call Sheets operation.');
          for (let item: Y.Item | null = latest; item; item = item.left) {
            if (item.id.clock < (clocks.get(item.id.client) ?? 0)) continue;
            // An already undone operation may arrive with its content GC'd.
            if (item.deleted && item.content instanceof Y.ContentDeleted) continue;
            const contents = item.content.getContent();
            const op = contents.length === 1 ? readOperation(callSheetSchema, root, key, contents[0]) : null;
            if (!op) throw new Error('Invalid Call Sheets field operation.');
            if (prior && !prior.deleted && canonicalJson(prior.content.getContent()[0]) !== canonicalJson(contents[0])) {
              throw new Error('Call Sheets operations are immutable.');
            }
            if (op.field === 'source') for (const scene of (op.version.v as DaySource).scenes) {
              const ref = script.get(scene.docId) as { project_id: string } | undefined;
              if (ref && ref.project_id !== projectId) throw new Error('Call sheet scene belongs to a different project.');
            }
          }
        }
      }
    } finally { scratch.destroy(); }
  };
}
