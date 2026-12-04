import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { integrationField as field } from '../../kernel/ui/IntegrationField.js';

export type BackupSettingsValue = { enabled: boolean; dir: string; intervalHours: number; keep: number; webdav: { url: string; user: string; pass: string }; s3: { endpoint: string; bucket: string; region: string; accessKey: string; secretKey: string; prefix: string } };
export type BackupRecord = { id: string; created_at: number; file: string; size: number; targets: string; error: string | null };
export function BackupSettings({ backup, onChange, backups, setBackups }: {
  backup: BackupSettingsValue;
  onChange(value: BackupSettingsValue): void;
  backups: BackupRecord[];
  setBackups(value: BackupRecord[]): void;
}) {
  const [busy, setBusy] = useState(false);
  const runNow = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api('admin/backups', { body: {} });
      const r = await api<{ backups: typeof backups }>('admin/backups');
      setBackups(r.backups);
      useStore.getState().toast('Backup complete.', 'success');
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3>Scheduled backups</h3>
      <div className="col">
        <label className="check">
          <input type="checkbox" className="toggle" checked={backup.enabled} onChange={(e) => onChange({ ...backup, enabled: e.target.checked })} /> Enabled
        </label>
        <div className="row">
          <label className="field grow">
            <span>Server directory</span>
            <input value={backup.dir} onChange={(e) => onChange({ ...backup, dir: e.target.value })} />
          </label>
          <label className="field">
            <span>Every (hours)</span>
            <input type="number" min={1} value={backup.intervalHours} onChange={(e) => onChange({ ...backup, intervalHours: Number(e.target.value) })} style={{ width: 90 }} />
          </label>
          <label className="field">
            <span>Keep</span>
            <input type="number" min={1} value={backup.keep} onChange={(e) => onChange({ ...backup, keep: Number(e.target.value) })} style={{ width: 70 }} />
          </label>
        </div>
        <div className="row">
          {field('WebDAV folder URL', backup.webdav.url, (v) => onChange({ ...backup, webdav: { ...backup.webdav, url: v } }), 'url', 'https://cloud.example.com/remote.php/dav/files/me/inkwell/')}
          {field('User', backup.webdav.user, (v) => onChange({ ...backup, webdav: { ...backup.webdav, user: v } }))}
          {field('Password', backup.webdav.pass, (v) => onChange({ ...backup, webdav: { ...backup.webdav, pass: v } }), 'password')}
        </div>
        <div className="row wrap">
          {field('S3 endpoint', backup.s3.endpoint, (v) => onChange({ ...backup, s3: { ...backup.s3, endpoint: v } }), 'url', 'https://s3.example.com')}
          {field('Bucket', backup.s3.bucket, (v) => onChange({ ...backup, s3: { ...backup.s3, bucket: v } }))}
          {field('Region', backup.s3.region, (v) => onChange({ ...backup, s3: { ...backup.s3, region: v } }))}
          {field('Access key', backup.s3.accessKey, (v) => onChange({ ...backup, s3: { ...backup.s3, accessKey: v } }))}
          {field('Secret key', backup.s3.secretKey, (v) => onChange({ ...backup, s3: { ...backup.s3, secretKey: v } }), 'password')}
          {field('Prefix', backup.s3.prefix, (v) => onChange({ ...backup, s3: { ...backup.s3, prefix: v } }))}
        </div>
        <div className="row">
          <button className="btn" onClick={runNow} aria-disabled={busy} aria-busy={busy}>{busy ? 'Backing up…' : 'Back up now'}</button>
        </div>
        {backups.length > 0 && (
          <table className="grid">
            <thead>
              <tr><th>When</th><th>File</th><th>Size</th><th>Targets</th></tr>
            </thead>
            <tbody>
              {backups.slice(0, 10).map((b) => (
                <tr key={b.id}>
                  <td>{new Date(b.created_at).toLocaleString()}</td>
                  <td><a href={`/api/admin/backups/${b.file}`}>{b.file}</a></td>
                  <td>{Math.round(b.size / 1024)} KB</td>
                  <td>{(JSON.parse(b.targets) as { target: string; ok: boolean; error?: string }[]).map((t) => `${t.target} ${t.ok ? '✓' : '✗ ' + (t.error || '')}`).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
