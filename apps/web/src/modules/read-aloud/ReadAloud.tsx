import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Square, SkipForward } from 'lucide-react';
import { allLines, characterNames, characterName, lineText, type Line } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { useStore } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useModel } from '../../kernel/document/useModel.js';
import { focusLine, viewsFor } from '../../kernel/editor/registry.js';
import { currentLine } from '../../kernel/editor/lines.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { projectCharacterVoiceTraits } from '#modules/entities';

const PRESETS: Record<string, { label: string; gender: 'female' | 'male' | 'any'; pitch: number; rate: number }> = {
  narrator: { label: 'Narrator', gender: 'any', pitch: 1, rate: 1 },
  'adult-f': { label: 'Adult woman', gender: 'female', pitch: 1.05, rate: 1 },
  'adult-m': { label: 'Adult man', gender: 'male', pitch: 0.9, rate: 1 },
  'young-f': { label: 'Young woman', gender: 'female', pitch: 1.25, rate: 1.08 },
  'young-m': { label: 'Young man', gender: 'male', pitch: 1.05, rate: 1.08 },
  'child-f': { label: 'Girl', gender: 'female', pitch: 1.55, rate: 1.1 },
  'child-m': { label: 'Boy', gender: 'male', pitch: 1.4, rate: 1.1 },
  'senior-f': { label: 'Older woman', gender: 'female', pitch: 0.95, rate: 0.88 },
  'senior-m': { label: 'Older man', gender: 'male', pitch: 0.75, rate: 0.88 },
};

const FEMALE = /female|woman|samantha|victoria|karen|moira|tessa|zira|susan|hazel|serena|fiona|allison|ava|kate|amelie|anna|paulina|monica|luciana|alice|sara|joana|ellen|zoe|emma|jenny|aria|libby|sonia|nova|shimmer|af_|bf_/i;
const MALE = /male|man|daniel|alex|fred|david|mark|george|james|thomas|oliver|ryan|guy|diego|jorge|luca|reed|eddy|rocko|am_|bm_|onyx|echo|fable/i;

function pickVoice(voices: SpeechSynthesisVoice[], lang: string, gender: string, salt: number): SpeechSynthesisVoice | undefined {
  const inLang = voices.filter((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)));
  const pool = inLang.length ? inLang : voices;
  const g = gender === 'female' ? pool.filter((v) => FEMALE.test(v.name) && !/\bmale\b/i.test(v.name)) : gender === 'male' ? pool.filter((v) => MALE.test(v.name) && !FEMALE.test(v.name)) : pool;
  const list = g.length ? g : pool;
  return list[salt % Math.max(1, list.length)];
}

interface Item {
  line: Line;
  speaker: string; // '' = narrator
  text: string;
}

export function ReadAloudModal({ docId, onClose }: { docId: string; onClose: () => void }) {
  const integ = useStore((s) => s.integrations);
  const prefs = useStore((s) => s.prefs);
  const projectId = useStore((s) => s.projectId);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [state, setState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [idx, setIdx] = useState(0);
  const [readActions, setReadActions] = useState(true);
  const [readCues, setReadCues] = useState(false);
  const [engine, setEngine] = useState<'browser' | 'server'>(integ?.tts.configured ? 'server' : 'browser');
  const audio = useRef<HTMLAudioElement | null>(null);
  const request = useRef<AbortController | null>(null);
  const stopFlag = useRef(false);
  const cancelPlayback = () => {
    stopFlag.current = true;
    request.current?.abort();
    speechSynthesis.cancel();
    if (audio.current) {
      audio.current.pause();
      URL.revokeObjectURL(audio.current.src);
      audio.current = null;
    }
  };
  const conn = useModel(useDoc(`doc:${docId}`));
  const script = useMemo(() => (conn ? conn.script : { meta: { template: 'feature' }, blocks: [] } as unknown as ReturnType<typeof ydocToScript>), [conn, conn?.script]);
  const lang = script.meta.lang || 'en';
  const names = characterNames(script);
  const characterVoiceTraits = projectCharacterVoiceTraits(projectId);
  const assigned = prefs.readAloudVoices;
  useEffect(() => {
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => {
      speechSynthesis.removeEventListener?.('voiceschanged', load);
      cancelPlayback();
    };
  }, []);
  const defaultPreset = (name: string) => {
    const { gender: g, age = '' } = characterVoiceTraits(name);
    const sex = g?.startsWith('f') || g === 'woman' ? 'f' : g?.startsWith('m') || g === 'man' ? 'm' : name.length % 2 ? 'f' : 'm';
    const band = /child|kid|\b[0-9]\b|1[0-2]\b/.test(age) ? 'child' : /teen|young|1[3-9]|2\d/.test(age) ? 'young' : /old|senior|[6-9]\d/.test(age) ? 'senior' : 'adult';
    return `${band}-${sex}`;
  };
  const items = useMemo(() => {
    const out: Item[] = [];
    let cue = '';
    for (const l of allLines(script)) {
      const t = lineText(l).trim();
      if (!t) continue;
      if (l.type === 'character') {
        cue = characterName(t);
        if (readCues) out.push({ line: l, speaker: '', text: cue });
        continue;
      }
      if (l.type === 'dialogue' || l.type === 'lyrics') out.push({ line: l, speaker: cue, text: t });
      else if (l.type === 'parenthetical') continue;
      else if (['note', 'synopsis', 'section', 'pagebreak'].includes(l.type)) continue;
      else if (readActions || l.type === 'scene') out.push({ line: l, speaker: '', text: l.type === 'scene' ? t.replace(/^INT\.?\s/i, 'Interior. ').replace(/^EXT\.?\s/i, 'Exterior. ').replace(/\s-\s/g, '. ') : t });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [script.blocks, readActions, readCues]);
  const startIndex = () => {
    const v = viewsFor(docId)[0];
    const l = v ? currentLine(v.state) : null;
    if (!l) return 0;
    const ids = new Set<string>();
    let found = false;
    for (const x of allLines(script)) {
      if (x.id === l.node.attrs.id) found = true;
      if (found) ids.add(x.id);
    }
    const i = items.findIndex((it) => ids.has(it.line.id));
    return i < 0 ? 0 : i;
  };
  const voiceFor = (speaker: string) => {
    const a = assigned[speaker || '__narrator'] || { preset: speaker ? defaultPreset(speaker) : 'narrator' };
    const p = PRESETS[a.preset] || PRESETS.narrator;
    return { a, p };
  };
  const speak = async (i: number) => {
    if (stopFlag.current || i >= items.length) {
      setState('idle');
      return;
    }
    setIdx(i);
    const it = items[i];
    focusLine(docId, it.line.id);
    const { a, p } = voiceFor(it.speaker);
    if (engine === 'server') {
      const controller = new AbortController();
      request.current = controller;
      try {
        const res = await fetch('/api/tts', { signal: controller.signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: it.text, voice: a.voice || integ?.tts.voices[(names.indexOf(it.speaker) + 1) % Math.max(1, integ?.tts.voices.length || 1)] || '', speed: a.rate || p.rate }) });
        if (!res.ok) throw new Error((await res.json()).error);
        const blob = await res.blob();
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const el = new Audio(url);
        audio.current = el;
        el.onended = () => {
          URL.revokeObjectURL(url);
          if (audio.current === el) audio.current = null;
          if (controller.signal.aborted) return;
          void speak(i + 1);
        };
        await el.play();
        return;
      } catch (e) {
        if (controller.signal.aborted) return;
        if (audio.current) {
          URL.revokeObjectURL(audio.current.src);
          audio.current = null;
        }
        useStore.getState().toast(`TTS server failed (${(e as Error).message}); using browser voices.`, 'error');
        setEngine('browser');
      }
    }
    const u = new SpeechSynthesisUtterance(it.text);
    u.lang = lang;
    const v = a.voice ? voices.find((x) => x.name === a.voice) : pickVoice(voices, lang, p.gender, names.indexOf(it.speaker) + 1);
    if (v) u.voice = v;
    u.pitch = a.pitch ?? p.pitch;
    u.rate = a.rate ?? p.rate;
    u.onend = () => void speak(i + 1);
    u.onerror = () => setState('idle');
    speechSynthesis.speak(u);
  };
  const play = () => {
    if (state === 'paused') {
      speechSynthesis.resume();
      void audio.current?.play();
      setState('playing');
      return;
    }
    stopFlag.current = false;
    setState('playing');
    void speak(startIndex());
  };
  const pause = () => {
    speechSynthesis.pause();
    audio.current?.pause();
    setState('paused');
  };
  const stop = () => {
    cancelPlayback();
    setState('idle');
  };
  const skip = () => {
    request.current?.abort();
    speechSynthesis.cancel();
    audio.current?.pause();
    if (state === 'playing') setTimeout(() => void speak(idx + 1), 50);
  };
  const setVoice = (who: string, patch: Partial<{ preset: string; voice?: string }>) => useStore.getState().setPrefs({ readAloudVoices: { ...assigned, [who]: { ...(assigned[who] || { preset: who === '__narrator' ? 'narrator' : defaultPreset(who) }), ...patch } } });
  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)));
  return (
    <ModalFrame title="ReadAloud" className="readaloud-panel" closeLabel="Close ReadAloud" onClose={() => { stop(); onClose(); }}>
      <div className="modal-body">
        <div className="row">
          {state === 'playing' ? (
            <button className="btn primary" onClick={pause}><Pause size={14} /> Pause</button>
          ) : (
            <button className="btn primary" onClick={play}><Play size={14} /> {state === 'paused' ? 'Resume' : 'Play from cursor'}</button>
          )}
          <button className="btn" onClick={skip} disabled={state === 'idle'} aria-label="Skip line"><SkipForward size={14} /></button>
          <button className="btn" onClick={stop} disabled={state === 'idle'} aria-label="Stop"><Square size={14} /></button>
          <span className="grow" />
          <span className="faint" style={{ fontSize: 12 }}>{state !== 'idle' ? `${idx + 1} / ${items.length}` : `${items.length} lines`}</span>
        </div>
        {state !== 'idle' && items[idx] && (
          <div className="card mono" style={{ fontSize: 13 }} aria-live="polite">
            <div className="faint" style={{ fontFamily: 'var(--ui-font)', fontSize: 11 }}>{items[idx].speaker || 'Narrator'}</div>
            {items[idx].text}
          </div>
        )}
        <div className="row wrap">
          <label className="check"><input type="checkbox" checked={readActions} onChange={(e) => setReadActions(e.target.checked)} /> Read action</label>
          <label className="check"><input type="checkbox" checked={readCues} onChange={(e) => setReadCues(e.target.checked)} /> Read character names</label>
          <select value={engine} onChange={(e) => setEngine(e.target.value as 'browser')} aria-label="Voice engine">
            <option value="browser">Browser voices</option>
            <option value="server" disabled={!integ?.tts.configured}>TTS server{integ?.tts.configured ? '' : ' (not configured)'}</option>
          </select>
        </div>
        <div className="section-title" style={{ padding: 0 }}>Voices</div>
        {['__narrator', ...names].map((n) => {
          const { a } = voiceFor(n === '__narrator' ? '' : n);
          return (
            <div key={n} className="row" style={{ fontSize: 13 }}>
              <span className="grow mono">{n === '__narrator' ? 'Narrator' : n}</span>
              <select value={a.preset} onChange={(e) => setVoice(n, { preset: e.target.value })} aria-label={`Voice preset for ${n}`}>
                {Object.entries(PRESETS).map(([k, p]) => (
                  <option key={k} value={k}>{p.label}</option>
                ))}
              </select>
              {engine === 'browser' ? (
                <select value={a.voice || ''} onChange={(e) => setVoice(n, { voice: e.target.value || undefined })} aria-label={`Voice for ${n}`} style={{ maxWidth: 130 }}>
                  <option value="">Auto</option>
                  {(langVoices.length ? langVoices : voices).map((v) => (
                    <option key={v.name} value={v.name}>{v.name}</option>
                  ))}
                </select>
              ) : (
                <select value={a.voice || ''} onChange={(e) => setVoice(n, { voice: e.target.value || undefined })} aria-label={`Server voice for ${n}`} style={{ maxWidth: 130 }}>
                  <option value="">Auto</option>
                  {integ?.tts.voices.map((v) => <option key={v}>{v}</option>)}
                </select>
              )}
            </div>
          );
        })}
        {!voices.length && engine === 'browser' && <p className="faint" style={{ fontSize: 12 }}>This browser has no speech voices installed.</p>}
      </div>
    </ModalFrame>
  );
}

export default function ReadAloudEntry({ value, onClose }: { value: { docId: string }; onClose: () => void }) {
  return <ReadAloudModal docId={value.docId} onClose={onClose} />;
}
