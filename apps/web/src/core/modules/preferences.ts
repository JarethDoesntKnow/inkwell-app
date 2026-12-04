import { useStore } from '../../lib/store.js';
import { webModules } from './current.js';
import type { PreferenceValues } from './api.js';
export function getPreference<K extends keyof PreferenceValues>(id: K): PreferenceValues[K] {
 const spec = webModules().prefs.get(id);
 if (!spec) throw new Error(`Unknown preference ${id}`);
 return spec.parse(useStore.getState().prefs.extensions[id]?.value ?? spec.defaultValue);
}
export function setPreference<K extends keyof PreferenceValues>(id: K, value: PreferenceValues[K]) {
 const spec = webModules().prefs.get(id);
 if (!spec) throw new Error(`Unknown preference ${id}`);
 const state = useStore.getState();
 state.setPrefs({ extensions: { ...state.prefs.extensions, [id]: { version: spec.version, value: spec.parse(value) } } });
}
export function usePreference<K extends keyof PreferenceValues>(id: K): PreferenceValues[K] {
 const value = useStore(s => s.prefs.extensions[id]?.value);
 return (value ?? webModules().prefs.get(id)?.defaultValue) as PreferenceValues[K];
}
