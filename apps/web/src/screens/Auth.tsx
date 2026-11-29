import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, errorText } from '../lib/api';
import { afterLogin } from '../lib/store';
import { Field } from '../components/ui';

function AuthShell({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="stack">
        <div className="logo">mise</div>
        <h1>{title}</h1>
        {sub && <p className="soft">{sub}</p>}
      </div>
      {children}
    </main>
  );
}

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

export function Login() {
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [needsSetup, setNeedsSetup] = useState(false);
  useEffect(() => {
    api<{ needsSetup: boolean }>('/api/setup/status').then((r) => setNeedsSetup(r.needsSetup), () => undefined);
  }, []);
  const { busy, error, submit } = useSubmit(async () => {
    await api('/api/auth/login', { body: { email, password } });
    await afterLogin();
    nav('/', { replace: true });
  });
  if (needsSetup) return <Setup />;
  return (
    <AuthShell title="Sign in" sub="Your household kitchen.">
      <form className="stack lg" onSubmit={submit}>
        <Field label="Email">
          <input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <p role="alert" className="card bad small">{error}</p>}
        <button className="btn block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="small soft center">
          Got an invite code? <Link to="/join">Join your household</Link>
        </p>
        <p className="tiny soft center">Forgotten password? The household admin can reset it from the server with the reset-password command (see the README).</p>
      </form>
    </AuthShell>
  );
}

function Setup() {
  const nav = useNavigate();
  const [f, setF] = useState({ householdName: '', displayName: '', email: '', password: '' });
  const { busy, error, submit } = useSubmit(async () => {
    await api('/api/setup', { body: f });
    await afterLogin();
    nav('/', { replace: true });
  });
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <AuthShell title="Set up Mise" sub="Create your household and the first account. You'll invite the second person from Settings.">
      <form className="stack lg" onSubmit={submit}>
        <Field label="Household name">
          <input className="input" required placeholder="Home" value={f.householdName} onChange={up('householdName')} />
        </Field>
        <Field label="Your name">
          <input className="input" required autoComplete="given-name" value={f.displayName} onChange={up('displayName')} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" required autoComplete="email" value={f.email} onChange={up('email')} />
        </Field>
        <Field label="Password" hint="At least 10 characters.">
          <input className="input" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={up('password')} />
        </Field>
        {error && <p role="alert" className="card bad small">{error}</p>}
        <button className="btn block" disabled={busy}>
          {busy ? 'Setting up…' : 'Create household'}
        </button>
      </form>
    </AuthShell>
  );
}

export function Join() {
  const nav = useNavigate();
  const [f, setF] = useState({ code: new URLSearchParams(location.search).get('code') ?? '', displayName: '', email: '', password: '' });
  const { busy, error, submit } = useSubmit(async () => {
    await api('/api/auth/join', { body: f });
    await afterLogin();
    nav('/', { replace: true });
  });
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <AuthShell title="Join your household" sub="Enter the invite code from the other person's Settings screen.">
      <form className="stack lg" onSubmit={submit}>
        <Field label="Invite code">
          <input className="input" required autoCapitalize="characters" value={f.code} onChange={up('code')} style={{ letterSpacing: '0.12em', fontWeight: 600 }} />
        </Field>
        <Field label="Your name">
          <input className="input" required value={f.displayName} onChange={up('displayName')} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" required autoComplete="email" value={f.email} onChange={up('email')} />
        </Field>
        <Field label="Password" hint="At least 10 characters.">
          <input className="input" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={up('password')} />
        </Field>
        {error && <p role="alert" className="card bad small">{error}</p>}
        <button className="btn block" disabled={busy}>
          {busy ? 'Joining…' : 'Join'}
        </button>
        <p className="small soft center">
          <Link to="/login">Back to sign in</Link>
        </p>
      </form>
    </AuthShell>
  );
}
