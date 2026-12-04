import type { ScriptDoc } from '../../model.js';

// Import-time maps are advisory context. They are never written into the script document.
const mappings = new WeakMap<ScriptDoc, ReadonlyMap<string, string>>();
export function rememberLineMapping(script: ScriptDoc, map: ReadonlyMap<string, string>) {
  mappings.set(script, map);
}
export function sourceLineMapping(script: ScriptDoc) {
  return mappings.get(script);
}
