import { buttonOn, readableOn } from '../../lib/contrast.js';
import type { AppearancePreferences } from './preferences.js';

export function applyAppearance(prefs: AppearancePreferences, systemDark: boolean) {
  const theme = prefs.theme === 'system' ? (systemDark ? 'dark' : 'light') : prefs.theme;
  document.documentElement.dataset.theme = theme;
  // keep the chosen accent AA-readable as text on every surface, and as a button behind white text
  const surfaces = theme === 'dark' ? ['#1e1e1e', '#262626', '#303030', '#383838'] : ['#ffffff', '#f5f5f5', '#e8e8e8', '#dedede'];
  document.documentElement.style.setProperty('--accent', readableOn(prefs.accent, surfaces));
  document.documentElement.style.setProperty('--accent-strong', buttonOn(prefs.accent));
  document.documentElement.style.setProperty('--ui-size', `${prefs.uiFontSize || 14}px`);
  document.documentElement.classList.toggle('reduce-motion', prefs.reducedMotion === 'on');
  let el = document.getElementById('user-css') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'user-css';
    document.head.appendChild(el);
  }
  el.textContent = prefs.cssSnippet || '';
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'dark' ? '#1e1e1e' : '#ffffff');
}
