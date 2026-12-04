import { HTTPException } from 'hono/http-exception';
import { carriedAssets, CARRIED_ASSETS_ALIAS, mapCarriedAssets, type PortableValues, type ScriptDoc } from '@inkwell/shared/kernel';
import { serverModules } from './current.js';
import type { PreparedAssets } from './dataContracts.js';

const metaKey = CARRIED_ASSETS_ALIAS.metaKey;

export function embedPortableAssets(projectId: string, script: ScriptDoc) {
  const groups = carriedAssets(script.meta.extensions?.modules ?? {});
  if (!groups.size) return script;
  const stores = serverModules()?.portableAssets;
  const manifest: Record<string, unknown> = {};
  for (const [id, ids] of groups) {
    const store = stores?.get(id);
    if (!store) throw new HTTPException(422, { message: 'A required export contributor is unavailable.' });
    manifest[id] = store.collect(projectId, ids);
  }
  return { ...script, meta: { ...script.meta, [metaKey]: manifest } };
}

export async function planPortableAssets(projectId: string, script: ScriptDoc, values: PortableValues) {
  const raw = script.meta[metaKey];
  delete script.meta[metaKey];
  const groups = carriedAssets(values);
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (raw !== undefined && (!data || Object.keys(data).some(key => !groups.has(key)))) {
    throw new HTTPException(422, { message: 'The file has unsupported or unreferenced assets.' });
  }
  const stages: PreparedAssets[] = [];
  const mapping = new Map<string, ReadonlyMap<string, string>>();
  for (const [id, ids] of groups) {
    const store = serverModules()?.portableAssets.get(id);
    if (!store) throw new HTTPException(422, { message: 'A required import contributor is unavailable.' });
    const stage = await store.prepare(projectId, ids, data?.[id]);
    stages.push(stage);
    mapping.set(id, stage.ids);
  }
  return {
    values: mapCarriedAssets(values, mapping),
    store() { for (const stage of stages) stage.store(); },
    cleanup() { for (const stage of stages.reverse()) stage.cleanup(); },
    present: stages.length > 0,
  };
}
