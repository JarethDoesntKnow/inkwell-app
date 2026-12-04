import { modules } from './bootstrap/modules.js';
import { ModuleContext } from './core/modules/context.js';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App.js';

// Elements that act as buttons (role="button" on a div or span) behave like
// native buttons from the keyboard: Enter and Space activate them.
document.addEventListener('keydown', (e) => {
  if ((e.key !== 'Enter' && e.key !== ' ') || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  const t = e.target as HTMLElement | null;
  if (!t || t.getAttribute('role') !== 'button' || t instanceof HTMLButtonElement || t.isContentEditable) return;
  e.preventDefault();
  t.click();
});

// Pick up deployed PWA updates cleanly on mobile (where hard-refresh isn't easy):
// reload once when an already-active service worker is replaced by a newer deploy,
// and check for updates when returning to the tab.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  let lastCheck = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastCheck < 60_000) return;
    lastCheck = now;
    navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(<ModuleContext.Provider value={modules}><App /></ModuleContext.Provider>);
