import { useEffect, useRef, useState } from 'react';
import { Copy, Link2, Trash2 } from 'lucide-react';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { refreshProject } from '../../kernel/document/refreshProject.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

interface Member {
  id: string;
  name: string;
  email: string;
  color: string;
  role: string;
  revisionAdmin: boolean;
  viaGroup?: boolean;
}
interface Invite {
  token: string;
  role: string;
  createdAt: number;
  uses: number;
  maxUses: number | null;
  expiresAt: number | null;
}

export function ShareModal({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const [linkRole, setLinkRole] = useState('commenter');
  const [pw, setPw] = useState('');
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [sugg, setSugg] = useState<{ id: string; name: string; email: string }[]>([]);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const createLinkButton = useRef<HTMLButtonElement>(null);
  const toast = useStore.getState().toast;
  const load = async () => {
    if (!project) return;
    const r = await api<{ members: Member[]; invites: Invite[] }>(`projects/${project.id}/members`);
    setMembers(r.members);
    setInvites(r.invites);
    useStore.setState({ members: r.members });
  };
  useEffect(() => {
    void load();
    api<{ groups: { id: string; name: string }[] }>('groups').then((r) => setGroups(r.groups)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);
  useEffect(() => {
    if (email.length < 2) return setSugg([]);
    const t = setTimeout(() => api<{ users: typeof sugg }>(`users/search?q=${encodeURIComponent(email)}`).then((r) => setSugg(r.users)), 200);
    return () => clearTimeout(t);
  }, [email]);
  if (!project) return null;
  const isOwner = project.role === 'owner';
  const canManage = isOwner || project.role === 'editor';
  const add = async (e?: string) => {
    try {
      await api(`projects/${project.id}/members`, { body: { email: e || email, role } });
      setEmail('');
      setSugg([]);
      void load();
      toast('Collaborator added. They were notified.', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const link = async () => {
    const r = await api<{ url: string }>(`projects/${project.id}/invites`, { body: { role: linkRole } });
    const url = location.origin + r.url;
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    toast('Invite link copied to clipboard.', 'success');
    void load();
  };
  return (
    <ModalFrame title={`Share “${project.name}”`} onClose={onClose} className="wide">
      <div className="modal-body">
        {canManage && (
          <div className="col">
            <div className="row" style={{ position: 'relative' }}>
              <input className="grow" placeholder="Invite by name or email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} aria-label="Invite by name or email" />
              <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
                <option value="editor">Editor</option>
                <option value="commenter">Commenter</option>
                <option value="viewer">Read-only</option>
              </select>
              <button ref={inviteButton} className="btn primary" onClick={() => add()}>Invite</button>
              {sugg.length > 0 && (
                <div className="context-menu" style={{ position: 'absolute', top: '100%', left: 0 }}>
                  {sugg.map((u) => (
                    <button key={u.id} className="menu-item" onClick={() => add(u.email)}>
                      {u.name} <span className="faint">{u.email}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        <table className="grid">
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th title="Can start revisions, accept/reject changes and lock pages/scenes">Revision admin</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td>
                  <div className="row">
                    <span className="avatar" style={{ background: m.color }}>{m.name[0]}</span>
                    <div>
                      <div>{m.name}{m.viaGroup && <span className="pill" style={{ marginLeft: 6 }}>via group</span>}</div>
                      <div className="faint" style={{ fontSize: 12 }}>{m.email}</div>
                    </div>
                  </div>
                </td>
                <td>
                  {m.role === 'owner' || !isOwner || m.viaGroup ? (
                    <span className="pill">{m.role}</span>
                  ) : (
                    <select value={m.role} aria-label={`Role for ${m.name}`} onChange={async (e) => { await api(`projects/${project.id}/members/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }); void load(); }}>
                      <option value="editor">Editor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Read-only</option>
                    </select>
                  )}
                </td>
                <td>
                  <input type="checkbox" className="toggle" aria-label={`Revision admin for ${m.name}`} checked={m.revisionAdmin} disabled={!isOwner || m.role === 'owner' || m.viaGroup} onChange={async (e) => { await api(`projects/${project.id}/members/${m.id}`, { method: 'PATCH', body: { revisionAdmin: e.target.checked } }); void load(); }} />
                </td>
                <td>
                  {isOwner && m.role !== 'owner' && !m.viaGroup && (
                    <button className="icon-btn" aria-label={`Remove ${m.name}`} data-remove-member onClick={async event => {
                      const control = event.currentTarget;
                      await api(`projects/${project.id}/members/${m.id}`, { method: 'DELETE' });
                      focusAfterRowRemoval(control, 'tr', '[data-remove-member]', inviteButton.current);
                      void load();
                    }}>
                      <Trash2 size={14} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canManage && (
          <div className="card col">
            <strong>
              <Link2 size={14} /> Invite link
            </strong>
            <div className="row">
              <span className="grow muted" style={{ fontSize: 13 }}>Anyone with the link can join after signing in.</span>
              <select value={linkRole} onChange={(e) => setLinkRole(e.target.value)} aria-label="Link role">
                <option value="editor">Editor</option>
                <option value="commenter">Commenter</option>
                <option value="viewer">Read-only</option>
              </select>
              <button ref={createLinkButton} className="btn" onClick={link}>
                <Copy size={13} /> Create & copy link
              </button>
            </div>
            {invites.map((i) => (
              <div key={i.token} data-invite-row className="row" style={{ fontSize: 12 }}>
                <code className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{location.origin}/invite/{i.token}</code>
                <span className="pill">{i.role}</span>
                <span className="faint">{i.uses} used</span>
                <button className="icon-btn" aria-label="Copy link" onClick={() => navigator.clipboard?.writeText(`${location.origin}/invite/${i.token}`)}>
                  <Copy size={12} />
                </button>
                <button className="icon-btn" aria-label="Revoke link" data-revoke-invite onClick={async event => {
                  const control = event.currentTarget;
                  await api(`projects/${project.id}/invites/${i.token}`, { method: 'DELETE' });
                  focusAfterRowRemoval(control, '[data-invite-row]', '[data-revoke-invite]', createLinkButton.current);
                  void load();
                }}>
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {isOwner && (
          <div className="card col">
            <strong>Project password</strong>
            <span className="muted" style={{ fontSize: 13 }}>{project.hasPassword ? 'Collaborators must enter the password once per session to open this project.' : 'Add a password that collaborators must enter before opening this project.'}</span>
            <div className="row">
              <input type="password" placeholder={project.hasPassword ? 'New password' : 'Password'} value={pw} onChange={(e) => setPw(e.target.value)} aria-label="Project password" className="grow" autoComplete="new-password" />
              <button className="btn" disabled={!pw} onClick={async () => { await api(`projects/${project.id}`, { method: 'PATCH', body: { password: pw } }); setPw(''); await refreshProject(); toast('Project password set.', 'success'); }}>
                Set password
              </button>
              {project.hasPassword && (
                <button className="btn danger" onClick={async () => { await api(`projects/${project.id}`, { method: 'PATCH', body: { password: null } }); await refreshProject(); toast('Password removed.'); }}>
                  Remove
                </button>
              )}
            </div>
          </div>
        )}
        {isOwner && groups.length > 0 && (
          <div className="card col">
            <strong>Share with a class or team</strong>
            <div className="row">
              <select value={project.groupId || ''} aria-label="Group" onChange={async (e) => { await api(`projects/${project.id}`, { method: 'PATCH', body: { groupId: e.target.value || null, groupRole: project.groupRole } }); await refreshProject(); void load(); }} className="grow">
                <option value="">Not shared with a group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
              <select value={project.groupRole} aria-label="Group role" onChange={async (e) => { await api(`projects/${project.id}`, { method: 'PATCH', body: { groupId: project.groupId, groupRole: e.target.value } }); await refreshProject(); void load(); }}>
                <option value="viewer">Members read</option>
                <option value="commenter">Members comment</option>
                <option value="editor">Members edit</option>
              </select>
            </div>
            <span className="faint" style={{ fontSize: 12 }}>Teachers and team leads always get editor and revision-admin access.</span>
          </div>
        )}
      </div>
    </ModalFrame>
  );
}
