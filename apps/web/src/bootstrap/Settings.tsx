import { useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { useStore, type Prefs } from '../lib/store.js';
import { api } from '../lib/api.js';
import { buildCommands, displayKey, effectiveHotkey, eventToKey, hotkeyRecording } from '../lib/commands.js';
import { ModalFrame } from '../kernel/ui/ModalFrame.js';
import { LazyBoundary } from '../core/modules/hosts.js';
import { Setting } from '../kernel/ui/Setting.js';
import { loadSpellSettings } from '../modules/spellcheck/index.js';
import { ServerSettings } from './ServerSettings.js';
import { loadAppearanceSettings } from '../modules/appearance/index.js';

const appearanceSpec = { load: loadAppearanceSettings };
const spellSettingsSpec = { load: loadSpellSettings };

const SECTIONS = [
  { group: 'Options', items: [['appearance', 'Appearance'], ['editor', 'Editor'], ['hotkeys', 'Hotkeys'], ['account', 'Account']] },
  { group: 'Server', items: [['server', 'Integrations & backups']] },
  { group: 'Help', items: [['about', 'About']] },
] as const;

function Toggle({ k }: { k: keyof Prefs }) {
  const v = useStore((s) => s.prefs[k]) as boolean;
  return <input type="checkbox" className="toggle" checked={!!v} aria-label={String(k)} onChange={(e) => useStore.getState().setPrefs({ [k]: e.target.checked } as Partial<Prefs>)} />;
}

export function SettingsModal({ onClose, section }: { onClose: () => void; section?: string }) {
  const me = useStore((s) => s.me)!;
  const [sec, setSec] = useState(section || 'appearance');
  return (
    <ModalFrame onClose={onClose} className="xwide" labelledBy="settings-title">
      <div className="settings" style={{ height: '100%', width: '100%' }}>
        <nav className="settings-nav" aria-label="Settings categories">
          {SECTIONS.map((g) =>
            g.group === 'Server' && !me.isAdmin ? null : (
              <div key={g.group}>
                <div className="nav-group">{g.group}</div>
                {g.items.map(([id, label]) => (
                  <button key={id} className={sec === id ? 'active' : ''} aria-current={sec === id} onClick={() => setSec(id)}>
                    {label}
                  </button>
                ))}
              </div>
            ),
          )}
        </nav>
        <div className="settings-main">
          <div className="row" style={{ marginBottom: 4 }}>
            <h2 id="settings-title" className="grow">
              {(SECTIONS.flatMap((g) => [...g.items]) as unknown as [string, string][]).find((i) => i[0] === sec)?.[1]}
            </h2>
            <button className="icon-btn" aria-label="Close settings" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
          {sec === 'appearance' && <LazyBoundary spec={appearanceSpec} quiet />}
          {sec === 'editor' && <EditorSettings />}
          {sec === 'hotkeys' && <Hotkeys />}
          {sec === 'account' && <Account />}
          {sec === 'server' && me.isAdmin && <ServerSettings />}
          {sec === 'about' && <About />}
        </div>
      </div>
    </ModalFrame>
  );
}

function EditorSettings() {
  const prefs = useStore((s) => s.prefs);
  const set = useStore((s) => s.setPrefs);
  return (
    <>
      <Setting name="Page view" desc="Show exact page breaks, page numbers, (MORE)/(CONT'D) and revision headers while you write.">
        <Toggle k="pageView" />
      </Setting>
      <Setting name="Zoom">
        <input type="range" min={0.5} max={2} step={0.1} value={prefs.zoom} onChange={(e) => set({ zoom: Number(e.target.value) })} aria-label="Zoom" /> {Math.round(prefs.zoom * 100)}%
      </Setting>
      <Setting name="Margin ruler" desc="Drag to change margins of the current line; hold Shift to change every line of that type.">
        <Toggle k="showRuler" />
      </Setting>
      <Setting name="Typewriter mode" desc="Keep the line you're writing in the middle of the screen.">
        <Toggle k="typewriter" />
      </Setting>
      <Setting name="Focus mode" desc="Dim everything except the current line and hide the sidebars.">
        <Toggle k="focusMode" />
      </Setting>
      <Setting name="Show synopses, notes & sections" desc="Non-printing elements in the script.">
        <Toggle k="showNotes" />
      </Setting>
      <Setting name="Show deleted text" desc="During revisions, show deleted text struck through until it's accepted.">
        <Toggle k="showDeleted" />
      </Setting>
      <LazyBoundary spec={spellSettingsSpec} quiet />
      <Setting name="Local backup interval" desc="Copies of open documents are kept in this browser (see Local backups).">
        <select value={prefs.localBackupMinutes} onChange={(e) => set({ localBackupMinutes: Number(e.target.value) })} aria-label="Local backup interval">
          {[1, 2, 5, 10, 30].map((m) => (
            <option key={m} value={m}>Every {m} min</option>
          ))}
        </select>
      </Setting>
    </>
  );
}

function Hotkeys() {
  const prefs = useStore((s) => s.prefs);
  const [rec, setRec] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const cmds = buildCommands().filter((c) => !c.editorKey);
  useEffect(() => {
    hotkeyRecording.active = !!rec;
    if (!rec) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setRec(null);
      const k = eventToKey(e);
      if (!k || (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(k))) return;
      useStore.getState().setPrefs({ hotkeys: { ...useStore.getState().prefs.hotkeys, [rec]: k } });
      setRec(null);
    };
    // registered on document (capture) so it runs before window-level shortcuts
    document.addEventListener('keydown', on, true);
    return () => {
      hotkeyRecording.active = false;
      document.removeEventListener('keydown', on, true);
    };
  }, [rec]);
  const conflicts = new Map<string, number>();
  for (const c of cmds) {
    const k = effectiveHotkey(c);
    if (k) conflicts.set(k.toLowerCase(), (conflicts.get(k.toLowerCase()) || 0) + 1);
  }
  return (
    <>
      <input type="search" placeholder="Filter commands…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter hotkeys" style={{ width: '100%', marginBottom: 8 }} />
      {cmds
        .filter((c) => `${c.category} ${c.name}`.toLowerCase().includes(q.toLowerCase()))
        .map((c) => {
          const k = effectiveHotkey(c);
          const custom = c.id in prefs.hotkeys;
          return (
            <div className="setting" key={c.id} style={{ padding: '6px 0' }}>
              <div className="info">
                <div className="name">{c.name}</div>
                <div className="desc">{c.category}{k && (conflicts.get(k.toLowerCase()) || 0) > 1 && <span className="danger-text"> · conflicts with another command</span>}</div>
              </div>
              <button className={`btn small hotkey-btn ${rec === c.id ? 'recording' : ''}`} onClick={() => setRec(c.id)} aria-label={`Hotkey for ${c.name}: ${k ? displayKey(k) : 'none'}. Click to change.`}>
                {rec === c.id ? 'Press keys…' : k ? displayKey(k) : 'Blank'}
              </button>
              {custom && (
                <button className="link" onClick={() => { const h = { ...prefs.hotkeys }; delete h[c.id]; useStore.getState().setPrefs({ hotkeys: h }); }}>
                  Reset
                </button>
              )}
              {k && (
                <button className="icon-btn" aria-label="Remove hotkey" onClick={() => useStore.getState().setPrefs({ hotkeys: { ...prefs.hotkeys, [c.id]: '' } })}>
                  <X size={13} />
                </button>
              )}
            </div>
          );
        })}
    </>
  );
}

function Account() {
  const me = useStore((s) => s.me)!;
  const [name, setName] = useState(me.name);
  const [color, setColor] = useState(me.color);
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const save = async () => {
    const r = await api<{ user: typeof me }>('me', { method: 'PATCH', body: { name, color } });
    useStore.setState({ me: r.user });
    useStore.getState().toast('Profile saved.', 'success');
  };
  const changePw = async () => {
    try {
      await api('me', { method: 'PATCH', body: { currentPassword: cur, newPassword: pw } });
      setCur('');
      setPw('');
      useStore.getState().toast('Password changed.', 'success');
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
    }
  };
  return (
    <>
      <Setting name="Name" desc={me.localProfile ? 'Local profile' : me.email}>
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
      </Setting>
      <Setting name="Cursor color" desc="How collaborators see your cursor and name.">
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Cursor color" />
      </Setting>
      <div className="row" style={{ justifyContent: 'flex-end', padding: '8px 0' }}>
        <button className="btn primary" onClick={save}>Save profile</button>
      </div>
      {!me.localProfile && <Setting name="Change password">
        <div className="col">
          <input type="password" placeholder="Current password" value={cur} onChange={(e) => setCur(e.target.value)} aria-label="Current password" autoComplete="current-password" />
          <input type="password" placeholder="New password (8+ characters)" value={pw} onChange={(e) => setPw(e.target.value)} aria-label="New password" autoComplete="new-password" />
          <button className="btn small" onClick={changePw} disabled={pw.length < 8}>Change password</button>
        </div>
      </Setting>}
      <Setting name="Export all my data" desc="A zip of every project you own or belong to: scripts (Fountain, FDX, JSON), notes, mind maps, comments, chat and your writing history.">
        <a className="btn" href="/api/me/export">Download zip</a>
      </Setting>
      <Setting name="Writing goals">
        <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'goals' } })}>Open goals</button>
      </Setting>
      {!me.localProfile && <Setting name="Sign out">
        <button className="btn danger" onClick={async () => { await api('auth/logout', { body: {} }); location.href = '/login'; }}>Sign out</button>
      </Setting>}
    </>
  );
}

function About() {
  return (
    <div className="col">
      <p>
        <strong>Inkwell</strong> 0.1.0 — a self-hosted, collaborative screenwriting app.
      </p>
      <p className="muted">Screenplay text is set in Courier Prime (SIL Open Font License), bundled with the app. Icons by Lucide (ISC). Collaboration by Yjs and Hocuspocus. Spellcheck dictionaries from the Hunspell / wooorm dictionaries project.</p>
      <p className="muted">Press <kbd>Ctrl/⌘ P</kbd> for every command, <kbd>Ctrl/⌘ O</kbd> to jump to any document or scene, and <kbd>Ctrl/⌘ /</kbd> for the shortcut list.</p>
    </div>
  );
}
