import { ScriptEditor } from './bootstrap/ScriptEditor.js';
import { ScriptEditorContext } from './kernel/editor/ScriptEditorContext.js';
import { mergePreferences } from './core/modules/persistence.js';
import { AppPageHost } from './core/modules/hosts.js';
import { modules } from './bootstrap/modules.js';
import { useEffect, useState } from 'react';
import { useStore, DEFAULT_PREFS } from './lib/store.js';
import { api, cachedApi } from './lib/api.js';
import { setCollabUser } from './kernel/sync/connections.js';
import { AuthScreen } from './kernel/auth/AuthScreen.js';
import { AppShell } from './shell/AppShell.js';
import { useMediaQuery } from './lib/hooks.js';
import { Tooltips } from './shell/Tooltips.js';
import { applyAppearance } from './modules/appearance/index.js';

export default function MainApp({ path }: { path: string }) {
  const me = useStore((s) => s.me);
  const prefs = useStore((s) => s.prefs);
  const [boot, setBoot] = useState<'loading' | 'setup' | 'auth' | 'ready'>('loading');
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');

  useEffect(() => {
    if (import.meta.env.PROD) void import('virtual:pwa-register').then(({ registerSW }) => registerSW());
    (async () => {
      try {
        const setup = await api<{ needsSetup: boolean }>('setup');
        if (setup.needsSetup) return setBoot('setup');
      } catch {
        /* offline: fall through to cached user */
      }
      try {
        const r = await cachedApi<{ user: typeof me; prefs?: Record<string, unknown>; integrations: never }>('/api/me');
        if (!r.user) return setBoot('auth');
        useStore.setState({ me: r.user, integrations: r.integrations, prefs: { ...DEFAULT_PREFS, ...useStore.getState().prefs, ...mergePreferences(modules, useStore.getState().prefs as unknown as Record<string, unknown>, r.prefs || {}) } as never });
        setCollabUser(r.user);
        setBoot('ready');
      } catch {
        setBoot('auth');
      }
    })();
  }, []);

  useEffect(() => {
    const on = () => useStore.setState({ online: navigator.onLine });
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);

  useEffect(() => {
    applyAppearance(prefs, systemDark);
  }, [prefs.theme, prefs.accent, prefs.cssSnippet, prefs.reducedMotion, prefs.uiFontSize, systemDark]);

  if (boot === 'loading') return <div className="auth"><div className="muted">Loading Inkwell…</div></div>;
  if (boot === 'setup') return <AuthScreen mode="setup" onDone={() => location.assign('/')} />;
  const loggedIn = boot === 'ready' && !!me;
  for (const spec of modules.appPages.list()) {
    if (!loggedIn && !spec.allowGuest) continue;
    const payload = spec.match(path);
    if (payload !== null) return <><AppPageHost spec={spec} payload={payload} loggedIn={!!me} />{loggedIn && !spec.allowGuest && <Tooltips />}</>;
  }
  if (!loggedIn) return <AuthScreen mode={path.startsWith('/signup') ? 'signup' : 'login'} onDone={() => location.assign(new URLSearchParams(location.search).get('next') || '/')} />;
  return <ScriptEditorContext.Provider value={ScriptEditor}><AppShell path={path} /><Tooltips /></ScriptEditorContext.Provider>;
}
