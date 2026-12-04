import type { WebModuleAPI } from '../../core/modules/api.js';

export interface AppearancePreferences {
  theme: 'dark' | 'light' | 'system';
  accent: string;
  cssSnippet: string;
  paper: 'theme' | 'white';
  reducedMotion: 'system' | 'on' | 'off';
  uiFontSize: number;
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences extends AppearancePreferences {}
}

const defaults: AppearancePreferences = {
  theme: 'dark',
  accent: '#8b7cf6',
  cssSnippet: '',
  paper: 'theme',
  reducedMotion: 'system',
  uiFontSize: 14,
};

export function registerAppearancePreferences(api: WebModuleAPI) {
  for (const key of Object.keys(defaults) as (keyof AppearancePreferences)[]) {
    const defaultValue = defaults[key];
    api.prefs.add({
      id: `appearance.${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
      version: 1,
      flatKey: key,
      defaultValue,
      parse: (raw) => raw === undefined ? defaultValue : raw,
    });
  }
}
