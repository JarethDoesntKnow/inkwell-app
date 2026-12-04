import { useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, Link2, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

interface ShareLink {
  token: string;
  url: string;
  kind: string;
  kindLabel: string;
  docId: string | null;
  resourceId: string | null;
  label: string;
  createdAt: number;
  expiresAt: number | null;
  views: number;
  lastViewedAt: number | null;
}

export interface ShareResource {
  kind: string;
  docId?: string;
  resourceId?: string;
  title: string;
  disclosure?: string;
}

/** Create and turn off view-only links to one resource, for people without an account. */
export function ShareLinksModal({ resource, onClose }: { resource: ShareResource; onClose: () => void }) {
  const projectId = useStore((s) => s.projectId);
  const canEdit = useStore(s => s.projects.some(project => project.id === s.projectId && (project.role === 'owner' || project.role === 'editor')));
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('');
  const createButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toast = useStore.getState().toast;
  const load = () =>
    api<{ links: ShareLink[] }>(`projects/${projectId}/share-links`)
      .then((r) => setLinks(r.links.filter((l) => l.kind === resource.kind && (l.docId || '') === (resource.docId || '') && (l.resourceId || '') === (resource.resourceId || ''))))
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    if (canEdit) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, projectId, resource.kind, resource.docId, resource.resourceId]);
  const copy = async (l: ShareLink) => {
    const url = location.origin + l.url;
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied to the clipboard.', 'success');
    } catch {
      toast('Could not reach the clipboard. Select the link and copy it.', 'error');
    }
  };
  const create = async () => {
    if (busy || !canEdit) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<{ link: ShareLink }>(`projects/${projectId}/share-links`, { body: { kind: resource.kind, docId: resource.docId, resourceId: resource.resourceId, label: label.trim(), expiresDays: days || undefined } });
      setLabel('');
      setLinks((x) => [r.link, ...(x || [])]);
      await copy(r.link);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (l: ShareLink, control: HTMLButtonElement) => {
    if (!canEdit) return;
    try {
      await api(`projects/${projectId}/share-links/${l.token}`, { method: 'DELETE' });
      focusAfterRowRemoval(control, '.share-link-row', '[data-revoke]', createButton.current);
      setLinks((x) => (x || []).filter((y) => y.token !== l.token));
      toast('Link turned off. It no longer opens.', 'success');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return canEdit ? (
    <ModalFrame title={`Share: ${resource.title}`} onClose={onClose} className="wide">
      <div className="modal-body col" style={{ gap: 12 }}>
        <p className="muted" style={{ margin: 0 }}>
          Anyone with a link can view this without signing in. They cannot edit anything or open the rest of the project. Turn a link off at any time.
        </p>
        {resource.disclosure && <p className="muted">{resource.disclosure}</p>}
        <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <input className="grow" placeholder="Who is it for? (optional, e.g. Art department)" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} aria-label="Link label" />
          <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Link expiry">
            <option value="">Never expires</option>
            <option value="1">Expires in 1 day</option>
            <option value="7">Expires in 7 days</option>
            <option value="30">Expires in 30 days</option>
          </select>
          <button className="btn primary" type="submit" ref={createButton} aria-disabled={busy} aria-busy={busy}><Link2 size={13} /> Create view-only link</button>
        </form>
        {error && <div className="error" role="alert">{error}</div>}
        {links === null && !error && <div className="faint">Loading links…</div>}
        {links?.length === 0 && <div className="faint">No links yet.</div>}
        {links?.map((l) => (
          <div key={l.token} className="share-link-row">
            <div className="grow" style={{ minWidth: 0 }}>
              <div>{l.label || 'View-only link'} <span className="faint">· {l.views} view{l.views === 1 ? '' : 's'}{l.expiresAt ? ` · expires ${new Date(l.expiresAt).toLocaleDateString()}` : ''}</span></div>
              <input readOnly value={location.origin + l.url} aria-label={`Link ${l.label || ''}`} onFocus={(e) => e.target.select()} />
            </div>
            <button className="icon-btn" aria-label="Copy link" data-tooltip="Copy link" onClick={() => void copy(l)}><Copy size={14} /></button>
            <a className="icon-btn" aria-label="Open link" data-tooltip="Open link" href={l.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /></a>
            <button className="icon-btn" aria-label="Turn off link" data-tooltip="Turn off link" data-revoke onClick={event => void revoke(l, event.currentTarget)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
    </ModalFrame>
  ) : <ModalFrame title={`Share: ${resource.title}`} onClose={onClose}><p>Sharing requires editor access.</p></ModalFrame>;
}
