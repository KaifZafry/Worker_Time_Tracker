import { useEffect, useRef, type ReactNode } from 'react';
import { usePickerJobs, usePickerTypes } from '../lib/workerApi';

type Task = { jobId: string; workTypeId: string };
type Option = { id: string; name: string };
const selectCls = 'w-field';

/** Bottom sheet on phones, centred dialog on larger screens. */
export function WorkerSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); opener?.focus?.(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#02040c]/80 sm:items-center sm:p-4">
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className="max-h-[92dvh] w-full max-w-md space-y-5 overflow-y-auto rounded-t-3xl border border-white/[0.1] bg-[#0c1428] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-left text-white outline-none sm:rounded-3xl sm:p-6">
        <h2 className="text-xl font-semibold tracking-[-0.01em]">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Job and work type pickers. `current` stays selectable even if it is no longer offered to workers. */
export function TaskSelects({ value, onChange, jobLabel, typeLabel, current }: {
  value: Task; onChange: (v: Task) => void; jobLabel: string; typeLabel: string; current?: { job: Option; workType: Option };
}) {
  const jobs = usePickerJobs(true);
  const types = usePickerTypes(true);
  const withCurrent = (list: Option[] | undefined, extra?: Option) => (extra && !list?.some((o) => o.id === extra.id) ? [extra, ...(list ?? [])] : list ?? []);
  return (
    <div className="space-y-4">
      <label className="w-label">{jobLabel}
        <select value={value.jobId} onChange={(e) => onChange({ ...value, jobId: e.target.value })} className={selectCls}>
          <option value="">{jobs.isLoading ? 'Loading…' : 'Select job'}</option>
          {withCurrent(jobs.data, current?.job).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
      </label>
      <label className="w-label">{typeLabel}
        <select value={value.workTypeId} onChange={(e) => onChange({ ...value, workTypeId: e.target.value })} className={selectCls}>
          <option value="">{types.isLoading ? 'Loading…' : 'Select work type'}</option>
          {withCurrent(types.data, current?.workType).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
    </div>
  );
}
