import { useState } from 'react';
import { Setting } from '../../kernel/ui/Setting.js';
import { useStore } from '../../lib/store.js';
import type { AppearancePreferences } from './preferences.js';

const ACCENTS = ['#8b7cf6', '#5b9cf6', '#3fb950', '#e5534b', '#f0883e', '#d29922', '#db61a2', '#39c5cf'];

export default function Appearance() {
  const prefs = useStore((s) => s.prefs);
  const set = useStore((s) => s.setPrefs);
  return (
    <>
      <Setting name="Theme" desc="Dark is the default. System follows your OS.">
        <select value={prefs.theme} onChange={(e) => set({ theme: e.target.value as AppearancePreferences['theme'] })} aria-label="Theme">
          <option value="dark">Dark</option>
          <option value="light">Light</option>
          <option value="system">Match system</option>
        </select>
      </Setting>
      <Setting name="Accent color" desc="Used for links, the cursor, selections and highlights.">
        <div className="row">
          {ACCENTS.map((c) => (
            <button key={c} aria-label={`Accent ${c}`} onClick={() => set({ accent: c })} style={{ width: 22, height: 22, borderRadius: '50%', background: c, border: prefs.accent === c ? '2px solid var(--text)' : '2px solid transparent', cursor: 'pointer' }} />
          ))}
          <input type="color" value={prefs.accent} onChange={(e) => set({ accent: e.target.value })} aria-label="Custom accent color" />
        </div>
      </Setting>
      <Setting name="Interface font size">
        <input type="number" min={12} max={18} value={prefs.uiFontSize} onChange={(e) => set({ uiFontSize: Number(e.target.value) })} style={{ width: 70 }} aria-label="Interface font size" />
      </Setting>
      <Setting name="Reduce motion" desc="Turn off animations and smooth scrolling. “System” follows your OS setting.">
        <select value={prefs.reducedMotion} onChange={(e) => set({ reducedMotion: e.target.value as AppearancePreferences['reducedMotion'] })} aria-label="Reduce motion">
          <option value="system">System</option>
          <option value="on">Always</option>
          <option value="off">Never</option>
        </select>
      </Setting>
      <Setting name="Paper" desc="Show the page in the theme color or as white paper.">
        <select value={prefs.paper} onChange={(e) => set({ paper: e.target.value as AppearancePreferences['paper'] })} aria-label="Paper">
          <option value="theme">Match theme</option>
          <option value="white">White paper</option>
        </select>
      </Setting>
      <div className="setting" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        <div className="info">
          <div className="name">CSS snippet</div>
          <div className="desc">Custom CSS applied to the whole app, e.g. <code>.pm-script {'{'} caret-color: red {'}'}</code> or override <code>--bg</code>, <code>--accent</code>.</div>
        </div>
        <CssSnippet />
      </div>
    </>
  );
}

function CssSnippet() {
  const v = useStore((s) => s.prefs.cssSnippet);
  const [text, setText] = useState(v);
  return (
    <div className="col">
      <textarea rows={8} className="mono" value={text} onChange={(e) => setText(e.target.value)} aria-label="CSS snippet" spellCheck={false} />
      <div className="row">
        <button className="btn small primary" onClick={() => useStore.getState().setPrefs({ cssSnippet: text })}>Apply snippet</button>
        <button className="btn small" onClick={() => { setText(''); useStore.getState().setPrefs({ cssSnippet: '' }); }}>Clear</button>
      </div>
    </div>
  );
}
