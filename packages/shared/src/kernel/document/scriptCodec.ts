import type * as Y from 'yjs';
import type { ScriptDoc, ScriptMeta } from '../../model.js';
import { metadataPolicies, portableCodecs, tagResolvers } from '../../extensions/sharedModules.js';
import { cleanMeta as normalize, type MetadataFormatPolicy } from './cleanMeta.js';
import type { createYScriptCodec } from './yScriptCodec.js';

type TagCodec = Parameters<typeof createYScriptCodec>[2];
type ResolveTag = (tag: ReturnType<TagCodec['read']>[number], entries: readonly [string, unknown][]) => ReturnType<TagCodec['read']>[number];

let format: MetadataFormatPolicy;
let codec: ReturnType<typeof createYScriptCodec>;
let tags: TagCodec;

export function installScriptCodec(
  formatPolicy: MetadataFormatPolicy,
  createTags: (resolve: ResolveTag) => TagCodec,
  createCodec: typeof createYScriptCodec,
) {
  format = formatPolicy;
  tags = createTags((tag, entries) => tagResolvers().reduce((resolved, resolver) => resolver.resolve(resolved, entries), tag));
  codec = createCodec(cleanMeta, metadataPolicies, tags);
}

export function cleanMeta(raw: Record<string, unknown>, base: ScriptMeta) { return normalize(raw, base, format, portableCodecs()); }
export function readTags(doc: Y.Doc) { return tags.read(doc); }
export function readMeta(doc: Y.Doc) { return codec.readMeta(doc); }
export function writeMeta(doc: Y.Doc, patch: Partial<ScriptMeta>, origin?: unknown) { codec.writeMeta(doc, patch, origin); }
export function ydocToScript(doc: Y.Doc) { return codec.ydocToScript(doc); }
export function replaceScriptInYdoc(doc: Y.Doc, script: ScriptDoc, origin?: unknown) { codec.replaceScriptInYdoc(doc, script, origin); }
