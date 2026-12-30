import { useState, type FormEvent } from 'react';
import { Plus, Search } from 'lucide-react';
import { Badge, cardHoverCls, EmptyState, ErrorText, inputCls, Loading, Modal, PageHeader, primaryBtn, secondaryBtn } from '../../components/ui';
import { useZones } from '../../lib/adminApi';
import { formatMinutes } from '../../lib/format';
import {
  useCreateJob, useJobs, useSetJobStatus, useUpdateJob, type Job, type JobInput, type JobStatusFilter,
} from '../../lib/jobsApi';

const EMPTY: { name: string; address: string; zoneId: string; contractValue: string; isCamp: boolean } = {
  name: '', address: '', zoneId: '', contractValue: '', isCamp: false,
};
type FormState = typeof EMPTY;

const toInput = (f: FormState): JobInput => ({
  name: f.name, address: f.address, zoneId: f.zoneId, isCamp: f.isCamp,
  contractValue: f.contractValue.trim() === '' ? null : Number(f.contractValue),
});

function JobFields({ f, setF }: { f: FormState; setF: (f: FormState) => void }) {
  const zones = useZones();
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <input autoFocus placeholder="Job name *" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={inputCls} />
        <input placeholder="Address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} className={inputCls} />
        <select value={f.zoneId} onChange={(e) => setF({ ...f, zoneId: e.target.value })} className={inputCls}>
          <option value="">Select zone *</option>
          {zones.data?.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
        <input inputMode="decimal" placeholder="Contract value ($)" value={f.contractValue} onChange={(e) => setF({ ...f, contractValue: e.target.value })} className={inputCls} />
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-500">
        <input type="checkbox" checked={f.isCamp} onChange={(e) => setF({ ...f, isCamp: e.target.checked })} />
        Camp / off-island job
      </label>
    </>
  );
}

const valid = (f: FormState) =>
  f.name.trim() && f.zoneId && (f.contractValue.trim() === '' || Number.isFinite(Number(f.contractValue)));

function NewJobForm({ onClose }: { onClose: () => void }) {
  const create = useCreateJob();
  const [f, setF] = useState(EMPTY);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(toInput(f));
    onClose();
  };
  return (
    <form onSubmit={submit} className="mb-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
      <JobFields f={f} setF={setF} />
      <ErrorText error={create.error} />
      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={onClose} className="text-sm text-slate-500">Cancel</button>
        <button disabled={!valid(f) || create.isPending} className={primaryBtn}>Create Job</button>
      </div>
    </form>
  );
}

function EditJobModal({ job, onClose }: { job: Job; onClose: () => void }) {
  const update = useUpdateJob();
  const setStatus = useSetJobStatus();
  const [f, setF] = useState<FormState>({
    name: job.name, address: job.address, zoneId: job.zone.id, isCamp: job.isCamp,
    contractValue: job.contractValue == null ? '' : String(job.contractValue),
  });
  const done = job.status === 'completed';
  return (
    <Modal title="Edit Job" onClose={onClose}>
      <JobFields f={f} setF={setF} />
      <ErrorText error={update.error ?? setStatus.error} />
      <div className="flex items-center gap-2">
        <button disabled={!valid(f) || update.isPending} className={primaryBtn}
          onClick={async () => { await update.mutateAsync({ id: job.id, ...toInput(f) }); onClose(); }}>
          Save
        </button>
        <button className={secondaryBtn}
          onClick={async () => { await setStatus.mutateAsync({ id: job.id, status: done ? 'active' : 'completed' }); onClose(); }}>
          {done ? 'Reopen' : 'Mark completed'}
        </button>
      </div>
    </Modal>
  );
}

const Stat = ({ value, label }: { value: string; label: string }) => (
  <div>
    <div className="text-sm font-bold tabular-nums text-slate-800 dark:text-white">{value}</div>
    <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500">{label}</div>
  </div>
);

function JobCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const subtitle = [job.zone.name, job.address].filter(Boolean).join(' · ');
  const done = job.status === 'completed';
  return (
    <button onClick={onClick} className={`${cardHoverCls} p-4 text-left`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-800 dark:text-white">{job.name}</div>
          <div className="truncate text-[11px] text-slate-500">{subtitle}</div>
        </div>
        <Badge tone={done ? 'neutral' : 'success'}>{done ? 'Completed' : 'Active'}</Badge>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2 border-t border-slate-100 pt-3 dark:border-white/5">
        <Stat value={formatMinutes(job.stats.labourMinutes)} label="Labour" />
        <Stat value={`${job.stats.travelHours.toFixed(1)}h`} label="Travel" />
        <Stat value={String(job.stats.loads)} label="Loads" />
        <Stat value={String(job.stats.workers)} label="Workers" />
      </div>
    </button>
  );
}

export function JobsPage() {
  const [status, setStatus] = useState<JobStatusFilter>('active');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Job | null>(null);
  const jobs = useJobs(status, q);
  const count = jobs.data?.length ?? 0;

  return (
    <div>
      <PageHeader title="Jobs" subtitle="Track labour, travel and crew across every job site.">
        <button onClick={() => setCreating(true)} className={`${primaryBtn} flex items-center gap-1.5 !py-2 text-xs`}><Plus size={14} />New Job</button>
      </PageHeader>
      {creating && <NewJobForm onClose={() => setCreating(false)} />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-slate-200 bg-white p-1 shadow-card dark:border-white/10 dark:bg-slate-800">
          {(['active', 'completed', 'all'] as const).map((s) => (
            <button key={s} onClick={() => setStatus(s)}
              aria-pressed={status === s}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors duration-150 ${status === s ? 'bg-blue-600 text-white shadow-card' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}>
              {s}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search jobs..." aria-label="Search jobs" className={`${inputCls} !w-52 !py-2 !pl-8 text-xs`} />
        </div>
        <span className="ml-auto text-xs text-slate-500">{count} {count === 1 ? 'job' : 'jobs'}</span>
      </div>
      {jobs.isLoading ? <Loading /> : (
        jobs.data?.length === 0
          ? <div className="rounded-2xl border border-slate-200 bg-white shadow-card dark:border-white/10 dark:bg-slate-800"><EmptyState title="No jobs found" hint="Adjust the filter or create a new job." /></div>
          : <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {jobs.data?.map((j) => <JobCard key={j.id} job={j} onClick={() => setEditing(j)} />)}
            </div>
      )}
      {editing && <EditJobModal key={editing.id} job={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
