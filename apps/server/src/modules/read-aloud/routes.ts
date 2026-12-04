import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { projectBody } from '../../core/http/projectBody.js';
import { writeUser, type Env } from '../../auth.js';
import { synthesize } from './speech.js';

export const speechRoutes = new Hono<Env>();

speechRoutes.post('/tts', async (c) => {
  const b = await projectBody(c);
  writeUser(c);
  try {
    const out = await synthesize(String(b.text || '').slice(0, 4000), String(b.voice || ''), Number(b.speed) || 1);
    return new Response(out.body, { headers: { 'content-type': out.type } });
  } catch (e) {
    throw new HTTPException(502, { message: (e as Error).message });
  }
});
