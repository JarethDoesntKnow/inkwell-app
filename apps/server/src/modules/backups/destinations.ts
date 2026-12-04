import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';
import { db, getIntegrations, id, now, type ProjectRow } from '../../db.js';
import { jsonText } from '../../safeJson.js';
import { buildArchive } from './archive.js';

export interface BackupResult {
  id: string;
  file: string;
  size: number;
  targets: { target: string; ok: boolean; error?: string }[];
}

export async function runBackup(checkAccess = () => {}): Promise<BackupResult> {
  checkAccess();
  const cfg = getIntegrations().backup;
  mkdirSync(cfg.dir, { recursive: true });
  const projects = db.prepare('SELECT * FROM projects WHERE deleted = 0').all() as ProjectRow[];
  const zip = buildArchive(projects, { kind: 'server' });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fname = `inkwell-${stamp}.zip`;
  const file = join(cfg.dir, fname);
  writeFileSync(file, zip);
  const targets: BackupResult['targets'] = [{ target: 'directory', ok: true }];
  if (cfg.webdav.url) {
    try {
      const url = cfg.webdav.url.replace(/\/?$/, '/') + fname;
      const res = await fetch(url, { method: 'PUT', body: zip as unknown as BodyInit, headers: { 'content-type': 'application/zip', ...(cfg.webdav.user ? { authorization: 'Basic ' + Buffer.from(`${cfg.webdav.user}:${cfg.webdav.pass}`).toString('base64') } : {}) } });
      targets.push({ target: 'webdav', ok: res.ok, ...(res.ok ? {} : { error: `HTTP ${res.status}` }) });
    } catch (e) {
      targets.push({ target: 'webdav', ok: false, error: (e as Error).message });
    }
  }
  if (cfg.s3.endpoint && cfg.s3.bucket) {
    checkAccess();
    try {
      const aws = new AwsClient({ accessKeyId: cfg.s3.accessKey, secretAccessKey: cfg.s3.secretKey, region: cfg.s3.region, service: 's3' });
      const url = `${cfg.s3.endpoint.replace(/\/$/, '')}/${cfg.s3.bucket}/${cfg.s3.prefix}${fname}`;
      const res = await aws.fetch(url, { method: 'PUT', body: zip as unknown as BodyInit, headers: { 'content-type': 'application/zip' } });
      targets.push({ target: 's3', ok: res.ok, ...(res.ok ? {} : { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 120)}` }) });
    } catch (e) {
      targets.push({ target: 's3', ok: false, error: (e as Error).message });
    }
  }
  checkAccess();
  const r: BackupResult = { id: id('bk'), file: fname, size: zip.length, targets };
  db.prepare('INSERT INTO backups(id, created_at, file, size, targets, error) VALUES (?, ?, ?, ?, ?, ?)').run(r.id, now(), fname, zip.length, jsonText(targets), targets.some((t) => !t.ok) ? targets.filter((t) => !t.ok).map((t) => `${t.target}: ${t.error}`).join('; ') : null);
  prune(cfg.dir, cfg.keep);
  return r;
}

function prune(dir: string, keep: number) {
  const files = readdirSync(dir)
    .filter((f) => /^inkwell-.*\.zip$/.test(f))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const x of files.slice(Math.max(1, keep))) {
    try {
      unlinkSync(join(dir, x.f));
    } catch {
      /* ignore */
    }
  }
}

let timer: NodeJS.Timeout | null = null;
export function scheduleBackups() {
  if (timer) clearInterval(timer);
  // check every 10 minutes whether a backup is due
  const tick = async () => {
    const cfg = getIntegrations().backup;
    if (!cfg.enabled || cfg.intervalHours <= 0) return;
    const last = db.prepare('SELECT created_at FROM backups ORDER BY created_at DESC LIMIT 1').get() as { created_at: number } | undefined;
    if (last && now() - last.created_at < cfg.intervalHours * 3600_000) return;
    const hasData = db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number };
    if (!hasData.n) return;
    try {
      await runBackup();
    } catch (e) {
      console.error('[backup] failed:', (e as Error).message);
    }
  };
  timer = setInterval(tick, 10 * 60_000);
  setTimeout(tick, 30_000);
}
