import { Clock, ListTodo, Settings } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useRealtime } from '../lib/realtime';
import { OfflineWorkerProvider, useOfflineWorker } from '../lib/OfflineWorker';
import { exportOfflineBackup, recoverLegacyQueue } from '../lib/offlineAttendance';
import { useState } from 'react';

const TABS = [
  { to: '/worker', label: 'Clock', icon: Clock, end: true },
  { to: '/worker/history', label: 'History', icon: ListTodo },
];

export function WorkerLayout() {
  const { user } = useAuth();
  return user ? <OfflineWorkerProvider key={user.id} accountId={user.id}><WorkerShell /></OfflineWorkerProvider> : null;
}

function WorkerShell() {
  const { logout } = useAuth();
  const offline = useOfflineWorker();
  const [recoveryError, setRecoveryError] = useState('');
  const navigate = useNavigate();
  useRealtime();

  const signOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const exportPending = async () => {
    if (!offline?.snapshot) return;
    const backup = await exportOfflineBackup(offline.snapshot.accountId);
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'wsn-pending-attendance.json'; link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#070d19] bg-[linear-gradient(rgba(255,255,255,0.015)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.015)_1px,transparent_1px),radial-gradient(ellipse_at_top_left,rgba(25,61,115,0.22),transparent_60%)] bg-[size:72px_72px,72px_72px,auto] text-white">
      <header className="flex items-center justify-between border-b border-white/5 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-xs font-extrabold tracking-tight text-slate-900">W</span>
          <div><span className="block text-sm font-bold leading-none tracking-tight">WSN</span>
          <span className="mt-1 block text-[10px] text-slate-400">TimeTracker</span></div>
        </div>
        <div className="flex items-center gap-4 text-xs text-worker-muted">
          {/* Gear: target/behaviour is not specified in the reference (see docs/OPEN_QUESTIONS.md Q9). */}
          <button aria-label="Settings" disabled className="cursor-default opacity-80">
            <Settings size={16} />
          </button>
          <button onClick={signOut} disabled={!offline?.reachable} title={!offline?.reachable ? 'Connect to sign out securely' : undefined} className="hover:text-white disabled:opacity-50">
            Sign out
          </button>
        </div>
      </header>

      <div role="status" className="border-b border-white/5 px-4 py-2.5 text-center text-xs leading-5 text-slate-400">
        {offline?.reachable ? 'Online' : 'Offline'} · {offline?.state === 'syncing' ? 'Synchronizing' : offline?.state === 'needs-review' ? 'Needs review — rejected attendance remains saved on this device' : offline?.state === 'under-review' ? 'Under review — attendance remains saved on this device' : offline?.state === 'authentication-required' ? 'Sign in again to synchronize' : offline?.state === 'failed' ? 'Synchronization failed' : offline?.events.length ? 'Saved on this device · Pending synchronization' : offline?.state === 'closed' ? 'Administratively closed — acknowledgment received' : offline?.state === 'resolved' ? 'Corrected — acknowledgment received' : offline?.state === 'synced' ? 'Synchronized' : 'Checking synchronization'} · {offline?.events.length ?? 0} pending events
        {(offline?.state === 'needs-review' || offline?.state === 'under-review') && <>
          <button className="ml-2 underline" onClick={() => window.dispatchEvent(new Event('wsn-sync-retry'))}>Retry synchronization</button>
          <button className="ml-2 underline" onClick={() => void exportPending().catch(() => setRecoveryError('Could not export the records. They remain on this device.'))}>Download pending records for review</button>
          {offline.events.some((event) => !event.deviceId || !event.sessionId) && <button className="ml-2 underline" onClick={async () => {
            try { setRecoveryError(''); await recoverLegacyQueue(offline.snapshot!.accountId); window.dispatchEvent(new Event('wsn-legacy-recovered')); }
            catch (error) { setRecoveryError(error instanceof Error ? error.message : 'Recovery failed; records remain on this device.'); }
          }}>Recover compatible legacy records</button>}
        </>}
        {recoveryError && <p role="alert" className="mt-1 text-red-300">{recoveryError}</p>}
      </div>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <nav className="sticky bottom-0 grid grid-cols-2 border-t border-white/10 bg-worker-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl">
        {TABS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex min-h-16 flex-col items-center justify-center gap-1.5 py-3 text-[10px] font-semibold uppercase tracking-wider ${
                isActive ? 'text-white' : 'text-slate-400'
              }`
            }
          >
            <Icon size={16} />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
