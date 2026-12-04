import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useStore } from '../../lib/store.js';

export function VideoPanel({ projectId }: { projectId: string }) {
  const integ = useStore((s) => s.integrations);
  const me = useStore((s) => s.me);
  const [joined, setJoined] = useState(false);
  const v = integ?.video;
  if (!v?.configured) {
    return (
      <div className="empty" style={{ textAlign: 'left' }}>
        <p>
          <strong>Voice & video calls are not configured.</strong>
        </p>
        <p>An administrator can add a self-hosted Jitsi Meet or LiveKit Meet URL in Settings → Server → Video calls (or set <code>VIDEO_URL</code>). Calls then open right here, next to the script.</p>
        {me?.isAdmin && (
          <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'settings', section: 'server' } })}>
            Configure video calls
          </button>
        )}
      </div>
    );
  }
  const room = `inkwell-${projectId}`;
  const base = v.url.replace(/\/$/, '');
  const url = v.url.includes('{room}') ? v.url.replace('{room}', room) : v.kind === 'livekit' ? `${base}/rooms/${room}` : `${base}/${room}#userInfo.displayName="${encodeURIComponent(me?.name || '')}"&config.prejoinPageEnabled=true`;
  if (!joined)
    return (
      <div className="empty">
        <p>Start or join the call for this project.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="btn primary" onClick={() => setJoined(true)}>Join call</button>
          <a className="btn" href={url} target="_blank" rel="noreferrer">
            <ExternalLink size={13} /> New window
          </a>
        </div>
      </div>
    );
  return (
    <div className="panel">
      <div className="panel-tools">
        <span className="grow muted" style={{ fontSize: 12 }}>{v.kind === 'livekit' ? 'LiveKit' : 'Jitsi'} · {room}</span>
        <button className="btn small" onClick={() => setJoined(false)}>Leave</button>
      </div>
      <iframe className="video-frame" src={url} allow="camera; microphone; fullscreen; display-capture; autoplay" title="Video call" style={{ flex: 1, minHeight: 360 }} />
    </div>
  );
}

export default function VideoPanelEntry() {
  const id = useStore((s) => s.projectId);
  return id ? <VideoPanel projectId={id} /> : null;
}
