import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { homeFor, useAuth } from '../auth/AuthContext';
import { ApiError } from '../lib/api';

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to={homeFor(user.role)} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(email, password);
      navigate(homeFor(u.role), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-worker-bg px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-3">
        <div className="mb-6 text-center">
          <div className="text-2xl font-extrabold text-white">WSN</div>
          <div className="text-xs text-worker-muted">TimeTracker</div>
        </div>
        <input
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          className="w-full rounded-lg border border-worker-line bg-worker-card px-3 py-3 text-sm text-white placeholder:text-worker-muted focus:border-slate-400 focus:outline-none"
        />
        <input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          className="w-full rounded-lg border border-worker-line bg-worker-card px-3 py-3 text-sm text-white placeholder:text-worker-muted focus:border-slate-400 focus:outline-none"
        />
        {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        <button
          disabled={busy}
          className="w-full rounded-lg bg-white py-3 text-sm font-bold text-slate-900 disabled:opacity-60"
        >
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
