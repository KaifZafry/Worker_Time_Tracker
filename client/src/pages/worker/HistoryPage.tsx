import { Check, ChevronDown, ChevronUp, Pencil } from 'lucide-react';
import { useRef, useState } from 'react';
import { TaskSelects, WorkerSheet } from '../../components/TaskForm';
import { formatDay, formatDuration, formatShortDate, formatTime } from '../../lib/format';
import { useCorrectTask, useHistory, type HistoryDay, type HistoryEntry, type HistoryWorkday } from '../../lib/historyApi';
import { useOfflineWorker } from '../../lib/OfflineWorker';

const card = 'w-card';

const CORRECTION: Record<NonNullable<HistoryEntry['correction']>['status'], string> = {
  applied: 'Corrected', approved: 'Correction approved', pending: 'Correction awaiting approval', rejected: 'Correction rejected',
};

function EditTaskSheet({ entry, onClose, onSaved }: { entry: HistoryEntry; onClose: () => void; onSaved: (message: string) => void }) {
  const [task, setTask] = useState({ jobId: entry.jobId, workTypeId: entry.workTypeId });
  const [reason, setReason] = useState('');
  const correct = useCorrectTask();
  const submitting = useRef(false);
  const changed = task.jobId !== entry.jobId || task.workTypeId !== entry.workTypeId;
  const ready = changed && !!task.jobId && !!task.workTypeId && reason.trim().length >= 3;
  const save = () => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    correct.mutate({ id: entry.id, ...task, reason: reason.trim(), expectedVersion: entry.version }, {
      onSuccess: (r) => onSaved(r.status === 'pending' ? 'Correction sent for approval. Your timesheet has not changed yet.' : 'Task corrected.'),
      onSettled: () => { submitting.current = false; },
    });
  };
  return (
    <WorkerSheet title="Edit Task" onClose={onClose}>
      <div className="rounded-xl bg-white/[0.05] p-4 text-sm">
        <p className="text-worker-muted">Recorded as</p>
        <p className="mt-1 text-base font-semibold">{entry.job} — {entry.workType}</p>
      </div>
      <TaskSelects jobLabel="New job" typeLabel="New work type" value={task} onChange={setTask}
        current={{ job: { id: entry.jobId, name: entry.job }, workType: { id: entry.workTypeId, name: entry.workType } }} />
      <label className="w-label">Reason for the correction
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} rows={2} placeholder="For example: picked the wrong job"
          className="w-field" />
      </label>
      <p className="text-sm leading-relaxed text-worker-muted">{entry.needsApproval ? 'Payroll for this day is finalized, so an administrator must approve this change.' : 'Your recorded times and pay do not change.'}</p>
      {correct.error && <p role="alert" className="text-sm text-[#ff9c93]">{correct.error instanceof Error ? correct.error.message : 'Could not save the correction'}</p>}
      <button onClick={save} disabled={!ready || correct.isPending} className="w-btn-light">{correct.isPending ? 'Saving…' : entry.needsApproval ? 'Request Change' : 'Save Changes'}</button>
      <button onClick={onClose} className="w-btn-quiet">Cancel</button>
    </WorkerSheet>
  );
}

function TaskRow({ e, n, tz, online, onEdit }: { e: HistoryEntry; n: number; tz: string; online: boolean; onEdit: () => void }) {
  return (
    <li aria-label={`Task ${n}`} className="relative pb-5 pl-6 last:pb-0 before:absolute before:bottom-[-6px] before:left-[4px] before:top-3 before:w-px before:bg-white/[0.12] last:before:hidden">
      <span aria-hidden="true" className="absolute left-0 top-[7px] h-[9px] w-[9px] rounded-full bg-worker-teal" />
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="break-words text-[15px] font-semibold leading-snug">{e.job} — {e.workType}{e.isTailgate ? ' · Tailgate' : ''}</p>
          <p className="mt-1 text-sm text-worker-muted">{formatTime(e.startedAt, tz)}–{e.endedAt ? formatTime(e.endedAt, tz) : 'Active'}{e.travelMinutes > 0 && ` · +${e.travelMinutes}m travel`}</p>
        </div>
        <b className="shrink-0 text-[15px] font-semibold tabular-nums">{formatDuration(e.minutes)}</b>
      </div>
      {e.correction ? <p className={`mt-1.5 text-sm ${e.correction.status === 'pending' ? 'text-[#ffd0ad]' : e.correction.status === 'rejected' ? 'text-[#ff9c93]' : 'text-worker-go'}`}>
        {CORRECTION[e.correction.status]}: {e.correction.from} → {e.correction.to}{e.correction.note ? ` · ${e.correction.note}` : ''}
      </p> : e.isEdited && <p className="mt-1.5 text-sm text-worker-muted">Edited by an administrator</p>}
      {e.canCorrect && <button onClick={onEdit} disabled={!online} title={online ? undefined : 'Connect to correct a task'} className="-mb-2 flex min-h-10 items-center gap-1.5 text-sm font-medium text-worker-teal underline-offset-4 hover:underline disabled:opacity-40"><Pencil size={13} aria-hidden="true" />Edit Task</button>}
    </li>
  );
}

function WorkdayCard({ day, workday, tz, defaultOpen, online, onEdit }: {
  day: HistoryDay; workday: HistoryWorkday; tz: string; defaultOpen: boolean; online: boolean; onEdit: (e: HistoryEntry) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const tasks = workday.entryIds.flatMap((id) => day.entries.filter((e) => e.id === id));
  const fact = (label: string, value: string) => <div><dt className="text-[13px] text-worker-muted">{label}</dt><dd className="mt-1 text-[15px] font-semibold tabular-nums">{value}</dd></div>;
  return (
    <section aria-label={`Workday ${formatDay(day.date)}`} className={`${card} overflow-hidden`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] sm:px-5">
        <span className="min-w-0 text-base font-semibold">{formatDay(day.date)}
          <span className="mt-0.5 block text-sm font-normal text-worker-muted">{tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}{workday.identity ? ` · ${workday.identity}` : ''}</span></span>
        <span className="flex shrink-0 items-center gap-2.5 text-lg"><b className="font-semibold tabular-nums">{formatDuration(workday.totalMinutes)}</b>
          {open ? <ChevronUp size={18} className="text-worker-muted" /> : <ChevronDown size={18} className="text-worker-muted" />}</span>
      </button>
      {open && <div className="border-t border-white/[0.08] p-4 sm:p-5">
        <dl className="mb-5 grid grid-cols-3 gap-3">
          {fact('Clock In', formatTime(workday.startedAt, tz))}
          {fact('Clock Out', workday.endedAt ? formatTime(workday.endedAt, tz) : 'Active')}
          {fact(workday.endedAt ? 'Total Worked' : 'Finished tasks', formatDuration(workday.totalMinutes))}
        </dl>
        <ol>{tasks.map((e, i) => <TaskRow key={e.id} e={e} n={i + 1} tz={tz} online={online} onEdit={() => onEdit(e)} />)}</ol>
        <p className="mt-4 flex items-center gap-1.5 border-t border-white/[0.08] pt-3 text-[13px] text-worker-muted"><Check size={14} className="text-worker-go" aria-hidden="true" />Synced</p>
      </div>}
    </section>
  );
}

export function HistoryPage() {
  const history = useHistory();
  const offline = useOfflineWorker();
  const [editing, setEditing] = useState<HistoryEntry | null>(null);
  const [notice, setNotice] = useState('');
  const [archiveOpen, setArchiveOpen] = useState<boolean>();
  const local = offline?.events ?? [];
  const sessions = new Map<string, typeof local>();
  for (const event of local) {
    const key = event.sessionId || event.eventId;
    sessions.set(key, [...(sessions.get(key) ?? []), event]);
  }
  const localStatus = offline?.state === 'needs-review' || offline?.state === 'under-review' ? 'Needs review' : offline?.state === 'syncing' ? 'Syncing' : 'Pending';
  const pending = local.length > 0 && <section className={`${card} space-y-3 p-4 sm:p-5`}>
    <h2 className="text-base font-semibold">Saved on this device · {localStatus}</h2>
    <p className="text-sm text-worker-muted">These tasks can be corrected here after they synchronize.</p>
    {[...sessions].map(([sessionId, events]) => {
      const start = events.find((e) => e.action === 'in');
      const end = events.find((e) => e.action === 'out' || e.action === 'discard');
      const tasks = events.filter((e) => e.action === 'in' || e.action === 'switch');
      const first = events[0]!;
      const name = (e: typeof first) => `${offline?.snapshot?.jobs.find((j) => j.id === e.jobId)?.name || 'Job'} — ${offline?.snapshot?.types.find((t) => t.id === e.workTypeId)?.name || 'Work type'}`;
      const span = (from: string, to?: string) => to ? `${formatDuration(Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000)))}` : '';
      const date = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return <div key={sessionId} className="rounded-xl bg-white/[0.05] px-3.5 py-3 text-sm">
        <div className="flex items-start justify-between gap-4 text-[15px]">
          <p className="font-semibold">{offline?.snapshot?.clock.identities?.find((i) => i.id === first.identityId)?.label || 'Worker'} · {localStatus}</p>
          {start && end?.action === 'out' && <b className="shrink-0 font-semibold tabular-nums">{span(start.recordedAt, end.recordedAt)}</b>}
        </div>
        <p className="mt-0.5 text-worker-muted">{start ? `${date(start.recordedAt)}, ${time(start.recordedAt)}` : 'Clock-in already uploaded'} → {end ? `${start && date(start.recordedAt) === date(end.recordedAt) ? '' : `${date(end.recordedAt)}, `}${time(end.recordedAt)}${end.action === 'discard' ? ' (discarded, not counted)' : ''}` : 'Active'}</p>
        {tasks.map((e, i) => { const until = tasks[i + 1]?.recordedAt ?? end?.recordedAt; return <div key={e.eventId} className="mt-3 flex items-start justify-between gap-4 border-t border-white/[0.08] pt-3">
          <div className="min-w-0"><p className="break-words font-medium">{name(e)}</p><p className="mt-0.5 text-worker-muted">{time(e.recordedAt)}–{until ? time(until) : 'Active'}</p></div>
          {end?.action !== 'discard' && <span className="shrink-0 tabular-nums">{span(e.recordedAt, until)}</span>}
        </div>; })}
        {!tasks.length && <p className="mt-1">{name(first)}</p>}
      </div>; })}
  </section>;
  const archived = offline?.acknowledged ?? [];
  // Routine records stay folded; anything an administrator changed is shown straight away.
  const showArchive = archiveOpen ?? archived.some((e) => !!e.resolutionId || e.outcome === 'closed' || e.outcome === 'reversed');
  const archive = !!archived.length && <section className={`${card} overflow-hidden`}>
    <h2><button onClick={() => setArchiveOpen(!showArchive)} aria-expanded={showArchive} className="flex min-h-14 w-full items-center justify-between gap-3 px-4 text-left text-[15px] font-medium text-worker-soft transition-colors hover:bg-white/[0.03] sm:px-5">
      Device acknowledgment history{showArchive ? <ChevronUp size={18} className="text-worker-muted" aria-hidden="true" /> : <ChevronDown size={18} className="text-worker-muted" aria-hidden="true" />}</button></h2>
    {showArchive && <div className="space-y-2 border-t border-white/[0.08] p-4 sm:p-5">
      <p className="text-sm text-worker-muted">These are original device events. Server-confirmed attendance appears separately above.</p>
      {archived.map(event => <div key={event.eventId} className="rounded-xl bg-white/[0.05] px-3.5 py-3 text-sm">
        {event.action === 'in' ? 'Clock-in' : event.action === 'switch' ? 'Task switch' : event.action === 'discard' ? 'Discarded session' : 'Clock-out'} · {new Date(event.recordedAt).toLocaleString()} · {event.outcome === 'closed' ? 'Administratively closed' : event.outcome === 'reversed' ? 'Correction reversed — needs review' : event.resolutionId ? 'Corrected' : 'Synced'}
        {event.entryId && <div className="mt-1 break-all text-[13px] text-worker-muted">Confirmed time entry: {event.entryId}</div>}
      </div>)}
    </div>}
  </section>;
  if (history.isLoading && !offline?.snapshot) return <p className="pt-20 text-center text-sm text-worker-muted">Loading…</p>;
  if (history.isError || !history.data) return <div className="space-y-4"><h1 className="w-title">History</h1>{pending}{archive}<p className="pt-8 text-center text-sm text-worker-muted">Server history is unavailable. Connect to view synchronized entries.</p></div>;
  const h = history.data;

  return (
    <div className="space-y-4">
      <h1 className="w-title">History</h1>
      {pending}
      {notice && <p role="status" className="rounded-xl border border-worker-go/30 bg-worker-go/10 px-4 py-3 text-sm text-worker-go">{notice}</p>}
      <dl className="w-card grid grid-cols-2 divide-x divide-white/[0.08]">
        {[{ label: 'This week', value: h.weekMinutes, note: 'Since Monday' },
          { label: 'Last 14 days', value: h.period.minutes, note: `${formatShortDate(h.period.from)} – ${formatShortDate(h.period.to)}` }].map((t) => (
          <div key={t.label} className="p-4 sm:p-5">
            <dt className="text-sm text-worker-muted">{t.label}</dt>
            <dd className="mt-1.5 text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums">{formatDuration(t.value)}</dd>
            <dd className="mt-2 text-[13px] text-worker-muted">{t.note}</dd>
          </div>))}
      </dl>
      {h.days.length === 0 && <p className="py-10 text-center text-sm text-worker-muted">No time recorded yet.</p>}
      <div className="space-y-3">
        {h.days.flatMap((d, i) => d.workdays.map((w, n) => <WorkdayCard key={w.id} day={d} workday={w} tz={h.timezone} defaultOpen={i === 0 && n === 0}
          online={!offline || offline.reachable} onEdit={(e) => { setNotice(''); setEditing(e); }} />))}
      </div>
      {archive}
      {editing && <EditTaskSheet entry={editing} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice(message); }} />}
    </div>
  );
}
