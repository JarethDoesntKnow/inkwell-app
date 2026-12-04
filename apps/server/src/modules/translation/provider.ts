import { jsonText } from '../../safeJson.js';
import { getIntegrations } from '../../db.js';

/** Translate an array of strings, keeping order. */
export async function translateTexts(texts: string[], source: string, target: string): Promise<string[]> {
  const i = getIntegrations().translate;
  if (i.kind === 'none' || !i.url) throw new Error('No translation server configured. Set a LibreTranslate or OpenAI-compatible endpoint in Settings → Server.');
  const base = i.url.replace(/\/$/, '');
  if (i.kind === 'libretranslate') {
    const out: string[] = [];
    // LibreTranslate accepts arrays of q
    for (let k = 0; k < texts.length; k += 50) {
      const chunk = texts.slice(k, k + 50);
      const res = await fetch(`${base}/translate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: jsonText({ q: chunk, source: source || 'auto', target, format: 'text', ...(i.apiKey ? { api_key: i.apiKey } : {}) }),
      });
      if (!res.ok) throw new Error(`LibreTranslate error ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const j = (await res.json()) as { translatedText: string | string[] };
      const t = Array.isArray(j.translatedText) ? j.translatedText : [j.translatedText];
      out.push(...t);
    }
    return out;
  }
  // OpenAI-compatible chat completion (e.g. a local llama.cpp / Ollama / vLLM server)
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/v1/chat/completions`.replace('/v1/v1/', '/v1/');
  const out: string[] = [];
  for (let k = 0; k < texts.length; k += 40) {
    const chunk = texts.slice(k, k + 40);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(i.apiKey ? { authorization: `Bearer ${i.apiKey}` } : {}) },
      body: jsonText({
        model: i.model || 'local',
        temperature: 0.2,
        messages: [
          { role: 'system', content: `You translate screenplay lines from ${source || 'the source language'} to ${target}. Return ONLY a JSON array of strings, same length and order as the input. Keep character names, sluglines structure (INT./EXT. equivalents) and parentheses.` },
          { role: 'user', content: jsonText(chunk) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Translation server error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = (await res.json()) as { choices: { message: { content: string } }[] };
    const txt = j.choices?.[0]?.message?.content || '[]';
    const m = txt.match(/\[[\s\S]*\]/);
    let arr: string[] = [];
    try {
      arr = JSON.parse(m ? m[0] : txt);
    } catch {
      throw new Error('Translation server returned an unexpected response');
    }
    if (arr.length !== chunk.length) throw new Error('Translation server returned a different number of lines');
    out.push(...arr.map(String));
  }
  return out;
}
