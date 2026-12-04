import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { Brand } from '../../kernel/auth/AuthScreen.js';

export function InviteScreen({ token, loggedIn }: { token: string; loggedIn: boolean }) {
  const [info, setInfo] = useState<{ name: string; role: string; inviter?: string } | null>(null);
  const [error, setError] = useState('');
  const [pw, setPw] = useState('');
  const [needPw, setNeedPw] = useState<string | null>(null);
  useEffect(() => {
    sessionStorage.setItem('inkwell:invite', token);
    api<{ invite: { name: string; role: string; inviter?: string } }>(`invites/${token}`).then((r) => setInfo(r.invite), (e) => setError(e.message));
  }, [token]);
  const accept = async () => {
    try {
      const r = await api<{ projectId: string; hasPassword: boolean }>(`invites/${token}/accept`, { body: {} });
      if (r.hasPassword) setNeedPw(r.projectId);
      else location.assign(`/p/${r.projectId}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const unlock = async () => {
    try {
      await api(`projects/${needPw}/unlock`, { body: { password: pw } });
      location.assign(`/p/${needPw}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="auth">
      <div className="auth-card">
        <h1>
          <Brand /> You're invited
        </h1>
        {info && (
          <p style={{ margin: 0 }}>
            {info.inviter || 'Someone'} invited you to <strong>{info.name}</strong> as <strong>{info.role}</strong>.
          </p>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        {needPw ? (
          <>
            <label className="field">
              <span>This project is password protected</span>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
            </label>
            <button className="btn primary" onClick={unlock}>Unlock project</button>
          </>
        ) : loggedIn ? (
          <button className="btn primary" onClick={accept} disabled={!info}>
            Join project
          </button>
        ) : (
          <div className="row">
            <a className="btn primary" href={`/signup?next=/invite/${token}`}>Create account</a>
            <a className="btn" href={`/login?next=/invite/${token}`}>Sign in</a>
          </div>
        )}
      </div>
    </div>
  );
}
