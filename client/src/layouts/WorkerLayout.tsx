import { Clock, ListTodo, Settings } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useRealtime } from '../lib/realtime';

const TABS = [
  { to: '/worker', label: 'Clock', icon: Clock, end: true },
  { to: '/worker/history', label: 'History', icon: ListTodo },
];

export function WorkerLayout() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  useRealtime();

  const signOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-worker-bg text-white">
      <header className="flex items-center justify-between border-b border-white/5 px-4 py-3">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-extrabold tracking-tight">WSN</span>
          <span className="text-xs text-worker-muted">TimeTracker</span>
        </div>
        <div className="flex items-center gap-4 text-xs text-worker-muted">
          {/* Gear: target/behaviour is not specified in the reference (see docs/OPEN_QUESTIONS.md Q9). */}
          <button aria-label="Settings" disabled className="cursor-default opacity-80">
            <Settings size={16} />
          </button>
          <button onClick={signOut} className="hover:text-white">
            Sign out
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 py-6">
        <Outlet />
      </main>

      <nav className="sticky bottom-0 grid grid-cols-2 border-t border-white/5 bg-worker-bg pb-[env(safe-area-inset-bottom)]">
        {TABS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex flex-col items-center gap-1 py-3 text-[10px] font-semibold uppercase tracking-wide ${
                isActive ? 'text-white' : 'text-worker-muted'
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
