import { useRef, useState, type ReactNode } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ArrowRightLeft, ChevronRight, ShieldAlert, Square } from 'lucide-react';
import { TaskSelects, WorkerSheet } from '../../components/TaskForm';
import { ApiError } from '../../lib/api';
import { haptic } from '../../lib/haptics';
import { useElapsed } from '../../lib/useElapsed';
import { useOfflineWorker } from '../../lib/OfflineWorker';
import {
  useClockIn, useClockOut, useClockStatus, useDiscardSession, usePickerJobs, usePickerTypes, useSwitchTask,
  type ClockStatus, type PickerJob,
} from '../../lib/workerApi';

const optionBtn =
  'w-card flex w-full items-center gap-3 px-4 text-left text-base font-semibold text-worker-ink transition-colors hover:border-worker-teal/50 active:bg-[#13203c] disabled:opacity-50';

const pad = (n: number) => String(n).padStart(2, '0');
export function formatElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : e ? 'Something went wrong' : null);

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

/** A watch bezel around the workday timer: the lit ticks are the minutes elapsed in the current hour. */
function WorkdayDial({ ms, children }: { ms: number; children: ReactNode }) {
  const lit = Math.floor(Math.max(0, ms) / 60_000) % 60;
  return (
    <div className="relative mx-auto flex aspect-square w-full max-w-[min(280px,max(224px,34vh))] items-center justify-center">
      <svg viewBox="0 0 200 200" className="absolute inset-0 h-full w-full" aria-hidden="true">
        <circle cx="100" cy="100" r="80" fill="#0c1428" stroke="rgba(255,255,255,0.08)" />
        {Array.from({ length: 60 }, (_, i) => {
          const major = i % 5 === 0;
          return <line key={i} x1="100" x2="100" y1="3" y2={major ? 13 : 9} transform={`rotate(${i * 6} 100 100)`} strokeLinecap="round"
            strokeWidth={major ? 2 : 1.2} stroke={i <= lit ? '#10cbb6' : major ? '#4a5a80' : '#263352'} />;
        })}
        <circle cx="100" cy="19" r="2.4" fill="#fff" transform={`rotate(${lit * 6} 100 100)`} />
      </svg>
      <div className="relative text-center">{children}</div>
    </div>
  );
}

function IdentityCards({ identities, onClockIn }: { identities: { id: string; name: string; label: string }[]; onClockIn: (id: string) => void }) {
  return (
    <div className="space-y-3">
      {identities.map((identity) => (
        <section key={identity.id} aria-label={`${identity.name}${identity.label ? `, ${identity.label}` : ''}`} className="w-card flex items-center gap-3.5 p-4 sm:p-5">
          <div aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-worker-teal/30 bg-worker-teal/10 text-[15px] font-semibold text-worker-teal">{initials(identity.name)}</div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[17px] font-semibold text-worker-ink">{identity.name}</h2>
            <p className="mt-0.5 truncate text-sm text-worker-muted first-letter:uppercase">{identity.label || 'Worker'}</p>
          </div>
          <button type="button" onClick={() => onClockIn(identity.id)}
            className="flex min-h-12 shrink-0 items-center gap-2 rounded-xl bg-worker-teal px-4 text-[15px] font-semibold text-[#04211f] transition hover:bg-[#2fdcc8] active:scale-[0.97] sm:px-6">
            Clock In<ArrowRight size={17} aria-hidden="true" />
          </button>
        </section>
      ))}
    </div>
  );
}

function StepHeader({ step, title, back, onBack }: { step: 1 | 2; title: string; back: string; onBack: () => void }) {
  return (
    <div className="mb-5">
      <button onClick={onBack} className="w-link -mt-2"><ArrowLeft size={17} aria-hidden="true" />{back}</button>
      <div className="mt-1 flex items-end justify-between gap-4">
        <h1 className="w-title">{title}</h1>
        <p className="shrink-0 pb-1 text-sm text-worker-muted">Step {step} of 2</p>
      </div>
      <div aria-hidden="true" className="mt-4 h-1 overflow-hidden rounded-full bg-white/[0.08]"><div className={`h-full rounded-full bg-worker-teal ${step === 1 ? 'w-1/2' : 'w-full'}`} /></div>
    </div>
  );
}

function JobStep({ onPick, onCancel }: { onPick: (j: PickerJob) => void; onCancel: () => void }) {
  const jobs = usePickerJobs(true);
  return (
    <div>
      <StepHeader step={1} title="Select job" back="Cancel" onBack={onCancel} />
      {jobs.isLoading && <p className="text-sm text-worker-muted">Loading…</p>}
      {jobs.data?.length === 0 && <p className="text-sm text-worker-muted">No active jobs. Contact your administrator.</p>}
      <div className="space-y-2.5">
        {jobs.data?.map((j) => (
          <button key={j.id} onClick={() => onPick(j)} className={`${optionBtn} min-h-16 py-3`}>
            <span className="min-w-0 flex-1 break-words">{j.name}
              {j.address && <span className="mt-0.5 block text-sm font-normal text-worker-muted">{j.address}</span>}
            </span>
            <ChevronRight size={18} className="shrink-0 text-worker-muted" aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}

function TypeStep({ job, onStart, onBack, busy, error }: {
  job: string; onStart: (workTypeId: string, isTailgate: boolean) => void; onBack: () => void; busy: boolean; error: string | null;
}) {
  const types = usePickerTypes(true);
  const [tailgate, setTailgate] = useState(false);
  return (
    <div>
      <StepHeader step={2} title="Work type" back="Back" onBack={onBack} />
      <p className="-mt-1 mb-4 text-sm text-worker-muted">{job}. Choosing a work type clocks you in.</p>
      <button onClick={() => setTailgate((t) => !t)} aria-pressed={tailgate}
        className={`mb-4 flex min-h-14 w-full items-center justify-between rounded-2xl border px-4 text-left text-[15px] font-medium transition-colors ${tailgate ? 'border-worker-warn/50 bg-worker-warn/10 text-[#ffd0ad]' : 'border-white/[0.1] text-worker-soft hover:border-white/25'}`}>
        Tailgate / Safety Meeting
        <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-1 transition-colors ${tailgate ? 'justify-end bg-worker-warn' : 'justify-start bg-white/[0.14]'}`}><span className="h-5 w-5 rounded-full bg-white" /></span>
      </button>
      {error && <p role="alert" className="mb-3 text-sm text-[#ff9c93]">{error}</p>}
      {types.isLoading && <p className="text-sm text-worker-muted">Loading…</p>}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {types.data?.map((t) => (
          <button key={t.id} disabled={busy} onClick={() => onStart(t.id, tailgate)} className={`${optionBtn} min-h-16 justify-center py-3 !text-center`}>
            {t.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function ShortEntryDialog({ minutes, minimum, onKeep, onDiscard, busy, error, local }: {
  minutes: number; minimum: number; onKeep: () => void; onDiscard: () => void; busy: boolean; error: string | null; local?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#02040c]/80 p-4 sm:items-center">
      <div role="alertdialog" aria-label="Session too short" className="w-full max-w-sm rounded-3xl border border-white/[0.1] bg-[#0c1428] p-6 text-center">
        <h2 className="text-xl font-semibold tracking-[-0.01em]">Session under {minimum} minutes</h2>
        <p className="mt-2 text-[15px] leading-relaxed text-worker-soft">
          You have worked {minutes} min. Sessions shorter than {minimum} minutes can&apos;t be saved. Keep working
          until {minimum} minutes{local ? '.' : ', or discard this session so it is not counted.'}
        </p>
        {error && <p role="alert" className="mt-2 text-sm text-[#ff9c93]">{error}</p>}
        <div className="mt-6 space-y-2.5">
          <button onClick={onKeep} className="w-btn-light">Keep working</button>
          {!local && <button onClick={onDiscard} disabled={busy}
            className="w-btn-quiet !text-[#ff9c93]">
            Discard session (not counted)
          </button>}
        </div>
      </div>
    </div>
  );
}

/** Guards against an accidental tap on the big Clock Out button, which stops the timer. */
function ConfirmClockOutDialog({ elapsed, job, onConfirm, onCancel, busy }: {
  elapsed: number; job: string; onConfirm: () => void; onCancel: () => void; busy: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#02040c]/80 p-4 sm:items-center">
      <div role="alertdialog" aria-modal="true" aria-label="Confirm clock out" className="w-full max-w-sm rounded-3xl border border-white/[0.1] bg-[#0c1428] p-6 text-center">
        <h2 className="text-xl font-semibold tracking-[-0.01em]">Clock out?</h2>
        <p className="mt-2 text-[15px] leading-relaxed text-worker-soft">
          You have worked <span className="font-semibold tabular-nums text-white">{formatElapsed(elapsed)}</span> in total. Current task: {job}.
        </p>
        <div className="mt-6 space-y-2.5">
          <button onClick={onConfirm} disabled={busy} autoFocus className="w-btn-stop">
            Clock Out
          </button>
          <button onClick={onCancel} className="w-btn-quiet">
            Keep working
          </button>
        </div>
      </div>
    </div>
  );
}

function SwitchTaskSheet({ active, workday, task, onClose, onSwitched }: {
  active: NonNullable<ClockStatus['active']>; workday: number; task: number; onClose: () => void; onSwitched: (label: string) => void;
}) {
  const [selection, setSelection] = useState({ jobId: '', workTypeId: '' });
  const switchTask = useSwitchTask();
  const submitting = useRef(false);
  // One ID per selection: confirming again after an unclear failure repeats the same request.
  const attempt = useRef({ key: '', id: '' });
  const same = selection.jobId === active.job.id && selection.workTypeId === active.workType.id;
  const ready = !!selection.jobId && !!selection.workTypeId && !same;
  const confirm = () => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    const key = `${active.taskId ?? active.id}:${selection.jobId}:${selection.workTypeId}`;
    if (attempt.current.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    switchTask.mutate({ active, ...selection, transitionId: attempt.current.id }, {
      onSuccess: (status) => { haptic(40); onSwitched(status.active ? `${status.active.job.name} — ${status.active.workType.name}` : ''); },
      onSettled: () => { submitting.current = false; },
    });
  };
  return (
    <WorkerSheet title="Switch Task" onClose={onClose}>
      <div className="rounded-xl bg-white/[0.05] p-4 text-sm">
        <p className="text-worker-muted">Current task</p>
        <p className="mt-1 text-base font-semibold">{active.job.name} — {active.workType.name}</p>
        <p className="mt-3 flex flex-wrap justify-between gap-x-4 text-worker-soft"><span>On this task <b className="tabular-nums">{formatElapsed(task)}</b></span><span>Workday <b className="tabular-nums">{formatElapsed(workday)}</b></span></p>
      </div>
      <TaskSelects jobLabel="New job" typeLabel="New work type" value={selection} onChange={setSelection} />
      {same && <p className="text-sm text-[#ffd0ad]">That is already your current task.</p>}
      <p className="text-sm leading-relaxed text-worker-muted">Your workday timer will continue running while you switch tasks.</p>
      {switchTask.error && <p role="alert" className="text-sm text-[#ff9c93]">{errMsg(switchTask.error)}</p>}
      <button onClick={confirm} disabled={!ready || switchTask.isPending} className="w-btn-light">{switchTask.isPending ? 'Switching…' : 'Confirm Switch'}</button>
      <button onClick={onClose} className="w-btn-quiet">Cancel</button>
    </WorkerSheet>
  );
}

function ActiveView({ status, employeeName }: { status: ClockStatus; employeeName?: string }) {
  const active = status.active!;
  const clockOut = useClockOut();
  const discard = useDiscardSession();
  const [showShort, setShowShort] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const submitting = useRef(false);
  const elapsed = useElapsed(active.startedAt, status.serverNow);
  const taskStartedAt = active.taskStartedAt ?? active.startedAt;
  const taskElapsed = useElapsed(taskStartedAt, status.serverNow);
  const offline = useOfflineWorker();
  const [switching, setSwitching] = useState(false);
  const [switchedTo, setSwitchedTo] = useState('');

  const tryClockOut = () => {
    setConfirming(true);
  };
  const confirmClockOut = () => {
    if (submitting.current) return;
    submitting.current = true;
    // If this device's clock disagreed with the server's, the server answers SHORT_ENTRY and we show the dialog.
    clockOut.mutate(undefined, {
      onSuccess: () => haptic([40, 40, 40]),
      onSettled: () => { submitting.current = false; },
      onError: (e) => { setConfirming(false); if (e instanceof ApiError && e.code === 'SHORT_ENTRY') setShowShort(true); },
    });
  };

  return (
    <div className="flex w-full flex-1 flex-col">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          {employeeName && <h1 className="truncate text-xl font-semibold tracking-[-0.01em]">{employeeName}</h1>}
          {active.identity && (active.identity.label || active.identity.name !== employeeName) && <p className="mt-0.5 truncate text-sm text-worker-muted">{active.identity.name}{active.identity.label ? ` - ${active.identity.label}` : ''}</p>}
        </div>
        <p className="shrink-0 rounded-full border border-worker-go/30 bg-worker-go/10 px-3 py-1 text-[13px] font-semibold text-worker-go">Clocked In</p>
      </div>
      <div className="mt-6 grid gap-6 md:mt-10 md:grid-cols-[280px_minmax(0,1fr)] md:items-center md:gap-8">
        <WorkdayDial ms={elapsed}>
          <p className="text-sm text-worker-muted">Total working time</p>
          <p className="my-1.5 text-[clamp(34px,5vh,42px)] font-semibold leading-none tracking-[-0.03em] tabular-nums text-white" aria-live="off">{formatElapsed(elapsed)}</p>
          <p className="text-sm text-worker-soft">Started {new Date(active.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
        </WorkdayDial>
        <div>
      <section aria-label="Current task" className="w-card p-4 sm:p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-[13px] font-medium text-worker-muted">Current task</h2>
            <p className="mt-1.5 break-words text-lg font-semibold leading-snug">{active.job.name}</p>
            <p className="mt-0.5 text-[15px] text-worker-soft">{active.workType.name}{active.isTailgate ? ' - Tailgate' : ''}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[13px] text-worker-muted">Time on this task</p>
            <strong className="mt-1.5 block text-lg font-semibold tabular-nums text-worker-teal">{formatElapsed(taskElapsed)}</strong>
            <p className="mt-0.5 text-[13px] text-worker-muted">Since {new Date(taskStartedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
          </div>
        </div>
      </section>
      <div className="mt-3 space-y-2.5">
        {status.taskSwitchEnabled && <button onClick={() => { setSwitchedTo(''); setSwitching(true); }} disabled={clockOut.isPending} className="w-btn-light">
          <ArrowRightLeft size={18} aria-hidden="true" />Switch Task
        </button>}
        {switchedTo && <p role="status" aria-label="Task switch" className="py-1 text-center text-sm text-worker-go">Switched to {switchedTo}{offline?.events.length ? ' · Saved on this device, pending sync' : ''}</p>}
        <button onClick={tryClockOut} disabled={clockOut.isPending} className="w-btn-stop">
          <Square size={14} fill="currentColor" aria-hidden="true" />Clock Out
        </button>
        {clockOut.error && !showShort && <p role="alert" className="text-center text-sm text-[#ff9c93]">{errMsg(clockOut.error)}</p>}
      </div>
        </div>
      </div>
      <Link to="/worker/incident" className="w-link mx-auto mt-4 md:mt-8"><ShieldAlert size={17} aria-hidden="true" />Report an incident</Link>
      {switching && <SwitchTaskSheet active={active} workday={elapsed} task={taskElapsed} onClose={() => setSwitching(false)}
        onSwitched={(label) => { setSwitching(false); setSwitchedTo(label); }} />}
      {confirming && !showShort && (
        <ConfirmClockOutDialog elapsed={elapsed} job={active.job.name} busy={clockOut.isPending}
          onConfirm={confirmClockOut} onCancel={() => setConfirming(false)} />
      )}
      {showShort && (
        <ShortEntryDialog
          minutes={Math.floor(elapsed / 60_000)} minimum={active.minimumMinutes} busy={discard.isPending}

          error={errMsg(discard.error)} onKeep={() => setShowShort(false)}
          onDiscard={() => discard.mutate(undefined, { onSuccess: () => setShowShort(false) })}
        />
      )}
    </div>
  );
}

export function ClockPage() {
  const status = useClockStatus();
  const offline = useOfflineWorker();
  const clockIn = useClockIn();
  const context = useOutletContext<{ employeeName?: string } | null>();
  const [step, setStep] = useState<'home' | 'job' | 'type'>('home');
  const [job, setJob] = useState<PickerJob | null>(null);
  const [identityId, setIdentityId] = useState<string | undefined>();

  if (status.isLoading) return <p className="my-auto text-center text-sm text-worker-muted">Loading…</p>;
  if (status.isError || !status.data) {
    return <p role="alert" className="my-auto text-center text-sm text-[#ff9c93]">Could not load your clock status. {errMsg(status.error)}</p>;
  }
  if (status.data.active) return <ActiveView status={status.data} employeeName={context?.employeeName} />;

  if (step === 'job') {
    return <JobStep onPick={(j) => { setJob(j); setStep('type'); }} onCancel={() => setStep('home')} />;
  }
  if (step === 'type' && job) {
    return (
      <TypeStep job={job.name} busy={clockIn.isPending} error={errMsg(clockIn.error)} onBack={() => setStep('job')}
        onStart={(workTypeId, isTailgate) =>
          clockIn.mutate({ jobId: job.id, workTypeId, isTailgate, ...(identityId ? { identityId } : {}) }, { onSuccess: () => { haptic(40); setStep('home'); } })} />
    );
  }

  const identities = status.data.identities;
  const start = (id?: string) => { setIdentityId(id); clockIn.reset(); setStep('job'); };
  return (
    <div className="flex flex-1 flex-col">
      <p className="text-[15px] text-worker-muted">{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}</p>
      <h1 className="mt-1 text-[32px] font-semibold leading-tight tracking-[-0.025em]">{greeting()}{context?.employeeName ? `, ${context.employeeName}` : ''}</h1>
      <p className="mt-2 text-base text-worker-soft">Ready to start?</p>
      {offline && !offline.snapshot && <p className="mt-2 text-sm leading-relaxed text-worker-muted">Connect and wait for this device to be ready before saving attendance offline.</p>}
      {offline?.snapshot && !offline.reachable && <p className="mt-2 text-sm leading-relaxed text-worker-muted">You are offline. Attendance saved on this device will sync automatically when your connection returns.</p>}
      <div className="mt-7">
        {identities === undefined ? <button onClick={() => start()} className="w-btn bg-worker-teal text-[#04211f] hover:bg-[#2fdcc8]">Clock In<ArrowRight size={17} aria-hidden="true" /></button>
          : identities.length ? <>
            <p className="mb-3 text-sm font-medium text-worker-soft">{identities.length === 1 ? 'Your work profile' : 'Choose a work profile'}</p>
            <IdentityCards identities={identities} onClockIn={start} />
          </> : <p className="w-card p-5 text-[15px] text-worker-soft">No active identities are available. Contact your administrator.</p>}
      </div>
      <Link to="/worker/incident" className="w-link mt-6 self-start"><ShieldAlert size={17} aria-hidden="true" />Report an incident</Link>
    </div>
  );
}
