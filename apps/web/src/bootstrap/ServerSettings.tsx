import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useStore } from '../lib/store.js';
import { navigate } from '../kernel/navigation/location.js';
import { integrationField as field } from '../kernel/ui/IntegrationField.js';
import { Setting } from '../kernel/ui/Setting.js';
import { LazyBoundary } from '../core/modules/hosts.js';
import { BackupSettings, type BackupSettingsValue, type BackupRecord } from '#modules/backups';
import { loadCallSettings } from '#modules/calls';

const callSettingsSpec = { load: loadCallSettings };

type Integ = {
  registration: string;
  tts: { kind: string; url: string; apiKey: string; model: string; voices: string };
  translate: { kind: string; url: string; apiKey: string; model: string };
  video: { kind: string; url: string };
  backup: BackupSettingsValue;
};

export function ServerSettings() {
  const [i, setI] = useState<Integ | null>(null);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  useEffect(() => {
    api<{ integrations: Integ }>('admin/settings').then((r) => setI(r.integrations));
    api<{ backups: typeof backups }>('admin/backups').then((r) => setBackups(r.backups));
  }, []);
  if (!i) return <div className="muted">Loading…</div>;
  const save = async () => {
    const r = await api<{ integrations: Integ }>('admin/settings', { method: 'PATCH', body: i });
    setI(r.integrations);
    const me = await api<{ integrations: never }>('me');
    useStore.setState({ integrations: me.integrations });
    useStore.getState().toast('Server settings saved.', 'success');
  };
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Everything here is optional and self-hostable. Without a server, ReadAloud uses your browser's voices, AutoTranslate and calls are unavailable, and backups go to the server's local directory only.{' '}
        <button className="link" onClick={() => navigate('/admin')}>Users, groups & stats →</button>
      </p>
      <Setting name="Registration" desc="Who can create accounts on this server.">
        <select value={i.registration} onChange={(e) => setI({ ...i, registration: e.target.value })} aria-label="Registration">
          <option value="open">Open</option>
          <option value="invite">Invite link required</option>
          <option value="closed">Admins only</option>
        </select>
      </Setting>
      <h3>ReadAloud voices (text-to-speech)</h3>
      <div className="col">
        <label className="field">
          <span>Engine</span>
          <select value={i.tts.kind} onChange={(e) => setI({ ...i, tts: { ...i.tts, kind: e.target.value } })}>
            <option value="browser">Browser voices (Web Speech API, no server)</option>
            <option value="openai">OpenAI-compatible speech endpoint (Kokoro-FastAPI, openedai-speech…)</option>
            <option value="piper">Piper HTTP server</option>
          </select>
        </label>
        {i.tts.kind !== 'browser' && (
          <>
            {field('Server URL', i.tts.url, (v) => setI({ ...i, tts: { ...i.tts, url: v } }), 'url', 'http://localhost:8880')}
            <div className="row">
              {field('Model', i.tts.model, (v) => setI({ ...i, tts: { ...i.tts, model: v } }))}
              {field('API key (optional)', i.tts.apiKey, (v) => setI({ ...i, tts: { ...i.tts, apiKey: v } }), 'password')}
            </div>
            {field('Voices (comma separated)', i.tts.voices, (v) => setI({ ...i, tts: { ...i.tts, voices: v } }), 'text', 'af_heart, am_adam, bf_emma')}
          </>
        )}
      </div>
      <h3>AutoTranslate</h3>
      <div className="col">
        <label className="field">
          <span>Engine</span>
          <select value={i.translate.kind} onChange={(e) => setI({ ...i, translate: { ...i.translate, kind: e.target.value } })}>
            <option value="none">Not configured</option>
            <option value="libretranslate">LibreTranslate</option>
            <option value="openai">OpenAI-compatible LLM (llama.cpp, Ollama, vLLM…)</option>
          </select>
        </label>
        {i.translate.kind !== 'none' && (
          <>
            {field('Server URL', i.translate.url, (v) => setI({ ...i, translate: { ...i.translate, url: v } }), 'url', i.translate.kind === 'libretranslate' ? 'http://localhost:5000' : 'http://localhost:11434/v1')}
            <div className="row">
              {i.translate.kind === 'openai' && field('Model', i.translate.model, (v) => setI({ ...i, translate: { ...i.translate, model: v } }))}
              {field('API key (optional)', i.translate.apiKey, (v) => setI({ ...i, translate: { ...i.translate, apiKey: v } }), 'password')}
            </div>
          </>
        )}
      </div>
      <LazyBoundary spec={callSettingsSpec} quiet video={i.video} onChange={(video: Integ['video']) => setI({ ...i, video })} />
      <BackupSettings backup={i.backup} onChange={backup => setI({ ...i, backup })} backups={backups} setBackups={setBackups} />
      <div className="row" style={{ justifyContent: 'flex-end', position: 'sticky', bottom: -18, background: 'var(--bg-modal)', padding: '12px 0' }}>
        <button className="btn primary" onClick={save}>Save server settings</button>
      </div>
    </>
  );
}
