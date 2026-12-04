import * as Y from 'yjs';
import type { Contribution, Registry } from '@inkwell/shared/extensions';
import type { Doc, AbstractStruct } from 'yjs';

export type DocKind = 'script' | 'notes' | 'mindmap' | 'comments' | 'chat' | 'project';
export interface DocumentValidator extends Contribution {
  kind: DocKind;
  isTextRoot?(name: string): boolean;
  maxTextLength?: number;
  repair?(doc: Doc, changedRoots?: ReadonlySet<string>): void;
  beforeUpdate?(ctx: {
    name: string;
    document: Doc;
    userId: string;
    structs: readonly AbstractStruct[];
    update?: Uint8Array;
    owners?: ReadonlyMap<number, { id: string; name: string }>;
  }): void;
}

/**
 * Reject any incoming Yjs update that would leave pending structs or delete sets
 * on `document` (missing causal dependencies). Fast-paths contiguous updates whose
 * references are already integrated; falls back to a scratch clone for chains,
 * nested types, or potentially incomplete updates.
 */
export function assertCompleteUpdate(document: Y.Doc, payload: Uint8Array): void {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(payload);
  } catch {
    throw new Error('Incomplete collaborative update.');
  }
  const state = Y.decodeStateVector(Y.encodeStateVector(document));
  let needsScratch = Boolean(document.store.pendingStructs || document.store.pendingDs);

  if (!needsScratch) {
    const endClock = new Map<number, number>(state);
    for (const struct of decoded.structs) {
      if (struct instanceof Y.Skip) {
        needsScratch = true;
        break;
      }
      const c = struct.id.client;
      const cur = endClock.get(c) ?? 0;
      if (struct.id.clock > cur) {
        needsScratch = true;
        break;
      }
      if (struct.id.clock + struct.length > cur) {
        endClock.set(c, struct.id.clock + struct.length);
      }
      if (struct instanceof Y.Item) {
        const refs = [struct.origin, struct.rightOrigin, struct.parent instanceof Y.ID ? struct.parent : null];
        for (const ref of refs) {
          if (ref && ref.clock >= (state.get(ref.client) ?? 0)) {
            needsScratch = true;
            break;
          }
        }
        if (needsScratch) break;
      }
    }
    if (!needsScratch) {
      for (const [client, items] of decoded.ds.clients) {
        const limit = endClock.get(client) ?? 0;
        for (const item of items) {
          if (item.clock + item.len > limit) {
            needsScratch = true;
            break;
          }
        }
        if (needsScratch) break;
      }
    }
  }

  if (!needsScratch) return;

  const scratch = new Y.Doc({ gc: document.gc });
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(document));
    if (document.store.pendingStructs?.update) Y.applyUpdateV2(scratch, document.store.pendingStructs.update);
    if (document.store.pendingDs) Y.applyUpdateV2(scratch, document.store.pendingDs);
    try {
      Y.applyUpdate(scratch, payload);
    } catch {
      throw new Error('Incomplete collaborative update.');
    }
    if (scratch.store.pendingStructs || scratch.store.pendingDs) {
      throw new Error('Incomplete collaborative update.');
    }
  } finally {
    scratch.destroy();
  }
}

/**
 * Return false only when an incoming update provably cannot touch any root
 * matching `ownsRoot` and leaves no pending structs or delete sets on `document`.
 * Module `beforeUpdate` guards use this to avoid cloning the full Y.Doc on
 * unrelated updates (e.g., Breakdown floods).
 */
export function updateMayTouchRoots(
  document: Y.Doc,
  structs: readonly Y.AbstractStruct[],
  ownsRoot: (root: string) => boolean,
): boolean {
  if (document.store.pendingStructs || document.store.pendingDs) return true;
  for (const key of document.share.keys()) {
    if (ownsRoot(key)) return true;
  }
  if (structs.length === 0) return true;
  for (const struct of structs) {
    if (!(struct instanceof Y.Item) || typeof struct.parent !== 'string' || ownsRoot(struct.parent)) return true;
  }
  return false;
}

let current: (() => Registry<DocumentValidator>) | undefined;
export function installDocumentValidators(load: () => Registry<DocumentValidator>) { current = load; }
export function documentValidators() { return current?.(); }

export function encodeStructs(structs: readonly Y.AbstractStruct[]): Uint8Array {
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
