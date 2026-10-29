import { Briefcase, FileText, LayoutDashboard, Moon, Settings, Sun, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useRealtime } from '../lib/realtime';

const NAV: { to: string; label: string; icon: LucideIcon; end?: boolean }[] = [
  { to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/admin/timesheets', label: 'Timesheets', icon: FileText },
  { to: '/admin/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/admin/manage', label: 'Manage', icon: Settings },
];

function useDarkMode() {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('wt_dark') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('wt_dark', dark ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
    return () => document.documentElement.classList.remove('dark');
  }, [dark]);
  return [dark, () => setDark((d) => !d)] as const;
}

export function AdminLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  useRealtime();
  const [dark, toggleDark] = useDarkMode();

  const signOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="flex min-h-screen bg-page dark:bg-slate-900">
      <aside className="sticky top-0 flex h-screen w-44 shrink-0 flex-col bg-sidebar px-2 py-4 text-slate-300 sm:w-52">
        <div className="px-3 pb-4">
          <div className="text-base font-bold leading-none text-white">WSN</div>
          <div className="mt-1 text-[11px] text-slate-500">TimeTracker</div>
        </div>
        <nav className="space-y-1">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-3 text-xs">
          <button onClick={toggleDark} className="flex items-center gap-2 text-slate-500 hover:text-slate-300">
            {dark ? <Sun size={14} /> : <Moon size={14} />}
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
          <div>
            <div className="font-semibold text-white">{user?.name}</div>
            <button onClick={signOut} className="mt-0.5 text-slate-500 hover:text-slate-300">
              Sign out
            </button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 sm:p-6">
        <Outlet />
      </main>
    </div>
  );
}
