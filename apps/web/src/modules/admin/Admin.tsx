import { useEffect, useState } from 'react';
import { ArrowLeft, Plus, Trash2, Users, GraduationCap } from 'lucide-react';
import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { Modals } from '../../shell/Modals.js';
import { Toasts } from '../../shell/Toasts.js';
import { useGlobalHotkeys } from '../../lib/commands.js';

interface U {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
  disabled: boolean;
  color: string;
  createdAt: number;
  projects: number;
}
interface G {
  id: string;
  name: string;
  description: string;
  kind: string;
  members: { id: string; name: string; email: string; role: string }[];
  projects: { id: string; name: string }[];
}

export function AdminView() {
  const me = useStore((s) => s.me)!;
  useGlobalHotkeys();
  const [users, setUsers] = useState<U[]>([]);
  const [groups, setGroups] = useState<G[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [nu, setNu] = useState({ name: '', email: '', password: '', isAdmin: false });
  const [ng, setNg] = useState({ name: '', kind: 'class' });
  const [emails, setEmails] = useState<Record<string, string>>({});
  const toast = useStore.getState().toast;
  const load = () => {
    if (me.isAdmin) api<{ users: U[] }>('admin/users').then((r) => setUsers(r.users));
    if (me.isAdmin) api<Record<string, number>>('admin/stats').then(setStats);
    api<{ groups: G[] }>('groups').then((r) => setGroups(r.groups));
  };
  useEffect(load, [me.isAdmin]);
  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      await api(`admin/users/${id}`, { method: 'PATCH', body });
      load();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <div style={{ height: '100%', overflow: 'auto' }}>
      <div className="welcome" style={{ maxWidth: 1100 }}>
        <div className="row">
          <a className="btn" href="/"><ArrowLeft size={14} /> Back to writing</a>
          <h1 className="grow" style={{ marginLeft: 8 }}>Administration</h1>
          <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'palette' } })} data-tooltip="Command palette (Ctrl/⌘ P)">Commands</button>
          {me.isAdmin && <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'settings', section: 'server' } })}>Server integrations & backups</button>}
        </div>
        {me.isAdmin && (
          <>
            <div className="stat-grid" style={{ padding: 0 }}>
              {Object.entries(stats).map(([k, v]) => <div key={k} className="stat"><div className="v">{v}</div><div className="k">{k}</div></div>)}
            </div>
            <h2 style={{ margin: 0 }}><Users size={18} /> Users</h2>
            <div className="card row wrap">
              <input placeholder="Name" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} aria-label="New user name" />
              <input placeholder="Email" type="email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} aria-label="New user email" />
              <input placeholder="Temporary password" type="password" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} aria-label="New user password" autoComplete="new-password" />
              <label className="check"><input type="checkbox" checked={nu.isAdmin} onChange={(e) => setNu({ ...nu, isAdmin: e.target.checked })} /> Admin</label>
              <button className="btn primary" onClick={async () => { try { await api('admin/users', { body: nu }); setNu({ name: '', email: '', password: '', isAdmin: false }); load(); toast('User created.', 'success'); } catch (e) { toast((e as Error).message, 'error'); } }}><Plus size={13} /> Create user</button>
            </div>
            <table className="grid">
              <thead><tr><th>User</th><th>Projects</th><th>Joined</th><th>Admin</th><th>Active</th><th /></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><div className="row"><span className="avatar" style={{ background: u.color }}>{u.name[0]}</span><div>{u.name}<div className="faint" style={{ fontSize: 12 }}>{u.email}</div></div></div></td>
                    <td>{u.projects}</td>
                    <td>{new Date(u.createdAt).toLocaleDateString()}</td>
                    <td><input type="checkbox" className="toggle" checked={u.isAdmin} disabled={u.id === me.id} onChange={(e) => patch(u.id, { isAdmin: e.target.checked })} aria-label={`Admin: ${u.name}`} /></td>
                    <td><input type="checkbox" className="toggle" checked={!u.disabled} disabled={u.id === me.id} onChange={(e) => patch(u.id, { disabled: !e.target.checked })} aria-label={`Active: ${u.name}`} /></td>
                    <td>
                      <div className="row">
                        <button className="btn small" onClick={() => useStore.setState({ modal: { kind: 'prompt', title: `Reset password for ${u.name}`, label: 'New password (8+ characters)', value: '', okLabel: 'Reset', onSubmit: (pw) => void patch(u.id, { password: pw }) } })}>Reset password</button>
                        {u.id !== me.id && <button className="icon-btn" aria-label={`Delete ${u.name}`} onClick={() => useStore.setState({ modal: { kind: 'confirm', title: `Delete ${u.name}?`, body: 'Their account and every project they own will be deleted.', danger: true, okLabel: 'Delete user', onOk: async () => { await api(`admin/users/${u.id}`, { method: 'DELETE' }); load(); } } })}><Trash2 size={13} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <h2 style={{ margin: 0 }}><GraduationCap size={18} /> Classes & teams</h2>
        <p className="muted" style={{ margin: 0 }}>Groups let a teacher or team lead share projects with many people at once. Teachers and leads get editor and revision-admin access to every project shared with the group.</p>
        <div className="card row">
          <input placeholder="Group name (e.g. Screenwriting 101)" value={ng.name} onChange={(e) => setNg({ ...ng, name: e.target.value })} className="grow" aria-label="Group name" />
          <select value={ng.kind} onChange={(e) => setNg({ ...ng, kind: e.target.value })} aria-label="Group kind">
            <option value="class">Class</option>
            <option value="team">Team</option>
          </select>
          <button className="btn primary" onClick={async () => { await api('groups', { body: ng }); setNg({ name: '', kind: 'class' }); load(); }} disabled={!ng.name}><Plus size={13} /> Create group</button>
        </div>
        {groups.map((g) => (
          <div key={g.id} className="card col">
            <div className="row">
              <strong className="grow">{g.name} <span className="pill">{g.kind}</span></strong>
              <button className="icon-btn" aria-label={`Delete group ${g.name}`} onClick={async () => { await api(`groups/${g.id}`, { method: 'DELETE' }); load(); }}><Trash2 size={13} /></button>
            </div>
            <div className="row wrap" style={{ fontSize: 13 }}>
              {g.members.map((m) => (
                <span key={m.id} className="pill">
                  {m.name} · {m.role}
                  <button className="link" aria-label={`Remove ${m.name}`} onClick={async () => { await api(`groups/${g.id}/members/${m.id}`, { method: 'DELETE' }); load(); }}>×</button>
                </span>
              ))}
            </div>
            <div className="row">
              <input placeholder="Add members by email (comma separated)" value={emails[g.id] || ''} onChange={(e) => setEmails({ ...emails, [g.id]: e.target.value })} className="grow" aria-label={`Add members to ${g.name}`} />
              <button className="btn small" onClick={async () => { const r = await api<{ added: string[]; missing: string[] }>(`groups/${g.id}/members`, { body: { emails: (emails[g.id] || '').split(','), role: g.kind === 'class' ? 'student' : 'member' } }); setEmails({ ...emails, [g.id]: '' }); toast(`Added ${r.added.length}${r.missing.length ? `; no account for ${r.missing.join(', ')}` : ''}`); load(); }}>Add</button>
              <button className="btn small" onClick={async () => { await api(`groups/${g.id}/members`, { body: { emails: (emails[g.id] || '').split(','), role: g.kind === 'class' ? 'teacher' : 'lead' } }); setEmails({ ...emails, [g.id]: '' }); load(); }}>Add as {g.kind === 'class' ? 'teacher' : 'lead'}</button>
            </div>
            {g.projects.length > 0 && <div className="faint" style={{ fontSize: 12 }}>Shared projects: {g.projects.map((p) => p.name).join(', ')}</div>}
          </div>
        ))}
      </div>
      <Modals />
      <Toasts />
    </div>
  );
}
