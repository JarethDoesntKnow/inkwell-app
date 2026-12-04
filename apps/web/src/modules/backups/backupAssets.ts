import { CARRIED_ASSETS_ALIAS, carriedAssets, extractCarried, type ScriptDoc } from '@inkwell/shared/kernel';

const key = CARRIED_ASSETS_ALIAS.metaKey;
type Bundle = { version: number; assets: { id: string; data: string }[] };

export async function captureBackupAssets(docId: string, script: ScriptDoc, last?: ScriptDoc) {
  const requirements = carriedAssets(extractCarried({ ...script, meta: { ...script.meta } }));
  if (!requirements.size) return script;
  function match(from: ScriptDoc | undefined) {
    const raw = from?.meta[key];
    if (!raw || typeof raw !== 'object') return null;
    const result: Record<string, Bundle> = {};
    for (const [id, assets] of requirements) {
      const store = Object.getOwnPropertyDescriptor(raw, id)?.value as Bundle | undefined;
      if (!store || store.version !== 1 || !Array.isArray(store.assets)) return null;
      const found = store.assets.filter(item => assets.has(item.id) && typeof item.data === 'string');
      if (new Set(found.map(item => item.id)).size !== assets.size) return null;
      result[id] = { ...store, assets: found };
    }
    return { ...script, meta: { ...script.meta, [key]: result } };
  }
  const cached = match(last);
  if (cached) return cached;
  if (!navigator.onLine) return null;
  const response = await fetch('/api/docs/' + encodeURIComponent(docId) + '/export/json', {
    cache: 'no-store', signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const exported = await response.json().catch(() => null);
  return match(exported?.document ?? exported?.doc ?? exported?.script ?? exported);
}
