'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const res = await fetch('/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
    });
    setBusy(false);
    if (res.ok) return router.replace('/');
    const body = await res.json().catch(() => ({}));
    setError(res.status === 401 ? 'Invalid email or password' : (body.message ?? 'Login failed'));
  }

  return (
    <main className="login">
      <h1>Workspace assistant</h1>
      <form onSubmit={submit} className="card stack">
        <label>
          Email
          <input name="email" type="email" defaultValue="demo@example.com" required />
        </label>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
        {error && <p className="error">{error}</p>}
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="muted">Demo account: demo@example.com / demo1234</p>
      </form>
    </main>
  );
}
