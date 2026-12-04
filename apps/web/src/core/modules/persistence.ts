import type { FlatPreferences, ViewSpec, WebRegistries } from './api.js';
export type ExtensionPreferences = Record<string, { version: number; value: unknown }>;
export function flatPreferenceDefaults(registries: WebRegistries): FlatPreferences {
  return Object.fromEntries(registries.prefs.list().flatMap(spec =>
    spec.flatKey ? [[spec.flatKey, spec.defaultValue]] : [],
  )) as unknown as FlatPreferences;
}

export function migratePreferences(registries: WebRegistries, raw: Record<string, unknown>) {
 const extensions = { ...(raw.extensions as ExtensionPreferences || {}) };
 const next: Record<string, unknown> = { ...raw, extensions };
 for (const spec of registries.prefs.list()) {
   if (spec.flatKey) {
     next[spec.flatKey] = spec.parse(raw[spec.flatKey]);
     continue;
   }
   const stored = extensions[spec.id];
   const legacy = spec.legacyKey ? raw[spec.legacyKey] : undefined;
   try { extensions[spec.id] = { version: spec.version, value: spec.parse(stored?.version === spec.version ? stored.value : legacy ?? spec.defaultValue) }; }
   catch { extensions[spec.id] = { version: spec.version, value: spec.defaultValue }; }
   if (spec.legacyKey) delete next[spec.legacyKey];
 }
 return next as Record<string, unknown> & { extensions: ExtensionPreferences };
}
export function savedViewPayload(spec: ViewSpec<unknown>, tab: { payload?: unknown; version?: unknown; docId?: string; ref?: string }) {
 const version = tab.version ?? 0;
 try {
   if (version !== 0 && version !== spec.version) throw new Error('Unsupported saved view version');
   return spec.parse(tab.payload ?? tab, version);
 } catch {
   return spec.defaultPayload({
     docId: typeof tab.docId === 'string' ? tab.docId : undefined,
     ref: typeof tab.ref === 'string' ? tab.ref : undefined,
   });
 }
}
export function migrateTab(registries: WebRegistries, raw: Record<string, unknown>) {
 const spec = registries.views.list().find(v => v.id === raw.kind || v.aliases?.includes(String(raw.kind)));
 if (!spec) return raw;
 return { ...raw, version: spec.version, payload: savedViewPayload(spec, raw) };
}

export function mergePreferences(registries: WebRegistries, local: Record<string, unknown>, remote: Record<string, unknown>) {
 const extensions = { ...(local.extensions as ExtensionPreferences || {}), ...(remote.extensions as ExtensionPreferences || {}) };
 for (const spec of registries.prefs.list()) {
   if (spec.legacyKey && Object.hasOwn(remote, spec.legacyKey) && !(remote.extensions as ExtensionPreferences)?.[spec.id]) delete extensions[spec.id];
 }
 return migratePreferences(registries, { ...local, ...remote, extensions });
}
