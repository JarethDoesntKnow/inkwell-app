/**
 * Reading request bodies for module routes. Anything of the wrong shape gets a
 * 400 with a message that names the field, never a 500 from a conversion deep
 * inside a handler (`String(x)` throws for objects without `toString`).
 */
import { HTTPException } from 'hono/http-exception';

type Ctx = { req: { json(): Promise<unknown> } };

/** The JSON body as a plain object; an empty or missing body reads as `{}`. */
export async function readObject(c: Ctx, strict = false): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    if (strict) throw new HTTPException(400, { message: 'Send a valid JSON object.' });
    return {};
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HTTPException(400, { message: 'Send the settings as a JSON object.' });
  return body as Record<string, unknown>;
}

/** A text field: a string (or a number, written as text), cut to `max`; missing or empty is ''. */
export function textField(b: Record<string, unknown>, key: string, max = 200): string {
  const v = Object.hasOwn(b, key) ? b[key] : undefined;
  if (v == null || v === '') return '';
  if (typeof v === 'string') return v.slice(0, max);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  throw new HTTPException(400, { message: `“${key}” must be text.` });
}

/** A number field (a numeric string is accepted); missing or empty is null. */
export function numberField(b: Record<string, unknown>, key: string): number | null {
  const v = Object.hasOwn(b, key) ? b[key] : undefined;
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new HTTPException(400, { message: `“${key}” must be a number.` });
  return n;
}

export function booleanField(b: Record<string, unknown>, key: string): boolean {
  const v = Object.hasOwn(b, key) ? b[key] : undefined;
  if (v == null) return false;
  if (typeof v !== 'boolean') throw new HTTPException(400, { message: `“${key}” must be true or false.` });
  return v;
}

/** Read a bounded request body, including requests without a Content-Length. */
export async function readBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return new Uint8Array(Buffer.concat(chunks, length));
      length += value.byteLength;
      if (length > limit) {
        void reader.cancel().catch(() => {});
        throw new HTTPException(413, { message: 'Request exceeds the size limit.' });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}
