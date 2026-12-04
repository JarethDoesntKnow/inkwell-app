import * as Y from 'yjs';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from 'y-prosemirror';
import { type ScriptDoc, type ScriptMeta, type TagDef, emptyDoc } from '../../model.js';
import { blocksToPmJson, pmJsonToBlocks, screenplaySchema, type PMJSON } from '../../pm.js';

import { FRAGMENT } from './keys.js';

import type { MetadataPolicy } from '../../extensions/index.js';
import { toYValue } from './yValue.js';

interface ScriptTagCodec {
  field: 'tags';
  ownsKey(key: string): boolean;
  read(doc: Y.Doc): TagDef[];
  write(meta: Y.Map<unknown>, tags: TagDef[]): void;
}

export function createYScriptCodec(
  cleanMeta: (raw: Record<string, unknown>, base: ScriptMeta) => ScriptMeta,
  metadataPolicies: () => readonly MetadataPolicy[],
  tags: ScriptTagCodec,
) {
  /**
   * The script's settings. Anyone editing the script can write any value into
   * the shared meta, so every setting is checked here (the same checks as on
   * import): readers always get the types they expect, never a crash.
   */
  function readMeta(ydoc: Y.Doc): ScriptMeta {
    const m = ydoc.getMap<unknown>('meta');
    const raw: Record<string, unknown> = {};
    m.forEach((v, k) => {
      if (!tags.ownsKey(k) && !metadataPolicies().some(policy => policy.retainedPrefixes.some(prefix => k.startsWith(prefix)))) raw[k] = v;
    });
    const meta = cleanMeta(raw, emptyDoc().meta);
    meta.tags = tags.read(ydoc);
    return meta;
  }

  function writeMeta(ydoc: Y.Doc, patch: Partial<ScriptMeta>, origin?: unknown) {
    const m = ydoc.getMap<unknown>('meta');
    ydoc.transact(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (k === tags.field) tags.write(m, Array.isArray(v) ? (v as TagDef[]) : []);
        else if (v === undefined) m.delete(k);
        else m.set(k, toYValue(v));
      }
    }, origin);
  }

  function ydocToScript(ydoc: Y.Doc): ScriptDoc {
    const frag = ydoc.getXmlFragment(FRAGMENT);
    const json = yXmlFragmentToProsemirrorJSON(frag) as PMJSON;
    return { meta: readMeta(ydoc), blocks: pmJsonToBlocks(json) };
  }

  /** Replace the whole screenplay content (used by import, restore and translation). */
  function replaceScriptInYdoc(ydoc: Y.Doc, doc: ScriptDoc, origin?: unknown) {
    const frag = ydoc.getXmlFragment(FRAGMENT);
    ydoc.transact(() => {
      if (frag.length) frag.delete(0, frag.length);
      prosemirrorJSONToYXmlFragment(screenplaySchema, blocksToPmJson(doc.blocks), frag);
      const m = ydoc.getMap<unknown>('meta');
      const keys = new Set(Object.keys(doc.meta).filter((k) => !['extensions', ...metadataPolicies().flatMap(c => c.carried)].includes(k) && k !== tags.field));
      m.forEach((_, k) => {
        if (!keys.has(k) && !tags.ownsKey(k) && !metadataPolicies().some(policy => policy.retainedPrefixes.some(prefix => k.startsWith(prefix)))) m.delete(k);
      });
      // the carried breakdown belongs in the project document, never in the script
      for (const [k, v] of Object.entries(doc.meta)) if (v !== undefined && !['extensions', ...metadataPolicies().flatMap(c => c.carried)].includes(k) && k !== tags.field) m.set(k, toYValue(v));
      tags.write(m, doc.meta.tags || []);
    }, origin);
  }

  return { readMeta, writeMeta, ydocToScript, replaceScriptInYdoc };
}
