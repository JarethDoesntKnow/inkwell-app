import { encodeStructs, updateMayTouchRoots } from '../../kernel/sync/validation.js';
import * as Y from 'yjs';
import {
  isProductionTextPrefix, parseKey, readFieldEnvelope, readRegisters, validField, type ProductionMap, type ProductionText, type Scalar,
} from '@inkwell/shared/modules/shot-list';
import { storyboardMaps } from '@inkwell/shared/modules/storyboard';
import type { DocumentValidator, ServerServices } from '../../core/modules/api.js';
import { validateProductionTextRoots } from '../shot-list/index.js';

const guardMaps: readonly ProductionMap[] = ['shotFields', ...storyboardMaps];
const storyboardTextKinds: readonly ProductionText[] = ['frameCaption', 'frameAlt'];
const ownsStoryboardRoot = (root: string) =>
  storyboardMaps.includes(root as typeof storyboardMaps[number]) || isProductionTextPrefix(root, storyboardTextKinds);

function ownValue(raw: unknown): unknown {
  return raw && typeof raw === 'object' ? Object.getOwnPropertyDescriptor(raw, 'v')?.value : undefined;
}

function sameFields(a: Map<string, Scalar> | undefined, b: Map<string, Scalar> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k) || b.get(k) !== v) return false;
  }
  return true;
}

function registersChanged(
  before: Map<ProductionMap, Map<string, Map<string, Scalar>>>,
  after: Map<ProductionMap, Map<string, Map<string, Scalar>>>,
): boolean {
  for (const mapName of storyboardMaps) {
    const bMap = before.get(mapName);
    const aMap = after.get(mapName);
    if ((bMap?.size ?? 0) !== (aMap?.size ?? 0)) return true;
    if (!bMap || !aMap) continue;
    for (const [id, aFields] of aMap) {
      if (!sameFields(bMap.get(id), aFields)) return true;
    }
  }
  return false;
}

export function guard({ db }: ServerServices): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ name, document, structs, update }) => {
    if (!updateMayTouchRoots(document, structs, ownsStoryboardRoot)) return;
    const projectId = name.slice('project:'.length);
    const incoming = update ?? encodeStructs(structs);
    const baseState = Y.encodeStateAsUpdate(document);

    const scratch = new Y.Doc({ gc: document.gc });
    let beforeDoc: Y.Doc | null = null;
    try {
      Y.applyUpdate(scratch, baseState);
      if (document.store.pendingStructs?.update) {
        Y.applyUpdateV2(scratch, document.store.pendingStructs.update);
      }
      if (document.store.pendingDs) {
        Y.applyUpdateV2(scratch, document.store.pendingDs);
      }

      const trackedMaps = new Map<unknown, typeof storyboardMaps[number]>();
      for (const mapName of storyboardMaps) {
        trackedMaps.set(scratch.getMap(mapName), mapName);
      }

      const changedKeys = new Map<typeof storyboardMaps[number], Set<string>>();
      const changedTopTypes = new Set<Y.AbstractType<unknown>>();
      scratch.on('afterTransaction', (tr: Y.Transaction) => {
        for (const [type, keys] of tr.changed) {
          let top = type as Y.AbstractType<unknown>;
          while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
          changedTopTypes.add(top);
          const mapName = trackedMaps.get(type);
          if (!mapName) continue;
          let set = changedKeys.get(mapName);
          if (!set) changedKeys.set(mapName, set = new Set());
          for (const k of keys) {
            if (typeof k === 'string') set.add(k);
          }
        }
      });

      const previousClocks = Y.decodeStateVector(Y.encodeStateVector(scratch));
      try {
        Y.applyUpdate(scratch, incoming);
      } catch {
        throw new Error('Incomplete collaborative update.');
      }

      if (scratch.store.pendingStructs || scratch.store.pendingDs) {
        throw new Error('Incomplete collaborative update.');
      }

      validateProductionTextRoots(
        scratch,
        changedTopTypes,
        previousClocks,
        storyboardTextKinds,
        db,
        projectId,
        'Storyboard source script is unavailable.',
      );

      if (changedKeys.size === 0) return;

      const touchedDocs = new Set<string>();
      for (const keys of changedKeys.values()) {
        for (const entry of keys) {
          const parts = parseKey(entry, 4);
          if (parts) touchedDocs.add(parts[0]);
        }
      }
      if (touchedDocs.size === 0) return;

      beforeDoc = new Y.Doc({ gc: document.gc });
      Y.applyUpdate(beforeDoc, baseState);

      for (const docId of touchedDocs) {
        const beforeRegs = readRegisters(beforeDoc, docId, guardMaps);
        const afterRegs = readRegisters(scratch, docId, guardMaps);

        // 1. Check whether any valid storyboard/frame register entry was written or effective registers changed.
        let wroteValidField = registersChanged(beforeRegs.data, afterRegs.data);
        if (!wroteValidField) {
          for (const [mapName, keys] of changedKeys) {
            const afterMap = scratch.getMap(mapName);
            for (const entry of keys) {
              const parts = parseKey(entry, 4);
              if (!parts || parts[0] !== docId) continue;
              const v = ownValue(afterMap.get(entry));
              if (validField(mapName, parts[2], v)) {
                wroteValidField = true;
                break;
              }
            }
            if (wroteValidField) break;
          }
        }
        if (!wroteValidField) continue;

        if (!db.prepare("SELECT 1 FROM documents WHERE id = ? AND project_id = ? AND kind = 'script'").get(docId, projectId)) {
          throw new Error('Storyboard source script is unavailable.');
        }

        const frameKeys = changedKeys.get('frameFields');
        const beforeFrames = beforeRegs.data.get('frameFields')!;
        const afterFrames = afterRegs.data.get('frameFields')!;
        const afterShots = afterRegs.data.get('shotFields')!;
        // A retired shot still belongs to this script. Its offline frames go to Recovery.
        const knownShots = new Set<string>();
        const currentShotFields = scratch.getMap('shotFields');
        for (const [entry, item] of beforeDoc.getMap('shotFields')._map) {
          const previous = beforeDoc.getMap('shotFields').get(entry);
          const parts = parseKey(entry, 4);
          if (parts?.[0] === docId && parts[2] === 'exists' && (item.deleted || (readFieldEnvelope(previous, 'shotFields', 'exists')?.v === true &&
              readFieldEnvelope(currentShotFields.get(entry), 'shotFields', 'exists')?.v === true))) knownShots.add(parts[1]);
        }
        const shotExists = (shotId: string) => knownShots.has(shotId) || afterShots.get(shotId)?.get('exists') === true;

        // 2. Validate assetId and shotId references (both changed entries and resulting winning fields).
        if (frameKeys) {
          const afterMap = scratch.getMap('frameFields');
          for (const entry of frameKeys) {
            const parts = parseKey(entry, 4);
            if (!parts || parts[0] !== docId) continue;
            const v = ownValue(afterMap.get(entry));
            if (parts[2] === 'assetId' && typeof v === 'string' && validField('frameFields', 'assetId', v)) {
              if (!db.prepare('SELECT 1 FROM production_media WHERE id = ? AND project_id = ?').get(v, projectId)) {
                throw new Error('Image is unavailable in this project.');
              }
            }
            if (parts[2] === 'shotId' && typeof v === 'string' && validField('frameFields', 'shotId', v)) {
              if (!shotExists(v)) {
                throw new Error('Frame shot is unavailable in this script.');
              }
            }
          }
        }

        for (const [frameId, aFields] of afterFrames) {
          const bFields = beforeFrames.get(frameId);
          const afterAsset = aFields.get('assetId');
          const beforeAsset = bFields?.get('assetId');
          if (typeof afterAsset === 'string' && afterAsset !== beforeAsset) {
            if (!db.prepare('SELECT 1 FROM production_media WHERE id = ? AND project_id = ?').get(afterAsset, projectId)) {
              throw new Error('Image is unavailable in this project.');
            }
          }
          const afterShot = aFields.get('shotId');
          const beforeShot = bFields?.get('shotId');
          if (typeof afterShot === 'string' && (!bFields || afterShot !== beforeShot)) {
            if (!shotExists(afterShot)) {
              throw new Error('Frame shot is unavailable in this script.');
            }
          }
        }
      }
    } finally {
      scratch.destroy();
      beforeDoc?.destroy();
    }
  };
}
