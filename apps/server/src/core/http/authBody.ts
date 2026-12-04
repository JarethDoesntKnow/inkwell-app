import { HTTPException } from 'hono/http-exception';
import { booleanField, numberField, readObject, textField } from '../../body.js';

export async function authBody(c: Parameters<typeof readObject>[0]) {
  const b = await readObject(c, true);
  for (const key of ['email', 'name', 'password', 'invite', 'registration', 'color', 'newPassword', 'currentPassword', 'deadline', 'projectId', 'day', 'description', 'kind', 'role']) if (key in b) b[key] = textField(b, key, 10000);
  for (const key of ['words', 'pages', 'dailyTarget', 'totalTarget']) if (key in b) b[key] = numberField(b, key);
  for (const key of ['isAdmin', 'disabled']) if (key in b) b[key] = booleanField(b, key);
  for (const key of ['ids', 'emails']) if (key in b && (!Array.isArray(b[key]) || (b[key] as unknown[]).some(x => typeof x !== 'string'))) throw new HTTPException(400, { message: `${key} must be a list of strings.` });
  if ('prefs' in b && (!b.prefs || typeof b.prefs !== 'object' || Array.isArray(b.prefs))) throw new HTTPException(400, { message: 'prefs must be an object.' });
  return b as Record<string, any>;
}
