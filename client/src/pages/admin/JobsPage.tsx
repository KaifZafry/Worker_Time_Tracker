import { useState, type FormEvent } from 'react';
import { ErrorText, inputCls, Loading, Modal, primaryBtn } from '../../components/ui';
import { useZones } from '../../lib/adminApi';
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
    <form onSubmit={submit} className="mb-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <JobFields f={f} setF={setF} />
      <ErrorText error={create.error} />
      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={onClose} className="text-sm text-slate-400">Cancel</button>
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
        <button className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50"
          onClick={async () => { await setStatus.mutateAsync({ id: job.id, status: done ? 'active' : 'completed' }); onClose(); }}>
          {done ? 'Reopen' : 'Mark completed'}
        </button>
      </div>
    </Modal>
  );
}

const Stat = ({ value, label }: { value: string; label: string }) => (
  <div>
    <div className="text-sm font-bold text-slate-900">{value}</div>
    <div className="text-[9px] font-medium uppercase tracking-wide text-slate-300">{label}</div>
  </div>
);

function JobCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const subtitle = [job.zone.name, job.address].filter(Boolean).join(' · ');
  const done = job.status === 'completed';
  return (
    <button onClick={onClick} className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-slate-300">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900">{job.name}</div>
          <div className="truncate text-[11px] text-slate-400">{subtitle}</div>
        </div>
        <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium ${done ? 'bg-slate-100 text-slate-500' : 'bg-emerald-50 text-emerald-600'}`}>
          {done ? 'Completed' : 'Active'}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2">
        <Stat value={`${job.stats.labourHours.toFixed(1)}h`} label="Labour" />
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
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-sm font-bold">Jobs</h1>
        <button onClick={() => setCreating(true)} className={`${primaryBtn} !py-1.5 text-xs`}>+ New Job</button>
      </div>
      {creating && <NewJobForm onClose={() => setCreating(false)} />}
      <div className="mb-4 flex items-center gap-2">
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
          {(['active', 'completed', 'all'] as const).map((s) => (
            <button key={s} onClick={() => setStatus(s)}
              className={`rounded-md px-3 py-1 text-xs font-medium capitalize ${status === s ? 'bg-blue-600 text-white' : 'text-slate-500'}`}>
              {s}
            </button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search jobs..." className={`${inputCls} !w-48 !py-1.5 text-xs`} />
        <span className="ml-auto text-[11px] text-slate-400">{count} {count === 1 ? 'job' : 'jobs'}</span>
      </div>
      {jobs.isLoading ? <Loading /> : (
        <div className="grid gap-3 lg:grid-cols-2">
          {jobs.data?.map((j) => <JobCard key={j.id} job={j} onClick={() => setEditing(j)} />)}
        </div>
      )}
      {editing && <EditJobModal key={editing.id} job={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
