/// <reference lib="webworker" />
import nspell from 'nspell';

let speller: ReturnType<typeof nspell> | null = null;
let loading: Promise<void> | null = null;
let lang = '';
const personal = new Set<string>();
const cache = new Map<string, boolean>();

async function load(l: string) {
  if (lang === l && (speller || loading)) return loading;
  lang = l;
  speller = null;
  cache.clear();
  loading = (async () => {
    try {
    const [aff, dic] = await Promise.all([fetch(`/dict/${l}.aff`).then((r) => (r.ok ? r.text() : Promise.reject(new Error('no dictionary')))), fetch(`/dict/${l}.dic`).then((r) => r.text())]);
    speller = nspell(aff, dic);
    for (const w of personal) speller.add(w);
    } catch {
      speller = null;
    }
  })();
  try {
    await loading;
  } catch {
    speller = null;
  }
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    for (const w of m.dictionary || []) personal.add(w);
    await load(m.lang || 'en');
    self.postMessage({ type: 'ready', ok: !!speller });
  } else if (m.type === 'check') {
    if (m.lang && m.lang !== lang) await load(m.lang);
    else if (loading) await loading;
    const bad: string[] = [];
    if (speller)
      for (const w of m.words as string[]) {
        let ok = cache.get(w);
        if (ok === undefined) {
          ok = !!(personal.has(w.toLowerCase()) || speller.correct(w) || speller.correct(w.toLowerCase()));
          cache.set(w, ok);
        }
        if (!ok) bad.push(w);
      }
    self.postMessage({ type: 'result', id: m.id, bad });
  } else if (m.type === 'suggest') {
    if (loading) await loading;
    self.postMessage({ type: 'suggestions', id: m.id, word: m.word, list: speller ? speller.suggest(m.word).slice(0, 7) : [] });
  } else if (m.type === 'add') {
    personal.add(String(m.word).toLowerCase());
    speller?.add(m.word);
    cache.clear();
  }
};
