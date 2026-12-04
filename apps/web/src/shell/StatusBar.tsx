import { StatusHost } from '../core/modules/hosts.js';
import { useEffect, useReducer } from 'react';
import { Cloud, CloudOff, RefreshCw, AlertTriangle, Eye } from 'lucide-react';
import { useStore } from '../lib/store.js';
import { allConnections, globalSync, peek } from '../kernel/sync/connections.js';
import { useAwareness, useMeta } from '../lib/hooks.js';

export function StatusBar() {
  const docId = useStore((s) => s.activeDocId);
  const online = useStore((s) => s.online);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const conn = docId ? peek(`doc:${docId}`) : undefined;
  const [meta] = useMeta(conn?.ydoc);
  const people = useAwareness(conn || null);
  const me = useStore((s) => s.me);
  useEffect(() => {
    const offs = allConnections().map((c) => c.on(force));
    const t = setInterval(force, 2000);
    return () => {
      offs.forEach((o) => o());
      clearInterval(t);
    };
  }, [docId]);
  const sync = online ? globalSync() : 'offline';
  const syncLabel: Record<string, [React.ReactNode, string]> = {
    synced: [<Cloud size={13} />, 'Saved & synced'],
    syncing: [<RefreshCw size={13} />, 'Syncing…'],
    connecting: [<RefreshCw size={13} />, 'Connecting…'],
    offline: [<CloudOff size={13} />, 'Offline: saved on this device'],
    error: [<AlertTriangle size={13} />, 'Edits were not saved. Reconnect to try again.'],
    denied: [<AlertTriangle size={13} />, 'No access: this copy no longer syncs'],
    readonly: [<Eye size={13} />, 'Read-only'],
  };
  const [icon, label] = syncLabel[sync] || syncLabel.synced;
  const others = people.filter((p) => p.user && p.user.id !== me?.id);
  const uniq = [...new Map(others.map((p) => [p.user!.id, p.user!])).values()];
  return (
    <footer className="statusbar" aria-label="Status bar">
      <div className="left">
        <StatusHost placement="left" docId={docId} meta={meta} />
      </div>
      <StatusHost placement="main" docId={docId} meta={meta} />
      {uniq.length > 0 && (
        <span className="item" data-tooltip={uniq.map((u) => u.name).join(', ')} aria-label={`Collaborators: ${uniq.map((u) => u.name).join(', ')}`}>
          <span style={{ display: 'flex' }}>
            {uniq.slice(0, 5).map((u) => (
              <span key={u.id} className="avatar" style={{ background: u.color, width: 18, height: 18, fontSize: 9, marginLeft: -4 }}>
                {u.name[0]}
              </span>
            ))}
          </span>
          {uniq.length} here
        </span>
      )}
      <span className="item" data-tooltip={label} aria-live="polite" style={{ color: sync === 'error' || sync === 'denied' ? 'var(--danger)' : sync === 'offline' ? 'var(--warning)' : undefined }}>
        {icon} {label}
      </span>
    </footer>
  );
}
