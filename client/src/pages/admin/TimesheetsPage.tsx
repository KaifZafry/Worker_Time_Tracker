import { ChevronDown, Download, FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { Badge, cardCls, EmptyState, ErrorText, inputCls, Loading, Modal, PageHeader, primaryBtn, secondaryBtn } from '../../components/ui';
import { useWorkers, useWorkTypes, useWorkerIdentities } from '../../lib/adminApi';
import { formatDateTime, formatMinutes } from '../../lib/format';
import { useJobs } from '../../lib/jobsApi';
import { OfflineReviewPanel } from './OfflineReviewPanel';
import { PayrollPanel, TaskCorrectionsPanel } from './PayrollPanel';
import {
  useAudit, useCreateEntry, useTimesheet, useUpdateEntry,
  type Entry, type EntryPatch, type TimesheetFilters,
} from '../../lib/timesheetApi';

const selectCls = `${inputCls} !w-auto !py-1.5 text-xs`;
const FIELD_LABELS: Record<string, string> = {
  worker: 'Worker', job: 'Job', workType: 'Work type', startedAt: 'Start', endedAt: 'End', isTailgate: 'Tailgate', travelMinutes: 'Travel (min)',
};

function EntryForm({ entry, timezone, onClose }: { entry?: Entry; timezone: string; onClose: () => void }) {
  const workers = useWorkers();
  const jobs = useJobs('all', '');
  const types = useWorkTypes();
  const create = useCreateEntry();
  const update = useUpdateEntry();
  const [f, setF] = useState({
    workerId: entry?.worker.id ?? '',
    identityId: entry?.identity?.id ?? '',
    jobId: entry?.job.id ?? '',
    workTypeId: entry?.workType.id ?? '',
    startedAt: entry?.startedLocal ?? '',
    endedAt: entry?.endedLocal ?? '',
    isTailgate: entry?.isTailgate ?? false,
    travelMinutes: String(entry?.travelMinutes ?? 0),
    reason: '',
  });
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const identities = useWorkerIdentities(f.workerId);
  const travel = Number(f.travelMinutes);
  const travelOk = Number.isInteger(travel) && travel >= 0 && travel <= 1440;
  const busy = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const label = 'mb-1 block text-[11px] text-slate-500';

  const submit = async () => {
    if (!entry) {
      await create.mutateAsync({ ...f, identityId: f.identityId || undefined, travelMinutes: travel });
    } else {
      const patch: EntryPatch = {};
      if (f.jobId !== entry.job.id) patch.jobId = f.jobId;
      if (f.workTypeId !== entry.workType.id) patch.workTypeId = f.workTypeId;
      if (f.startedAt !== entry.startedLocal) patch.startedAt = f.startedAt;
      if (f.endedAt && f.endedAt !== entry.endedLocal) patch.endedAt = f.endedAt;
      if (f.isTailgate !== entry.isTailgate) patch.isTailgate = f.isTailgate;
      if (travel !== entry.travelMinutes) patch.travelMinutes = travel;
      if (f.reason.trim()) patch.reason = f.reason.trim();
      await update.mutateAsync({ id: entry.id, patch });
    }
    onClose();
  };

  const ready = f.jobId && f.workTypeId && f.startedAt && (entry ? true : f.workerId && f.endedAt) && travelOk;

  return (
    <Modal title={entry ? 'Edit Entry' : 'Add Entry'} onClose={onClose} wide>
      <div>
        <label className={label}>Worker</label>
        <select disabled={!!entry} value={f.workerId} onChange={(e) => set({ workerId: e.target.value, identityId: '' })} className={inputCls}>
          <option value="">Select worker</option>
          {workers.data?.filter((w) => w.isActive || w.id === f.workerId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </div>
      {!entry && f.workerId && <div><label className={label}>Identity</label>
        <select value={f.identityId} onChange={(e) => set({ identityId: e.target.value })} className={inputCls}>
          <option value="">Default worker identity</option>
          {identities.data?.map((i) => <option key={i.id} value={i.id}>{i.name}{i.label ? ` · ${i.label}` : ''}{i.isActive ? '' : ' (inactive)'}</option>)}
        </select>
        <ErrorText error={identities.error} />
      </div>}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label}>Job</label>
          <select value={f.jobId} onChange={(e) => set({ jobId: e.target.value })} className={inputCls}>
            <option value="">Select job</option>
            {jobs.data?.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </div>
        <div>
          <label className={label}>Work type</label>
          <select value={f.workTypeId} onChange={(e) => set({ workTypeId: e.target.value })} className={inputCls}>
            <option value="">Select type</option>
            {types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div>
          <label className={label}>Start ({timezone})</label>
          <input type="datetime-local" value={f.startedAt} onChange={(e) => set({ startedAt: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label className={label}>End {entry && !entry.endedAt ? '(blank = still active)' : ''}</label>
          <input type="datetime-local" value={f.endedAt} onChange={(e) => set({ endedAt: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label className={label}>Travel (minutes)</label>
          <input inputMode="numeric" value={f.travelMinutes} onChange={(e) => set({ travelMinutes: e.target.value })} className={inputCls} />
        </div>
        <label className="flex items-end gap-2 pb-2.5 text-sm text-slate-500">
          <input type="checkbox" checked={f.isTailgate} onChange={(e) => set({ isTailgate: e.target.checked })} />
          Tailgate / Safety Meeting
        </label>
      </div>
      {entry && (
        <div>
          <label className={label}>Reason for edit (optional)</label>
          <input maxLength={200} value={f.reason} onChange={(e) => set({ reason: e.target.value })} className={inputCls} />
        </div>
      )}
      <ErrorText error={error} />
      <div className="flex items-center gap-3">
        <button disabled={!ready || busy} onClick={submit} className={primaryBtn}>{entry ? 'Save' : 'Add Entry'}</button>
        <button onClick={onClose} className="text-sm text-slate-500">Cancel</button>
      </div>
    </Modal>
  );
}

function AuditList({ entryId }: { entryId: string }) {
  const audit = useAudit(entryId, true);
  if (audit.isLoading) return <Loading />;
  if (!audit.data?.length) return <p className="text-[11px] text-slate-500">No history.</p>;
  return (
    <ul className="space-y-2">
      {audit.data.map((a) => (
        <li key={a.id} className="text-[11px] text-slate-500">
          <span className="font-semibold text-slate-600">{a.action === 'create' ? 'Added' : 'Edited'}</span> by {a.editedBy} ·{' '}
          {new Date(a.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}
          {a.reason && <span className="italic"> — “{a.reason}”</span>}
          <ul className="ml-3 mt-0.5 list-disc text-slate-500">
            {a.changes.map((c, i) => (
              <li key={i}>
                {FIELD_LABELS[c.field] ?? c.field}: {c.from != null && <><s>{c.from}</s> → </>}{c.to}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function EntryRow({ e, tz, onEdit }: { e: Entry; tz: string; onEdit: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-slate-100 last:border-b-0 dark:border-white/5">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-white/5">
        <div className="min-w-0">
          <div className="truncate text-xs">
            <span className="font-semibold text-slate-800 dark:text-white">{e.worker.name}</span>
            {e.identity && <span className="ml-1 text-xs text-slate-500">· {e.identity.name}{e.identity.label ? ` (${e.identity.label})` : ''}</span>}
            <span className="text-slate-500"> · {e.job.name} · {e.workType.name}</span>
            {e.isEdited && <span className="ml-2"><Badge tone="warning">Edited</Badge></span>}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
            {formatDateTime(e.startedAt, tz)} → {e.endedAt ? formatDateTime(e.endedAt, tz) : 'Active'}
            {e.travelMinutes > 0 && <span> · +{e.travelMinutes}m travel</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-sm font-bold tabular-nums text-slate-700 dark:text-slate-200">
          {formatMinutes(e.minutes)}
          <ChevronDown size={15} className={`text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>
      {open && (
        <div className="mx-4 mb-4 space-y-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs text-slate-500 dark:border-white/5 dark:bg-white/[0.03]">
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            <span>Entry ID: {e.id}</span>
            {e.isSwitched && <span>Task switch in workday from {e.workdayStartedLocal.replace('T', ' ')}</span>}
            <span>Rate: {e.hourlyRate == null ? 'not set' : `$${e.hourlyRate.toFixed(2)}/hr`}</span>
            <span>Travel: {e.travelMinutes}m</span>
            <span>Tailgate: {e.isTailgate ? 'Yes' : 'No'}</span>
          </div>
          <button onClick={onEdit} className={`${secondaryBtn} !px-3 !py-1 text-xs`}>Edit entry</button>
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">History</div>
            <AuditList entryId={e.id} />
          </div>
        </div>
      )}
    </div>
  );
}

export function TimesheetsPage() {
  const [f, setFilters] = useState<TimesheetFilters>({ workerId: '', jobId: '', workTypeId: '', from: '', to: '', edited: false });
  const [page, setPage] = useState(1);
  // Any filter change goes back to the first page.
  const setF = (next: TimesheetFilters) => { setFilters(next); setPage(1); };
  const [form, setForm] = useState<{ entry?: Entry } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const data = useTimesheet(f, page);
  const workers = useWorkers();
  const jobs = useJobs('all', '');
  const types = useWorkTypes();
  const tz = data.data?.timezone ?? 'America/Vancouver';
  // Inputs show the server's resolved default range until the user picks dates.
  const from = f.from || data.data?.range.from || '';
  const to = f.to || data.data?.range.to || '';
  /** Download URL for one report. Each report uses only the filters that apply to it. */
  const reportUrl = (type: 'job' | 'timecard' | 'entries', format: 'csv' | 'xlsx') => {
    const p = new URLSearchParams({ type, format, from, to });
    if (type !== 'job' && f.workerId) p.set('workerId', f.workerId);
    if (type !== 'timecard' && f.jobId) p.set('jobId', f.jobId);
    if (type === 'entries' && f.workTypeId) p.set('workTypeId', f.workTypeId);
    return `/api/admin/reports/export?${p}`;
  };
  const reports = [
    { type: 'job', title: 'Job report', hint: 'Hours and travel per worker for one job', disabled: !f.jobId, disabledHint: 'Select a job in the filters first' },
    { type: 'timecard', title: 'Worker time card', hint: f.workerId ? 'Selected worker, with overtime and pay stub' : 'All workers, with overtime and pay stub' },
    { type: 'entries', title: 'Detailed entries', hint: 'Every entry in the filtered range' },
  ] as const;

  return (
    <div>
      <PageHeader title="Timesheets" subtitle="Review, edit and export worker time entries.">
        <div className="relative flex items-center gap-2">
          <button onClick={() => setForm({})} className={`${primaryBtn} flex items-center gap-1.5 !py-2 text-xs`}><Plus size={14} />Add Entry</button>
          <button onClick={() => setExportOpen(!exportOpen)} aria-expanded={exportOpen} className={`${secondaryBtn} flex items-center gap-1.5 !py-2 text-xs`}>
            <Download size={13} /> Export
          </button>
          {exportOpen && (
            <div className="absolute right-0 top-11 z-10 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white text-xs shadow-pop dark:border-white/10 dark:bg-slate-800">
              {reports.map((r) => {
                const off = 'disabled' in r && r.disabled;
                return (
                  <div key={r.type} className="border-b border-slate-100 px-3 py-2.5 last:border-b-0">
                    <div className="font-semibold text-slate-700">{r.title}</div>
                    <div className="mb-1.5 text-[10px] text-slate-500">{off && 'disabledHint' in r ? r.disabledHint : r.hint}</div>
                    <div className="flex gap-2">
                      {(['csv', 'xlsx'] as const).map((fmt) => (
                        off ? (
                          <span key={fmt} className="rounded-md border border-slate-100 px-2.5 py-1 text-slate-400">{fmt === 'csv' ? 'CSV' : 'Excel'}</span>
                        ) : (
                          <a key={fmt} href={reportUrl(r.type, fmt)} onClick={() => setExportOpen(false)}
                            className="rounded-lg border border-slate-200 transition-colors px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50">
                            {fmt === 'csv' ? 'CSV' : 'Excel'}
                          </a>
                        )
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </PageHeader>

      <OfflineReviewPanel />
      <TaskCorrectionsPanel />
      <PayrollPanel />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select value={f.workerId} onChange={(e) => setF({ ...f, workerId: e.target.value })} className={selectCls} aria-label="Filter by worker">
          <option value="">All workers</option>
          {workers.data?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <select value={f.jobId} onChange={(e) => setF({ ...f, jobId: e.target.value })} className={selectCls} aria-label="Filter by job">
          <option value="">All jobs</option>
          {jobs.data?.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
        <select value={f.workTypeId} onChange={(e) => setF({ ...f, workTypeId: e.target.value })} className={selectCls} aria-label="Filter by work type">
          <option value="">All types</option>
          {types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <input type="date" value={from} onChange={(e) => setF({ ...f, from: e.target.value })} className={selectCls} aria-label="From" />
        <input type="date" value={to} onChange={(e) => setF({ ...f, to: e.target.value })} className={selectCls} aria-label="To" />
        <button onClick={() => setF({ ...f, edited: !f.edited })} aria-pressed={f.edited}
          className={`rounded-xl border px-4 py-2 text-xs font-medium shadow-card transition-colors duration-150 ${f.edited ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300'}`}>
          Edited
        </button>
      </div>

      {data.isLoading ? <Loading /> : data.isError ? <ErrorText error={data.error} /> : (
        <>
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-4 py-2.5 text-xs text-slate-600 dark:border-blue-400/20 dark:bg-blue-500/10 dark:text-slate-300">
            <FileText size={14} className="text-blue-600 dark:text-blue-300" />Total: <b className="text-slate-800 dark:text-white">{formatMinutes(data.data!.totalMinutes)}</b> ({data.data!.count} {data.data!.count === 1 ? 'entry' : 'entries'})
          </div>
          <div className={`${cardCls} overflow-hidden`}>
            {data.data!.entries.length === 0 && <EmptyState icon={<FileText size={18} />} title="No entries in this range" hint="Try widening the dates or clearing a filter." />}
            {data.data!.entries.map((e) => <EntryRow key={e.id} e={e} tz={tz} onEdit={() => setForm({ entry: e })} />)}
          </div>
          {data.data!.totalPages > 1 && (
            <nav aria-label="Pagination" className="flex items-center justify-between py-4 text-xs text-slate-500">
              <button disabled={page <= 1} onClick={() => setPage(page - 1)}
                className="rounded-lg border border-slate-200 transition-colors bg-white px-3 py-1.5 font-medium disabled:opacity-40">Previous</button>
              <span aria-live="polite">Page {data.data!.page} of {data.data!.totalPages}</span>
              <button disabled={page >= data.data!.totalPages} onClick={() => setPage(page + 1)}
                className="rounded-lg border border-slate-200 transition-colors bg-white px-3 py-1.5 font-medium disabled:opacity-40">Next</button>
            </nav>
          )}
        </>
      )}
      {form && <EntryForm key={form.entry?.id ?? 'new'} entry={form.entry} timezone={tz} onClose={() => setForm(null)} />}
    </div>
  );
}
