import { Setting } from '../../kernel/ui/Setting.js';
import { useStore, type Prefs } from '../../lib/store.js';

export default function SpellSettings() {
  const prefs = useStore((s) => s.prefs);
  const set = useStore((s) => s.setPrefs);
  return (
    <>
      <Setting name="Spellcheck" desc="Inkwell's checker uses Hunspell dictionaries for the document language and skips character names. You can also use your browser's checker.">
        <select value={prefs.spellcheck} onChange={(e) => set({ spellcheck: e.target.value as Prefs['spellcheck'] })} aria-label="Spellcheck">
          <option value="inkwell">Inkwell (document language)</option>
          <option value="browser">Browser</option>
          <option value="off">Off</option>
        </select>
      </Setting>
      <Setting name="Personal dictionary" desc={prefs.dictionary.length ? prefs.dictionary.join(', ') : 'Words you add from the spelling menu appear here.'}>
        {prefs.dictionary.length > 0 && <button className="btn small" onClick={() => set({ dictionary: [] })}>Clear</button>}
      </Setting>
    </>
  );
}
