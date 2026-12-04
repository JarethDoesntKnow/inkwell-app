import type { FlatPreferences, WebModuleAPI } from './api.js';

export function registerFlatPreferences(api: WebModuleAPI, moduleId: string, defaults: Partial<FlatPreferences>) {
  for (const [key, defaultValue] of Object.entries(defaults)) {
    api.prefs.add({
      id: `${moduleId}.${key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())}`,
      flatKey: key as keyof FlatPreferences,
      version: 1,
      defaultValue,
      parse: value => value === undefined ? defaultValue : value,
    });
  }
}
