import { validateTextContribution } from '../../kernel/sync/productionText.js';
import { updateMayTouchRoots } from '../../kernel/sync/validation.js';
import * as Y from 'yjs';
import { allLines, ydocToScript } from '@inkwell/shared/kernel';
import {
  MAX_PRODUCTION_TEXT,
  isProductionTextPrefix,
  key,
  parseKey,
  parseProductionText,
  productionMaps,
  projectShots,
  readRegisters,
  shotSources,
  validField,
  type ProductionMap,
  type ProductionText,
  type Scalar,
  type ShotSources,
} from '@inkwell/shared/modules/shot-list';
import type { DocumentValidator, ServerServices } from '../../core/modules/api.js';

const shotTextKinds: readonly ProductionText[] = ['shotNotes', 'shotImageAlt'];
const ownsShotRoot = (root: string) =>
  productionMaps.includes(root as ProductionMap) || isProductionTextPrefix(root, shotTextKinds);

export function validateProductionTextRoots(
  scratch: Y.Doc,
  changedTopTypes: ReadonlySet<Y.AbstractType<unknown>>,
  previousClocks: ReadonlyMap<number, number>,
  kinds: readonly ProductionText[],
  db: ServerServices['db'],
  projectId: string,
  unavailableMessage: string,
): void {
  const checkedDocs = new Set<string>();
  for (const [rootName, rawType] of [...scratch.share]) {
    const rootType = rawType as Y.AbstractType<unknown>;
    if (!changedTopTypes.has(rootType)) continue;
    if (!isProductionTextPrefix(rootName, kinds)) continue;
    const parsed = parseProductionText(rootName);
    if (!parsed) throw new Error('Invalid production text key.');
    if (!checkedDocs.has(parsed.docId)) {
      if (!db.prepare("SELECT 1 FROM documents WHERE id = ? AND project_id = ? AND kind = 'script'").get(parsed.docId, projectId)) {
        throw new Error(unavailableMessage);
      }
      checkedDocs.add(parsed.docId);
    }
    let text: Y.Text;
    try {
      text = scratch.getText(rootName);
    } catch {
      throw new Error('Production text must contain plain text only.');
    }
    validateTextContribution(text, previousClocks, MAX_PRODUCTION_TEXT);
  }
}

function encodeStructs(structs: readonly Y.AbstractStruct[]): Uint8Array {
  const tmp = new Y.Doc({ gc: false });
  const byClient = new Map<number, Y.AbstractStruct[]>();
  for (const struct of structs) {
    let list = byClient.get(struct.id.client);
    if (!list) byClient.set(struct.id.client, list = []);
    list.push(struct);
  }
  for (const [client, list] of byClient) {
    list.sort((a, b) => a.id.clock - b.id.clock);
    const filled: Y.AbstractStruct[] = [];
    let expected = list[0].id.clock;
    for (const struct of list) {
      if (struct.id.clock > expected) {
        filled.push(new Y.Skip(Y.createID(client, expected), struct.id.clock - expected));
      }
      filled.push(struct);
      expected = Math.max(expected, struct.id.clock + struct.length);
    }
    tmp.store.clients.set(client, filled as (Y.GC | Y.Item)[]);
  }
  try {
    return Y.encodeStateAsUpdate(tmp);
  } finally {
    tmp.destroy();
  }
}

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

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

function lockedBindings(
  doc: Y.Doc,
  docId: string,
  source: ShotSources,
  isForeignLocked: (lineId: unknown) => boolean,
): Set<string> {
  const bindings = new Set<string>();
  const { shots } = projectShots(doc, docId, source);
  for (const shot of shots) {
    for (const ref of shot.refs) {
      if (isForeignLocked(ref.lineId)) {
        bindings.add(key([shot.id, ref.lineId, String(shot.incomplete)]));
      }
    }
  }
  return bindings;
}

function registersChanged(
  before: Map<ProductionMap, Map<string, Map<string, Scalar>>>,
  after: Map<ProductionMap, Map<string, Map<string, Scalar>>>,
): boolean {
  for (const mapName of productionMaps) {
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

export function guard({ db, readDoc }: ServerServices): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ name, userId, document, structs, update }) => {
    if (!updateMayTouchRoots(document, structs, ownsShotRoot)) return;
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

      const trackedMaps = new Map<unknown, ProductionMap>();
      for (const mapName of productionMaps) {
        trackedMaps.set(scratch.getMap(mapName), mapName);
      }

      const changedKeys = new Map<ProductionMap, Set<string>>();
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
        shotTextKinds,
        db,
        projectId,
        'Shot source script is unavailable.',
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
        const beforeRegs = readRegisters(beforeDoc, docId, productionMaps);
        const afterRegs = readRegisters(scratch, docId, productionMaps);

        // 1. Check whether any valid register entry was written or effective registers changed for docId.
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
          throw new Error('Shot source script is unavailable.');
        }

        // 2. Validate asset references (both newly written/changed entries and any changed winning assetId).
        for (const assetMap of ['shotImageFields', 'frameFields'] as const) {
          const keys = changedKeys.get(assetMap);
          if (keys) {
            const afterMap = scratch.getMap(assetMap);
            for (const entry of keys) {
              const parts = parseKey(entry, 4);
              if (!parts || parts[0] !== docId || parts[2] !== 'assetId') continue;
              const v = ownValue(afterMap.get(entry));
              if (typeof v === 'string' && validField(assetMap, 'assetId', v)) {
                if (!db.prepare('SELECT 1 FROM production_media WHERE id = ? AND project_id = ?').get(v, projectId)) {
                  throw new Error('Image is unavailable in this project.');
                }
              }
            }
          }
          const bAssets = beforeRegs.data.get(assetMap)!;
          const aAssets = afterRegs.data.get(assetMap)!;
          for (const [entityId, aFields] of aAssets) {
            const afterAsset = aFields.get('assetId');
            const beforeAsset = bAssets.get(entityId)?.get('assetId');
            if (typeof afterAsset === 'string' && afterAsset !== beforeAsset) {
              if (!db.prepare('SELECT 1 FROM production_media WHERE id = ? AND project_id = ?').get(afterAsset, projectId)) {
                throw new Error('Image is unavailable in this project.');
              }
            }
          }
        }

        // 3. Validate line locks whenever shotFields or shotRefFields were touched.
        if (!changedKeys.has('shotFields') && !changedKeys.has('shotRefFields')) continue;

        const scriptDoc = readDoc('doc:' + docId);
        let script;
        try {
          script = ydocToScript(scriptDoc);
        } finally {
          scriptDoc.destroy();
        }
        const locks = new Map<string, string | undefined>();
        let hasForeignLock = false;
        for (const line of allLines(script)) {
          locks.set(line.id, line.lockedBy);
          if (line.lockedBy && line.lockedBy !== userId) hasForeignLock = true;
        }
        if (!hasForeignLock) continue;

        const isForeignLocked = (lineId: unknown): boolean => {
          if (typeof lineId !== 'string') return false;
          const lock = locks.get(lineId);
          return !!lock && lock !== userId;
        };

        // 3a. Any changed shotRefFields entry directly referencing a foreign-locked lineId.
        const refKeys = changedKeys.get('shotRefFields');
        if (refKeys) {
          const afterRefMap = scratch.getMap('shotRefFields');
          for (const entry of refKeys) {
            const parts = parseKey(entry, 4);
            if (!parts || parts[0] !== docId || parts[2] !== 'lineId') continue;
            const v = ownValue(afterRefMap.get(entry));
            if (validField('shotRefFields', 'lineId', v) && isForeignLocked(v)) {
              throw new Error('A shot source line is locked.');
            }
          }
        }

        // 3b. Any shotRefFields register whose lineId (before or after) is foreign-locked must not change.
        const beforeRefs = beforeRegs.data.get('shotRefFields')!;
        const afterRefs = afterRegs.data.get('shotRefFields')!;
        const allRefIds = new Set([...beforeRefs.keys(), ...afterRefs.keys()]);
        for (const refId of allRefIds) {
          const b = beforeRefs.get(refId);
          const a = afterRefs.get(refId);
          if (isForeignLocked(b?.get('lineId')) || isForeignLocked(a?.get('lineId'))) {
            if (!sameFields(b, a)) {
              throw new Error('A shot source line is locked.');
            }
          }
        }

        // 3c. Projected (shot, line) bindings on foreign-locked lines must be identical before and after.
        const source = shotSources(script);
        const beforeLocked = lockedBindings(beforeDoc, docId, source, isForeignLocked);
        const afterLocked = lockedBindings(scratch, docId, source, isForeignLocked);
        if (!sameSet(beforeLocked, afterLocked)) {
          throw new Error('A shot source line is locked.');
        }
      }
    } finally {
      scratch.destroy();
      beforeDoc?.destroy();
    }
  };
}
