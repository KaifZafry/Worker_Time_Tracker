import { CalendarDays, Clock, LogOut, Settings } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useRealtime } from '../lib/realtime';
import { OfflineWorkerProvider, useOfflineWorker } from '../lib/OfflineWorker';
import { exportOfflineBackup, recoverLegacyQueue } from '../lib/offlineAttendance';
import { useState } from 'react';

const TABS = [
  { to: '/worker', label: 'Clock', icon: Clock, end: true },
  { to: '/worker/history', label: 'History', icon: CalendarDays },
];

export function WorkerLayout() {
  const { user } = useAuth();
  return user ? <OfflineWorkerProvider key={user.id} accountId={user.id}><WorkerShell /></OfflineWorkerProvider> : null;
}

function WorkerShell() {
  const { logout, user } = useAuth();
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

  const attention = offline?.state === 'needs-review' || offline?.state === 'under-review' || offline?.state === 'authentication-required' || offline?.state === 'failed';
  const waiting = !offline?.reachable || !!offline.events.length;

  return (
    <div className="worker-app min-h-[100dvh]">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-2xl flex-col px-4 sm:px-6">
        <header className="flex items-center justify-between py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 items-center rounded-lg border border-white/[0.12] bg-[#0c1428] px-2.5 text-[13px] font-bold tracking-wide text-white">WSN</span>
            <span className="text-[15px] font-medium text-worker-soft">TimeTracker</span>
          </div>
          <div className="flex items-center gap-1 text-sm text-worker-muted">
            {/* Gear: target/behaviour is not specified in the reference (see docs/OPEN_QUESTIONS.md Q9). */}
            <button aria-label="Settings" disabled className="flex h-11 w-11 cursor-default items-center justify-center opacity-60">
              <Settings size={18} />
            </button>
            <button onClick={signOut} disabled={!offline?.reachable} title={!offline?.reachable ? 'Connect to sign out securely' : undefined} className="flex min-h-11 items-center gap-2 rounded-lg px-2 transition-colors hover:text-white disabled:opacity-50">
              <LogOut size={17} aria-hidden="true" />Sign out
            </button>
          </div>
        </header>

        <div role="status" className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] leading-5 ${attention ? 'border-worker-warn/40 bg-worker-warn/10 text-[#ffd0ad]' : 'border-white/[0.07] bg-white/[0.03] text-worker-soft'}`}>
          <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${attention || waiting ? 'bg-worker-warn' : 'bg-worker-go'}`} />
          <div className="min-w-0 flex-1">
            <p>{offline?.reachable ? 'Online' : 'Offline'} · {offline?.state === 'syncing' ? 'Syncing' : offline?.state === 'needs-review' ? 'Needs Review — rejected attendance remains saved on this device' : offline?.state === 'under-review' ? 'Needs Review — under administrator review; attendance remains saved on this device' : offline?.state === 'authentication-required' ? 'Sign in again to synchronize' : offline?.state === 'failed' ? 'Synchronization failed' : offline?.events.length ? `${offline.reachable ? '' : 'Saved Offline · '}Pending Sync` : offline?.state === 'closed' ? 'Administratively closed — acknowledgment received' : offline?.state === 'resolved' ? 'Corrected — acknowledgment received' : offline?.state === 'synced' ? 'All Attendance Synced' : 'Checking synchronization'} · {offline?.events.length ?? 0} pending events</p>
        {(offline?.state === 'needs-review' || offline?.state === 'under-review') && <div className="mt-1 flex flex-wrap gap-x-5">
          <button className="min-h-9 font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white" onClick={() => window.dispatchEvent(new Event('wsn-sync-retry'))}>Retry synchronization</button>
          <button className="min-h-9 font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white" onClick={() => void exportPending().catch(() => setRecoveryError('Could not export the records. They remain on this device.'))}>Download pending records for review</button>
          {offline.events.some((event) => !event.deviceId || !event.sessionId) && <button className="min-h-9 font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white" onClick={async () => {
            try { setRecoveryError(''); await recoverLegacyQueue(offline.snapshot!.accountId); window.dispatchEvent(new Event('wsn-legacy-recovered')); }
            catch (error) { setRecoveryError(error instanceof Error ? error.message : 'Recovery failed; records remain on this device.'); }
          }}>Recover compatible legacy records</button>}
        </div>}
        {recoveryError && <p role="alert" className="mt-1 text-red-300">{recoveryError}</p>}
          </div>
        </div>

        <main className="flex w-full flex-1 flex-col pb-8 pt-6">
          <Outlet context={{ employeeName: user?.name }} />
        </main>

        <nav className="sticky bottom-0 z-10 -mx-4 border-t border-white/[0.08] bg-worker-bg px-4 pb-[env(safe-area-inset-bottom)] sm:-mx-6 sm:px-6">
          <div className="mx-auto grid max-w-sm grid-cols-2">
            {TABS.map(({ to, label, icon: Icon, end }) => (
              <NavLink key={to} to={to} end={end}
                className={({ isActive }) => `relative flex min-h-[64px] flex-col items-center justify-center gap-1 text-[13px] font-medium transition-colors before:absolute before:inset-x-10 before:-top-px before:h-0.5 before:rounded-full ${isActive ? 'text-white before:bg-worker-teal' : 'text-worker-muted hover:text-white'}`}>
                <Icon size={20} aria-hidden="true" />
                {label}
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}
