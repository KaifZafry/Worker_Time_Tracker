import { Bell, Briefcase, FileText, LayoutDashboard, LogOut, Menu, Moon, Settings, Sun, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Avatar } from '../components/ui';
import { useDashboard } from '../lib/dashboardApi';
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

/** Notification bell: count of open Attention items (shares the dashboard query, so no extra request). */
function AttentionBell() {
  const dash = useDashboard();
  const count = dash.data?.attention.length ?? 0;
  return (
    <Link
      to="/admin"
      aria-label={count ? `${count} items need attention` : 'No items need attention'}
      className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 shadow-card transition-colors hover:border-slate-300 hover:text-slate-700 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300"
    >
      <Bell size={16} />
      {count > 0 && (
        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white ring-2 ring-page dark:ring-slate-950">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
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
    <div className="flex min-h-[100dvh] bg-page dark:bg-slate-950">
      <div
        aria-hidden
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-30 bg-slate-950/50 transition-opacity duration-200 lg:hidden ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      />
      <aside
        id="admin-sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex h-[100dvh] w-64 shrink-0 flex-col overflow-y-auto bg-sidebar px-3 py-5 text-slate-300 shadow-pop transition-transform duration-200 lg:sticky lg:top-0 lg:translate-x-0 lg:shadow-none ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-2 pb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500 text-sm font-extrabold text-white shadow-lift">W</div>
            <div>
              <div className="text-sm font-bold leading-none tracking-tight text-white">WSN TimeTracker</div>
              <div className="mt-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">Workforce admin</div>
            </div>
          </div>
          <button onClick={() => setOpen(false)} aria-label="Close menu" className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white lg:hidden">
            <X size={18} />
          </button>
        </div>
        <div className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Workspace</div>
        <nav aria-label="Main" className="space-y-1">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150 ${
                  isActive ? 'bg-sidebar-active text-white shadow-card' : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={17} className={isActive ? 'text-blue-300' : 'text-slate-400 transition-colors group-hover:text-slate-200'} />
                  {label}
                  {isActive && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-blue-300" />}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-2 pt-6">
          <button
            onClick={toggleDark}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/5 hover:text-white"
          >
            {dark ? <Sun size={15} /> : <Moon size={15} />}
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
          <div className="flex items-center gap-3 rounded-xl bg-white/5 p-3">
            <Avatar name={user?.name ?? ''} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-white">{user?.name}</div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Administrator</div>
            </div>
            <button
              onClick={signOut}
              title="Sign out"
              className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              <LogOut size={15} />
              <span className="sr-only">Sign out</span>
            </button>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-page/90 px-4 py-3 backdrop-blur sm:px-6 dark:border-white/10 dark:bg-slate-950/90">
          <button
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            aria-expanded={open}
            aria-controls="admin-sidebar"
            className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 shadow-card hover:bg-slate-50 lg:hidden dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
          >
            <Menu size={18} />
          </button>
          <span className="text-sm font-bold tracking-tight text-slate-800 lg:hidden dark:text-white">WSN TimeTracker</span>
          <div className="ml-auto flex items-center gap-3">
            <AttentionBell />
            <div className="hidden items-center gap-2 sm:flex">
              <Avatar name={user?.name ?? ''} size="sm" />
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>
            </div>
          </div>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-[1400px] flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
