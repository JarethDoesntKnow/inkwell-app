import { HTTPException } from 'hono/http-exception';
import { booleanField, numberField, readObject, textField } from '../../body.js';

// Validate the complete request before any handler starts writing to SQLite.
export async function projectBody(c: Parameters<typeof readObject>[0]) {
  const raw = await readObject(c, true);
  const textKeys = ['name', 'folder', 'kind', 'docName', 'template', 'password', 'groupId', 'groupRole', 'role', 'email', 'userId', 'parentId', 'content', 'ref', 'draftId', 'mode', 'target', 'text', 'voice'] as const;
  const texts = {} as Partial<Record<typeof textKeys[number], string>>;
  for (const key of textKeys) if (Object.hasOwn(raw, key)) texts[key] = textField(raw, key, key === 'content' ? 1_000_000 : key === 'text' ? 4000 : 200);
  const numbers = {} as Partial<Record<'sort' | 'expiresDays' | 'maxUses' | 'speed', number | null>>;
  for (const key of ['sort', 'expiresDays', 'maxUses', 'speed'] as const) if (Object.hasOwn(raw, key)) numbers[key] = numberField(raw, key);
  const flags = {} as Partial<Record<'revisionAdmin' | 'notes', boolean>>;
  for (const key of ['revisionAdmin', 'notes'] as const) if (Object.hasOwn(raw, key)) flags[key] = booleanField(raw, key);
  let recipients: string[] | undefined;
  if (Object.hasOwn(raw, 'recipients')) {
    if (!Array.isArray(raw.recipients) || raw.recipients.length > 200 || raw.recipients.some((v) => typeof v !== 'string')) throw new HTTPException(400, { message: '“recipients” must be a list of up to 200 names.' });
    recipients = raw.recipients as string[];
  }
  return Object.assign(Object.create(null), texts, numbers, flags, recipients ? { recipients } : {}) as typeof texts & typeof numbers & typeof flags & { recipients?: string[] };
}
