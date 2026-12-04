import type { HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';

export function exportFlag(request: HonoRequest, name: string): boolean {
  const values = request.queries(name);
  if (values === undefined) return false;
  if (values.length !== 1 || (values[0] !== 'true' && values[0] !== 'false')) {
    throw new HTTPException(400, { message: `Expected ${name} to be true or false.` });
  }
  return values[0] === 'true';
}

export function exportChoice<T extends string>(request: HonoRequest, name: string, choices: readonly T[], fallback: T): T {
  const values = request.queries(name);
  if (!values) return fallback;
  const choice = choices.find(option => option === values[0]?.toLowerCase());
  if (values.length !== 1 || choice === undefined) {
    throw new HTTPException(400, { message: `Expected ${name} to be one of ${choices.join(', ')}.` });
  }
  return choice;
}

export function validateExportOptions(request: HonoRequest, names: readonly string[]) {
  for (const key of Object.keys(request.queries())) {
    if (!names.includes(key)) throw new HTTPException(400, { message: `Unknown export option: ${key}.` });
  }
}
