import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { haptic } from '../../lib/haptics';
import { useElapsed } from '../../lib/useElapsed';
import {
  useClockIn, useClockOut, useClockStatus, useDiscardSession, usePickerJobs, usePickerTypes, useRecordSickDay,
  type ClockStatus, type PickerJob,
} from '../../lib/workerApi';

const cardBtn =
  'w-full rounded-lg border border-worker-line bg-worker-card px-3.5 py-3 text-left text-sm font-semibold text-white hover:border-slate-500 active:bg-slate-800';

const pad = (n: number) => String(n).padStart(2, '0');
export function formatElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : e ? 'Something went wrong' : null);

function IdentityCards({ identities, activeId, onClockIn, onClockOut, elapsed, job, busy }: {
  identities: { id: string; name: string; label: string }[]; activeId?: string;
  onClockIn?: (id: string) => void; onClockOut?: () => void; elapsed?: number; job?: string; busy?: boolean;
}) {
  return <div className="mt-5 grid w-full max-w-2xl grid-cols-1 gap-3 text-left sm:grid-cols-2">
    {identities.map((identity) => {
      const active = identity.id === activeId;
      return <section key={identity.id} aria-label={`${identity.name}${identity.label ? `, ${identity.label}` : ''}`}
        className={`flex min-w-0 flex-col rounded-2xl border p-4 shadow-sm ${active ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-worker-line bg-worker-card'}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0"><h2 className="truncate text-sm font-bold text-white">{identity.name}</h2>
            <p className="mt-1 text-xs text-worker-muted">{identity.label || 'Worker'}</p></div>
          <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${active ? 'bg-emerald-400/15 text-emerald-300' : 'bg-slate-700/60 text-slate-300'}`}>{active ? 'Working' : 'Not working'}</span>
        </div>
        {active && <div className="mt-4"><p className="font-mono text-2xl font-bold tabular-nums">{formatElapsed(elapsed ?? 0)}</p><p className="mt-1 truncate text-xs text-worker-muted">{job}</p></div>}
        <button type="button" onClick={() => active ? onClockOut?.() : onClockIn?.(identity.id)} disabled={busy || (!!activeId && !active)}
          className={`mt-4 w-full rounded-lg px-4 py-2.5 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-red-500 text-white' : 'bg-white text-slate-900'}`}>
          {active ? 'Clock Out' : 'Clock In'}
        </button>
      </section>;
    })}
  </div>;
}

function Steps({ step }: { step: 1 | 2 }) {
  return (
    <div className="mb-3 grid grid-cols-2 gap-1.5">
      <div className="h-0.5 rounded bg-white" />
      <div className={`h-0.5 rounded ${step === 2 ? 'bg-white' : 'bg-worker-line'}`} />
    </div>
  );
}

function JobStep({ onPick, onCancel }: { onPick: (j: PickerJob) => void; onCancel: () => void }) {
  const jobs = usePickerJobs(true);
  return (
    <div>
      <Steps step={1} />
      <h2 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-white">Select Job</h2>
      {jobs.isLoading && <p className="text-xs text-worker-muted">Loading…</p>}
      <div className="space-y-2">
        {jobs.data?.map((j) => (
          <button key={j.id} onClick={() => onPick(j)} className={cardBtn}>
            {j.name}
            {j.address && <div className="mt-0.5 text-[10px] font-normal text-worker-muted">{j.address}</div>}
          </button>
        ))}
      </div>
      <button onClick={onCancel} className="mt-4 block w-full text-center text-xs text-worker-muted">Cancel</button>
    </div>
  );
}

function TypeStep({ onStart, onBack, busy, error }: {
  onStart: (workTypeId: string, isTailgate: boolean) => void; onBack: () => void; busy: boolean; error: string | null;
}) {
  const types = usePickerTypes(true);
  const [tailgate, setTailgate] = useState(false);
  return (
    <div>
      <Steps step={2} />
      <h2 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-white">Work Type</h2>
      <button onClick={() => setTailgate((t) => !t)} aria-pressed={tailgate}
        className={`mb-2 flex w-full items-center justify-between rounded-lg border px-3.5 py-3 text-sm ${tailgate ? 'border-amber-400/60 bg-amber-400/10 text-amber-200' : 'border-worker-line bg-worker-card text-worker-muted'}`}>
        Tailgate / Safety Meeting
        <span className="text-[10px] font-semibold">{tailgate ? 'ON' : 'OFF'}</span>
      </button>
      {types.isLoading && <p className="text-xs text-worker-muted">Loading…</p>}
      <div className="grid grid-cols-2 gap-2">
        {types.data?.map((t) => (
          <button key={t.id} disabled={busy} onClick={() => onStart(t.id, tailgate)}
            className={`${cardBtn} flex min-h-[44px] items-center justify-center text-center disabled:opacity-50`}>
            {t.name}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="mt-3 text-center text-xs text-red-400">{error}</p>}
      <button onClick={onBack} className="mt-4 block w-full text-center text-xs text-worker-muted">Back</button>
    </div>
  );
}

function ShortEntryDialog({ minutes, minimum, onKeep, onDiscard, busy, error, local }: {
  minutes: number; minimum: number; onKeep: () => void; onDiscard: () => void; busy: boolean; error: string | null; local?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
      <div role="alertdialog" aria-label="Session too short" className="w-full max-w-sm rounded-2xl border border-worker-line bg-worker-card p-5 text-center">
        <h2 className="text-sm font-bold">Session under {minimum} minutes</h2>
        <p className="mt-2 text-xs leading-relaxed text-worker-muted">
          You have worked {minutes} min. Sessions shorter than {minimum} minutes can&apos;t be saved. Keep working
          until {minimum} minutes{local ? '.' : ', or discard this session so it is not counted.'}
        </p>
        {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
        <div className="mt-4 space-y-2">
          <button onClick={onKeep} className="w-full rounded-lg bg-white py-2.5 text-sm font-bold text-slate-900">Keep working</button>
          {!local && <button onClick={onDiscard} disabled={busy}
            className="w-full rounded-lg border border-red-500/40 py-2.5 text-sm font-semibold text-red-400 disabled:opacity-50">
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
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
      <div role="alertdialog" aria-modal="true" aria-label="Confirm clock out" className="w-full max-w-sm rounded-2xl border border-worker-line bg-worker-card p-5 text-center">
        <h2 className="text-sm font-bold">Clock out?</h2>
        <p className="mt-2 text-xs leading-relaxed text-worker-muted">
          You have worked <span className="font-mono font-semibold text-white">{formatElapsed(elapsed)}</span> on {job}.
        </p>
        <div className="mt-4 space-y-2">
          <button onClick={onConfirm} disabled={busy} autoFocus className="w-full rounded-lg bg-red-500 py-2.5 text-sm font-bold text-white disabled:opacity-60">
            Clock Out
          </button>
          <button onClick={onCancel} className="w-full rounded-lg border border-worker-line py-2.5 text-sm font-semibold text-slate-300">
            Keep working
          </button>
        </div>
      </div>
    </div>
  );
}

function ActiveView({ status }: { status: ClockStatus }) {
  const active = status.active!;
  const clockOut = useClockOut();
  const discard = useDiscardSession();
  const [showShort, setShowShort] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const elapsed = useElapsed(active.startedAt, status.serverNow);
  const tooShort = elapsed < active.minimumMinutes * 60_000;

  const tryClockOut = () => {
    if (tooShort) return setShowShort(true);
    setConfirming(true);
  };
  const confirmClockOut = () => {
    // If this device's clock disagreed with the server's, the server answers SHORT_ENTRY and we show the dialog.
    clockOut.mutate(undefined, {
      onSuccess: () => haptic([40, 40, 40]),
      onError: (e) => { setConfirming(false); if (e instanceof ApiError && e.code === 'SHORT_ENTRY') setShowShort(true); },
    });
  };

  const activeIdentity = active.identity;
  const displayedIdentities = activeIdentity && !status.identities?.some((i) => i.id === activeIdentity.id)
    ? [activeIdentity, ...(status.identities ?? [])] : status.identities ?? [];
  const multiple = displayedIdentities.length > 1 && !!activeIdentity;

  return (
    <div className="flex flex-1 flex-col items-center justify-center py-4 text-center">
      {multiple ? <IdentityCards identities={displayedIdentities} activeId={activeIdentity?.id} onClockOut={tryClockOut}
        elapsed={elapsed} job={active.job.name} busy={clockOut.isPending} /> : <>
      <p className="text-xs font-semibold uppercase tracking-wide text-emerald-400">Working</p>
      {active.identity && <p className="mt-2 text-xs text-worker-muted">{active.identity.name}{active.identity.label ? ` · ${active.identity.label}` : ''}</p>}
      <p className="mt-3 font-mono text-5xl font-bold tabular-nums" aria-live="off">{formatElapsed(elapsed)}</p>
      <p className="mt-3 text-sm font-semibold">{active.job.name}</p>
      <p className="text-xs text-worker-muted">
        {active.workType.name}{active.isTailgate ? ' · Tailgate' : ''}
        {active.travelMinutes > 0 ? ` · +${active.travelMinutes}m travel` : ''}
      </p>
      <button onClick={tryClockOut} disabled={clockOut.isPending}
        className="mt-8 flex h-36 w-36 items-center justify-center rounded-full bg-red-500 text-base font-bold text-white shadow-lg shadow-red-500/20 active:scale-95 disabled:opacity-60">
        Clock Out
      </button>
      </>}
      {clockOut.error && !showShort && <p role="alert" className="mt-4 text-xs text-red-400">{errMsg(clockOut.error)}</p>}
      <Link to="/worker/incident" className="mt-8 text-xs text-worker-muted underline-offset-2 hover:text-white hover:underline">
        Report an incident
      </Link>
      {confirming && !showShort && (
        <ConfirmClockOutDialog elapsed={elapsed} job={active.job.name} busy={clockOut.isPending}
          onConfirm={confirmClockOut} onCancel={() => setConfirming(false)} />
      )}
      {showShort && (
        <ShortEntryDialog
          minutes={Math.floor(elapsed / 60_000)} minimum={active.minimumMinutes} busy={discard.isPending}
          local={active.id.includes('-')}
          error={errMsg(discard.error)} onKeep={() => setShowShort(false)}
          onDiscard={() => discard.mutate(undefined, { onSuccess: () => setShowShort(false) })}
        />
      )}
    </div>
  );
}

export function ClockPage() {
  const status = useClockStatus();
  const clockIn = useClockIn();
  const sick = useRecordSickDay();
  const [step, setStep] = useState<'home' | 'job' | 'type'>('home');
  const [job, setJob] = useState<PickerJob | null>(null);
  const [identityId, setIdentityId] = useState<string | undefined>();

  if (status.isLoading) return <p className="my-auto text-center text-xs text-worker-muted">Loading…</p>;
  if (status.isError || !status.data) {
    return <p role="alert" className="my-auto text-center text-xs text-red-400">Could not load your clock status. {errMsg(status.error)}</p>;
  }
  if (status.data.active) return <ActiveView status={status.data} />;

  if (step === 'job') {
    return <JobStep onPick={(j) => { setJob(j); setStep('type'); }} onCancel={() => setStep('home')} />;
  }
  if (step === 'type' && job) {
    return (
      <TypeStep busy={clockIn.isPending} error={errMsg(clockIn.error)} onBack={() => setStep('job')}
        onStart={(workTypeId, isTailgate) =>
          clockIn.mutate({ jobId: job.id, workTypeId, isTailgate, ...(identityId ? { identityId } : {}) }, { onSuccess: () => { haptic(40); setStep('home'); } })} />
    );
  }

  const s = status.data.sick;
  return (
    <div className="flex flex-1 flex-col items-center justify-center py-4 text-center">
      <p className="text-xs text-worker-muted">Ready to start?</p>
      <p className="mt-2 text-xs text-worker-muted">Connect for your first clock-in each day. Later clock-ins and clock-outs can be saved offline on this device.</p>
      {(status.data.identities?.length ?? 0) > 1 ? <IdentityCards identities={status.data.identities!}
        onClockIn={(id) => { setIdentityId(id); clockIn.reset(); setStep('job'); }} /> :
        status.data.identities?.length === 0 ? null : <button onClick={() => { setIdentityId(status.data!.identities?.[0]?.id); clockIn.reset(); setStep('job'); }}
        className="mt-4 flex h-36 w-36 items-center justify-center rounded-full bg-white text-base font-bold text-slate-900 shadow-lg active:scale-95">Clock In</button>}
      {status.data.identities?.length === 0 && <p className="mt-4 text-xs text-worker-muted">No active identities are available. Contact your administrator.</p>}
      <button
        disabled={sick.isPending || s.remaining <= 0 || s.recordedToday}
        onClick={() => { if (window.confirm('Record an unpaid sick day for today?')) sick.mutate(); }}
        className="mt-8 rounded-lg border border-worker-line px-4 py-2 text-xs font-semibold text-slate-300 hover:border-slate-500 disabled:opacity-50">
        {s.recordedToday ? 'Sick Day Recorded' : 'Record Sick Day'}
      </button>
      <p className="mt-2 text-[10px] text-worker-muted">{s.remaining} of {s.allowed} sick days remaining</p>
      {sick.error && <p role="alert" className="mt-2 text-xs text-red-400">{errMsg(sick.error)}</p>}
      <Link to="/worker/incident" className="mt-6 text-xs text-worker-muted underline-offset-2 hover:text-white hover:underline">
        Report an incident
      </Link>
    </div>
  );
}
