import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { api } from '../../lib/api.js';
import { navigate } from '../../kernel/navigation/location.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { useStore } from '../../lib/store.js';

interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  createdAt: number;
  readAt: number | null;
}

export function useNotifications() {
  const [notes, setNotes] = useState<Notification[]>([]);
  const [showNotes, setShowNotes] = useState(false);

  // notifications (SSE with polling fallback)
  useEffect(() => {
    const load = () =>
      api<{ notifications: Notification[] }>('notifications')
        .then((r) => setNotes(r.notifications))
        .catch(() => undefined);
    load();
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/events');
      es.addEventListener('notification', (ev) => {
        const n = JSON.parse((ev as MessageEvent).data) as Notification;
        setNotes((x) => [n, ...x]);
        useStore.getState().toast(n.title, 'info', n.link ? { label: 'Open', run: () => navigate(n.link) } : undefined);
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(n.title, { body: n.body });
      });
    } catch {
      /* ignore */
    }
    const t = setInterval(load, 60000);
    return () => {
      es?.close();
      clearInterval(t);
    };
  }, []);

  const unread = notes.filter((n) => !n.readAt).length;
  const label = unread ? `${unread} unread notifications` : 'Notifications';
  const notificationButton = (
    <div style={{ position: 'relative' }}>
      <button className="icon-btn " aria-label={label} data-tooltip={label} onClick={() => setShowNotes(!showNotes)}>
        <Bell size={18} />
        {unread > 0 && <span className="badge" aria-hidden="true" style={{ position: 'absolute', top: 0, right: 0 }}>{unread}</span>}
      </button>
    </div>
  );
  const notificationMenu = showNotes && (
    <ModalFrame
      title="Notifications"
      onClose={() => setShowNotes(false)}
      foot={
        <>
          <button className="btn" onClick={async () => { await api('notifications/read', { body: {} }); setNotes((x) => x.map((n) => ({ ...n, readAt: Date.now() }))); }}>
            Mark all read
          </button>
          <button className="btn" onClick={() => setShowNotes(false)}>Close</button>
        </>
      }
    >
      <div className="modal-body" style={{ maxHeight: '60vh', overflow: 'auto' }}>
        {!notes.length && <div className="empty">No notifications yet. You'll be notified about mentions, replies, shares and invites.</div>}
        {notes.map((n) => (
          <button key={n.id} className="menu-item" style={{ flexDirection: 'column', alignItems: 'flex-start', opacity: n.readAt ? 0.65 : 1 }} onClick={() => { setShowNotes(false); void api('notifications/read', { body: { ids: [n.id] } }); if (n.link) navigate(n.link); }}>
            <span style={{ fontWeight: n.readAt ? 400 : 600 }}>{n.title}</span>
            {n.body && <span className="muted" style={{ fontSize: 12 }}>{n.body.slice(0, 120)}</span>}
            <span className="faint" style={{ fontSize: 11 }}>{new Date(n.createdAt).toLocaleString()}</span>
          </button>
        ))}
        {'Notification' in window && Notification.permission === 'default' && (
          <button className="menu-item" onClick={() => Notification.requestPermission()}>
            Enable desktop notifications
          </button>
        )}
      </div>
    </ModalFrame>
  );
  return { notificationButton, notificationMenu };
}
