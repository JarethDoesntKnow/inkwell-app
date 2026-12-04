type CallConfig = { kind: string; url: string };

export default function CallSettings({ video, onChange }: { video: CallConfig; onChange: (value: CallConfig) => void }) {
  return (
    <>
      <h3>Video calls</h3>
      <div className="col">
        <label className="field">
          <span>Provider</span>
          <select value={video.kind} onChange={(e) => onChange({ ...video, kind: e.target.value })}>
            <option value="none">Not configured</option>
            <option value="jitsi">Jitsi Meet (self-hosted)</option>
            <option value="livekit">LiveKit Meet</option>
            <option value="url">Custom URL template</option>
          </select>
        </label>
        {video.kind !== 'none' && (
          <label className="field">
            <span>Base URL</span>
            <input
              type="url"
              value={video.url}
              onChange={(e) => onChange({ ...video, url: e.target.value })}
              placeholder={video.kind === 'url' ? 'https://meet.example.com/{room}' : 'https://meet.example.com'}
            />
          </label>
        )}
      </div>
    </>
  );
}
