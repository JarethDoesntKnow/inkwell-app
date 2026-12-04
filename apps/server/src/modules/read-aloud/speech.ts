import { jsonText } from '../../safeJson.js';
import { getIntegrations } from '../../db.js';
import type { Integrations } from '../../config.js';

export function speechCapability(tts: Integrations['tts']) {
  return {
    kind: tts.kind,
    configured: tts.kind !== 'browser' && !!tts.url,
    voices: tts.voices ? tts.voices.split(',').map((voice) => voice.trim()).filter(Boolean) : [],
  };
}

/** Proxy a TTS request to the configured server (OpenAI-compatible /v1/audio/speech or Piper HTTP). */
export async function synthesize(text: string, voice: string, speed = 1): Promise<{ body: ArrayBuffer; type: string }> {
  const i = getIntegrations().tts;
  if (i.kind === 'browser' || !i.url) throw new Error('No TTS server configured; using the browser voices instead.');
  const base = i.url.replace(/\/$/, '');
  let res: Response;
  if (i.kind === 'piper') {
    const u = new URL(base);
    if (voice) u.searchParams.set('voice', voice);
    res = await fetch(u, { method: 'POST', body: text, headers: { 'content-type': 'text/plain' } });
  } else {
    const url = /\/audio\/speech$/.test(base) ? base : `${base}/v1/audio/speech`.replace('/v1/v1/', '/v1/');
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(i.apiKey ? { authorization: `Bearer ${i.apiKey}` } : {}) },
      body: jsonText({ model: i.model || 'kokoro', input: text, voice: voice || 'af_heart', speed, response_format: 'mp3' }),
    });
  }
  if (!res.ok) throw new Error(`TTS server error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { body: await res.arrayBuffer(), type: res.headers.get('content-type') || (i.kind === 'piper' ? 'audio/wav' : 'audio/mpeg') };
}
