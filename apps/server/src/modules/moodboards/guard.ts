import * as Y from 'yjs';
import { canonicalJson, decodeTuple, productionLimits, readOperation } from '@inkwell/shared/kernel';
import { moodMaps, moodSchema, parseMoodText, readMoodRegisters,
  type MoodMap } from '@inkwell/shared/modules/moodboards';
import { hasProjectMedia } from '../production-media/index.js';
import type { DocumentValidator, ServerServices } from '../../core/modules/api.js';
import { validateTextContribution } from '../../kernel/sync/productionText.js';
import { encodeStructs, updateMayTouchRoots } from '../../kernel/sync/validation.js';

export const isMoodText = (root: string) => parseMoodText(root) !== null;

const ownsRoot = (root: string) => moodMaps.includes(root as MoodMap) || root.startsWith('pptext:["moodboards",');

export function moodGuard(services: ServerServices, project = true): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ document, structs, update, owners, userId, name }) => {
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
      if (!project) throw new Error('Mood Boards records belong to the project document.');
      if (scratch.store.pendingStructs || scratch.store.pendingDs) throw new Error('Incomplete Mood Boards update.');
      if (readMoodRegisters(scratch).blocked) throw new Error('Mood Boards storage limit reached.');
      for (const root of changed) {
        if (root.startsWith('pptext:["moodboards",')) {
          if (!isMoodText(root)) throw new Error('Invalid Mood Boards text address.');
          validateTextContribution(scratch.getText(root), clocks, productionLimits.storedNote);
        }
        const map = root as MoodMap;
        if (!moodMaps.includes(map)) continue;
        const values = scratch.getMap(root);
        if (values._start) throw new Error('Mood Boards maps accept field operations only.');
        const before = document.share.get(root);
        for (const [key, latest] of values._map) {
          const prior = before?._map.get(key);
          if (prior && !prior.deleted && (latest.deleted || latest.id.client !== prior.id.client || latest.id.clock !== prior.id.clock) &&
            owners && owners.get(prior.id.client)?.id !== userId) throw new Error('Cannot remove someone else’s Mood Boards operation.');
          for (let item: Y.Item | null = latest; item; item = item.left) {
            if (item.id.clock < (clocks.get(item.id.client) ?? 0)) continue;
            // An already undone operation may arrive with its content GC'd.
            if (item.deleted && item.content instanceof Y.ContentDeleted) continue;
            const contents = item.content.getContent();
            const op = contents.length === 1 ? readOperation(moodSchema, root, key, contents[0]) : null;
            if (!op) throw new Error('Invalid Mood Boards field operation.');
            const asset = op.version.v;
            if (map === 'mbCards' && decodeTuple(key, 3)?.[1] === 'assetId' && typeof asset === 'string' &&
              (!prior || prior.deleted) && !hasProjectMedia(services.db, name.slice('project:'.length), asset)) {
              // Replaying a tombstone or undo with a missing archived image can only use a previously seen value.
              const previous = prior?.content.getContent()[0];
              if (!previous || canonicalJson(previous) !== canonicalJson(contents[0])) {
                throw new Error('Image is unavailable in this project.');
              }
            }
            if (prior && !prior.deleted && canonicalJson(prior.content.getContent()[0]) !== canonicalJson(contents[0])) {
              throw new Error('Mood Boards operations are immutable.');
            }
          }
        }
      }
    } finally { scratch.destroy(); }
  };
}
