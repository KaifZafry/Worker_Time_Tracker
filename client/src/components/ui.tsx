import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { ApiError } from '../lib/api';

export const inputCls =
  'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 shadow-card transition-colors placeholder:text-slate-400 hover:border-slate-300 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 dark:border-white/10 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-white/20';
export const primaryBtn =
  'rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-card transition-all duration-150 hover:bg-blue-700 hover:shadow-lift active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50';
export const secondaryBtn =
  'rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 shadow-card transition-all duration-150 hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';
export const cardCls = 'rounded-2xl border border-slate-200 bg-white shadow-card dark:border-white/10 dark:bg-slate-800';
/** Card that responds to hover; use on clickable cards. */
export const cardHoverCls = `${cardCls} transition-all duration-200 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-lift dark:hover:border-blue-400/40`;
export const sectionHeading = 'text-[11px] font-semibold uppercase tracking-wider';

export function Avatar({ name, muted, size = 'md' }: { name: string; muted?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  const dim = size === 'sm' ? 'h-8 w-8 text-[10px]' : size === 'lg' ? 'h-11 w-11 text-sm' : 'h-9 w-9 text-[11px]';
  return (
    <div className={`flex ${dim} shrink-0 items-center justify-center rounded-full bg-blue-50 font-semibold text-blue-700 ring-1 ring-blue-100 dark:bg-blue-500/20 dark:text-blue-200 dark:ring-white/10 ${muted ? 'opacity-60' : ''}`}>
      {initials}
    </div>
  );
}

export const StatusDot = ({ active }: { active: boolean }) => (
  <span className={`inline-block h-2 w-2 rounded-full ${active ? 'bg-emerald-500 shadow-[0_0_0_3px_rgba(29,165,117,0.18)]' : 'bg-slate-300'}`} />
);

const BADGE_TONES = {
  neutral: 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
  success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  warning: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  danger: 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400',
  brand: 'bg-blue-50 text-blue-700 dark:bg-blue-500/20 dark:text-blue-200',
};
export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof BADGE_TONES; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${BADGE_TONES[tone]}`}>{children}</span>;
}

export const Skeleton = ({ className = '' }: { className?: string }) => <div aria-hidden className={`skeleton ${className}`} />;

export function EmptyState({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      {icon && <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-200">{icon}</div>}
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{title}</p>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Page title block shared by every admin screen. `children` is the action area. */
export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-bold tracking-tight text-slate-800 dark:text-white">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function FormCard({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className={`${cardCls} mb-4 space-y-3 p-4`}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{title}</span>
        <button onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"><X size={14} /></button>
      </div>
      {children}
    </div>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700 dark:bg-red-500/10 dark:text-red-400">{error instanceof ApiError ? error.message : 'Something went wrong'}</p>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass a fresh closure every render; a ref keeps the effect (and the focus move) to once per open.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Move focus into the dialog, close on Escape, and hand focus back to whatever opened it.
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className={`w-full ${wide ? 'max-w-md' : 'max-w-sm'} space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-pop outline-none dark:border-white/10 dark:bg-slate-800`}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold tracking-tight">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"><X size={14} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const Loading = () => (
  <div role="status" aria-label="Loading" className="space-y-3">
    <Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" />
    <span className="sr-only">Loading…</span>
  </div>
);
