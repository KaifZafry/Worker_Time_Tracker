import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { ApiError } from '../lib/api';

export const inputCls =
  'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100';
export const primaryBtn =
  'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50';
export const cardCls = 'rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800';

export function Avatar({ name, muted }: { name: string; muted?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
  return (
    <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[11px] font-semibold text-slate-500 ${muted ? 'opacity-60' : ''}`}>
      {initials}
    </div>
  );
}

export const StatusDot = ({ active }: { active: boolean }) => (
  <span className={`inline-block h-2 w-2 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-200'}`} />
);

export function FormCard({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className={`${cardCls} mb-4 space-y-3 p-4`}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</span>
        <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
      </div>
      {children}
    </div>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="text-xs text-red-500">{error instanceof ApiError ? error.message : 'Something went wrong'}</p>;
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
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className={`w-full ${wide ? 'max-w-md' : 'max-w-sm'} space-y-3 rounded-2xl bg-white p-5 shadow-xl outline-none dark:bg-slate-800`}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const Loading = () => <p className="text-xs text-slate-400">Loading…</p>;
