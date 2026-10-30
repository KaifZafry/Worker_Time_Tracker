import { Briefcase, FileText, LayoutDashboard, Menu, Moon, Settings, Sun, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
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

  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open]);

  return (
    <div className="flex min-h-[100dvh] bg-page dark:bg-slate-900">
      {open && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setOpen(false)} aria-hidden />}
      <aside
        id="admin-sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex h-[100dvh] w-64 shrink-0 flex-col overflow-y-auto bg-sidebar px-2 py-4 text-slate-300 transition-transform duration-200 md:sticky md:top-0 md:w-52 md:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-start justify-between px-3 pb-4">
          <div>
            <div className="text-base font-bold leading-none text-white">WSN</div>
            <div className="mt-1 text-[11px] text-slate-500">TimeTracker</div>
          </div>
          <button onClick={() => setOpen(false)} aria-label="Close menu" className="rounded p-1 text-slate-400 hover:text-white md:hidden">
            <X size={18} />
          </button>
        </div>
        <nav className="space-y-1">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors md:py-2 ${
                  isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-3 pt-4 text-xs">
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
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-page/95 px-4 py-3 backdrop-blur md:hidden dark:border-white/10 dark:bg-slate-900/95">
          <button
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            aria-expanded={open}
            aria-controls="admin-sidebar"
            className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200 dark:text-slate-200 dark:hover:bg-white/10"
          >
            <Menu size={20} />
          </button>
          <span className="text-sm font-bold text-slate-900 dark:text-white">WSN TimeTracker</span>
        </header>
        <main className="min-w-0 flex-1 p-4 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
