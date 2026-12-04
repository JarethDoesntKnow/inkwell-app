import * as Y from 'yjs';
import { canonicalJson, productionLimits, readOperation } from '@inkwell/shared/kernel';
import { contactsMaps, contactsSchema, parseContactText, readContactsRegisters,
  type ContactsMap } from '@inkwell/shared/modules/contacts';
import type { DocumentValidator } from '../../core/modules/api.js';
import { validateTextContribution } from '../../kernel/sync/productionText.js';
import { encodeStructs, updateMayTouchRoots } from '../../kernel/sync/validation.js';

export const isContactText = (root: string) => parseContactText(root) !== null;

const ownsRoot = (root: string) => contactsMaps.includes(root as ContactsMap) || root.startsWith('pptext:["contacts",');

export function contactsGuard(project = true): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ document, structs, update, owners, userId }) => {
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
      if (![...changed].some(ownsRoot)) return;
      if (!project) throw new Error('Contacts records belong to the project document.');
      if (scratch.store.pendingStructs || scratch.store.pendingDs) throw new Error('Incomplete Contacts update.');
      if (readContactsRegisters(scratch).blocked) throw new Error('Contacts storage limit reached.');
      for (const root of changed) {
        if (root.startsWith('pptext:["contacts",')) {
          if (!isContactText(root)) throw new Error('Invalid Contacts text address.');
          validateTextContribution(scratch.getText(root), clocks, productionLimits.storedNote);
        }
        const map = root as ContactsMap;
        if (!contactsMaps.includes(map)) continue;
        const values = scratch.getMap(root);
        if (values._start) throw new Error('Contacts maps accept field operations only.');
        const before = document.share.get(root);
        for (const [key, latest] of values._map) {
          const prior = before?._map.get(key);
          if (prior && !prior.deleted && (latest.deleted || latest.id.client !== prior.id.client || latest.id.clock !== prior.id.clock) &&
            owners && owners.get(prior.id.client)?.id !== userId) throw new Error('Cannot remove someone else’s Contacts operation.');
          for (let item: Y.Item | null = latest; item; item = item.left) {
            if (item.id.clock < (clocks.get(item.id.client) ?? 0)) continue;
            // An already undone operation may arrive with its content GC'd.
            if (item.deleted && item.content instanceof Y.ContentDeleted) continue;
            const contents = item.content.getContent();
            const op = contents.length === 1 ? readOperation(contactsSchema, root, key, contents[0]) : null;
            if (!op) throw new Error('Invalid Contacts field operation.');
            if (prior && !prior.deleted && canonicalJson(prior.content.getContent()[0]) !== canonicalJson(contents[0])) {
              throw new Error('Contacts operations are immutable.');
            }
          }
        }
      }
    } finally { scratch.destroy(); }
  };
}
