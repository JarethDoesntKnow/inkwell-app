import { updateMetadata } from '../../kernel/sync/updates.js';

interface Session {
  from: number;
  to: number;
  start: number;
  end: number;
  users: string[];
  count: number;
}

export function sessionsFor(name: string, limit = Infinity, before = Infinity): Session[] {
  const rows = updateMetadata(name);
  const out: Session[] = [];
  let cur: Session | null = null;
  for (const r of rows) {
    if (cur && r.ts - cur.end < 90_000) {
      cur.to = r.id;
      cur.end = r.ts;
      cur.count++;
      if (r.user_id && !cur.users.includes(r.user_id)) cur.users.push(r.user_id);
    } else {
      cur = { from: r.id, to: r.id, start: r.ts, end: r.ts, users: r.user_id ? [r.user_id] : [], count: 1 };
      out.push(cur);
    }
  }
  out.reverse();
  const start = before === Infinity ? 0 : out.findIndex((s) => s.to < before);
  return start < 0 ? [] : out.slice(start, start + limit);
}
