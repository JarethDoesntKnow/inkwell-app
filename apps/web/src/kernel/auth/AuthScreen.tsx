import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';

export function Brand() {
  return <img src="/icon.svg" alt="" className="brand-mark" />;
}

export function AuthScreen({ mode, onDone }: { mode: 'setup' | 'login' | 'signup'; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [registration, setRegistration] = useState('open');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState(mode);
  useEffect(() => {
    setM(mode);
  }, [mode]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (m === 'setup') await api('setup', { body: { email, name, password, registration } });
      else if (m === 'signup') await api('auth/signup', { body: { email, name, password, invite: sessionStorage.getItem('inkwell:invite') || undefined } });
      else await api('auth/login', { body: { email, password } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit} aria-labelledby="auth-title">
        <h1 id="auth-title">
          <Brand /> {m === 'setup' ? 'Welcome to Inkwell' : m === 'signup' ? 'Create your account' : 'Sign in to Inkwell'}
        </h1>
        {m === 'setup' && <p className="muted" style={{ margin: 0 }}>First-run setup: create the administrator account for this server.</p>}
        {m !== 'login' && (
          <label className="field">
            <span>Name</span>
            <input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Your name" />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" autoFocus />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete={m === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={m === 'login' ? 1 : 8} placeholder={m === 'login' ? '' : 'At least 8 characters'} />
        </label>
        {m === 'setup' && (
          <label className="field">
            <span>Who can create accounts?</span>
            <select value={registration} onChange={(e) => setRegistration(e.target.value)}>
              <option value="open">Anyone who can reach this server</option>
              <option value="invite">Only people with an invite link</option>
              <option value="closed">Only administrators (create users manually)</option>
            </select>
          </label>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="btn primary" aria-disabled={busy} aria-busy={busy} type="submit" style={{ justifyContent: 'center' }}>
          {busy ? 'Please wait…' : m === 'setup' ? 'Create administrator' : m === 'signup' ? 'Create account' : 'Sign in'}
        </button>
        {m === 'login' && (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            No account?{' '}
            <a href="/signup" onClick={(e) => { e.preventDefault(); history.pushState(null, '', '/signup' + location.search); setM('signup'); }}>
              Create one
            </a>
          </p>
        )}
        {m === 'signup' && (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Already have an account?{' '}
            <a href="/login" onClick={(e) => { e.preventDefault(); history.pushState(null, '', '/login' + location.search); setM('login'); }}>
              Sign in
            </a>
          </p>
        )}
      </form>
    </div>
  );
}
