import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cardCls, ErrorText, inputCls, secondaryBtn } from '../../components/ui';
import { api } from '../../lib/api';

interface Correction {
  id: string; worker: string; reason: string; startedLocal: string | null; endedLocal: string | null;
  from: { job: string; workType: string }; to: { job: string; workType: string };
}
interface Lock { lockedThrough: string | null; history: { lockedThrough: string | null; note: string; at: string; by: string }[] }

function CorrectionRow({ c }: { c: Correction }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (action: 'approve' | 'reject') => api(`/admin/task-corrections/${c.id}/${action}`, { method: 'POST', body: { note: note.trim() } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
  return (
    <li className="space-y-2 border-t border-amber-200 py-3 text-xs">
      <p className="font-semibold">{c.worker} · {c.startedLocal?.replace('T', ' ')} → {c.endedLocal?.slice(11)}</p>
      <p>{c.from.job} — {c.from.workType} → <b>{c.to.job} — {c.to.workType}</b></p>
      <p>Reason: {c.reason}</p>
      <input className={inputCls} aria-label="Decision note" placeholder="Decision note (required)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      <ErrorText error={decide.error} />
      <div className="flex gap-2">
        <button className={secondaryBtn} disabled={!note.trim() || decide.isPending} onClick={() => decide.mutate('approve')}>Approve</button>
        <button className={secondaryBtn} disabled={!note.trim() || decide.isPending} onClick={() => decide.mutate('reject')}>Reject</button>
      </div>
    </li>
  );
}

/** Worker corrections to finalized payroll. Hidden while there is nothing to decide. */
export function TaskCorrectionsPanel() {
  const list = useQuery({ queryKey: ['admin', 'task-corrections'], queryFn: async () => (await api<{ corrections: Correction[] }>('/admin/task-corrections')).corrections });
  if (list.isError) return <ErrorText error={list.error} />;
  if (!list.data?.length) return null;
  return (
    <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
      <h2 className="text-sm font-semibold">Task corrections awaiting approval ({list.data.length})</h2>
      <p className="mt-1 text-xs">These change the job or work type only. Hours and pay stay as finalized.</p>
      <ul>{list.data.map((c) => <CorrectionRow key={c.id} c={c} />)}</ul>
    </section>
  );
}

export function PayrollPanel() {
  const qc = useQueryClient();
  const lock = useQuery({ queryKey: ['admin', 'payroll-lock'], queryFn: () => api<Lock>('/admin/payroll-lock') });
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (lockedThrough: string | null) => api<Lock>('/admin/payroll-lock', { method: 'PUT', body: { lockedThrough, note: note.trim() } }),
    onSuccess: () => { setNote(''); setDate(''); return qc.invalidateQueries({ queryKey: ['admin'] }); },
  });
  const current = lock.data?.lockedThrough;
  return (
    <section className={`${cardCls} mb-4 p-3 text-xs text-slate-600 dark:text-slate-300`}>
      <button className="text-sm font-semibold" onClick={() => setOpen(!open)} aria-expanded={open}>{current ? `Payroll finalized through ${current}` : 'No payroll finalized'}</button>
      {open && <div className="mt-3 space-y-3">
        <p>Time in a finalized period cannot be added or edited, and worker task corrections need approval.</p>
        <div className="flex flex-wrap gap-2">
          <input type="date" aria-label="Finalize payroll through" className={`${inputCls} !w-auto`} value={date} onChange={(e) => setDate(e.target.value)} />
          <input aria-label="Payroll lock note" placeholder="Note (required)" maxLength={200} className={`${inputCls} !w-64`} value={note} onChange={(e) => setNote(e.target.value)} />
          <button className={secondaryBtn} disabled={!date || !note.trim() || save.isPending} onClick={() => save.mutate(date)}>Finalize through date</button>
          {current && <button className={secondaryBtn} disabled={!note.trim() || save.isPending} onClick={() => { if (window.confirm('Reopen all finalized payroll?')) save.mutate(null); }}>Reopen all</button>}
        </div>
        <ErrorText error={lock.error ?? save.error} />
        <ul>{lock.data?.history.map((h) => <li key={h.at}>{new Date(h.at).toLocaleString()} · {h.by}: {h.lockedThrough ? `through ${h.lockedThrough}` : 'reopened'} — {h.note}</li>)}</ul>
      </div>}
    </section>
  );
}
