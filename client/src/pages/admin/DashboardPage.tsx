import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useState } from 'react';
import { Avatar, cardCls, ErrorText, inputCls, Loading, StatusDot } from '../../components/ui';
import {
  useAcknowledgeIncident, useDashboard, useDismissAlert, useIncidents,
  type AttentionAlert, type Dashboard, type IncidentDto,
} from '../../lib/dashboardApi';
import { formatDateTime, formatMinutes, formatTime } from '../../lib/format';
import { useElapsed } from '../../lib/useElapsed';

const heading = 'mb-2 text-[11px] font-semibold uppercase tracking-wide';

function Stat({ label, value, accent }: { label: string; value: string | number; accent?: boolean }) {
  return (
    <div className={`${cardCls} px-4 py-3`}>
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-1 text-2xl font-bold ${accent ? 'text-emerald-500' : ''}`}>{value}</div>
    </div>
  );
}

function AttentionRow({ a }: { a: AttentionAlert }) {
  const dismiss = useDismissAlert();
  const ack = useAcknowledgeIncident();
  const isIncident = a.kind === 'incident';
  return (
    <div className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-xs ${isIncident ? 'border-red-100 bg-red-50 text-red-600' : 'border-amber-100 bg-orange-50 text-amber-700'}`}>
      <span>{a.message}</span>
      <button aria-label="Dismiss" disabled={dismiss.isPending || ack.isPending}
        title={isIncident ? 'Mark as acknowledged' : 'Dismiss'}
        onClick={() => (isIncident ? ack.mutate(a.refId) : dismiss.mutate(a.refId))}
        className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
    </div>
  );
}

function IncidentCard({ i, tz }: { i: IncidentDto; tz: string }) {
  const ack = useAcknowledgeIncident();
  return (
    <div className="border-b border-slate-100 p-4 last:border-b-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold">{i.worker.name}{i.job && <span className="font-normal text-slate-400"> · {i.job.name}</span>}</div>
          <div className="text-[10px] text-slate-400">{formatDateTime(i.createdAt, tz)}</div>
        </div>
        {i.status === 'open' ? (
          <button onClick={() => ack.mutate(i.id)} disabled={ack.isPending}
            className="shrink-0 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50">Acknowledge</button>
        ) : (
          <span className="shrink-0 text-[10px] text-slate-400">Acknowledged{i.acknowledgedBy ? ` by ${i.acknowledgedBy}` : ''}</span>
        )}
      </div>
      <p className="mt-2 whitespace-pre-wrap text-xs text-slate-600">{i.description}</p>
      {i.photos.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {i.photos.map((src, n) => (
            <a key={src} href={src} target="_blank" rel="noreferrer" aria-label={`Open photo ${n + 1}`}>
              <img src={src} alt={`Incident photo ${n + 1}`} loading="lazy" className="h-16 w-16 rounded-lg border border-slate-200 object-cover" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function IncidentSection({ tz }: { tz: string }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const incidents = useIncidents(from, to);
  const range = incidents.data?.range;
  const list = incidents.data?.incidents ?? [];
  return (
    <section className="mt-6">
      <h2 className={`${heading} text-red-400`}>Incident reports ({list.length})</h2>
      <div className="mb-2 flex items-center gap-2 text-xs text-slate-400">
        <input type="date" aria-label="From" value={from || range?.from || ''} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} !w-auto !py-1 text-xs`} />
        to
        <input type="date" aria-label="To" value={to || range?.to || ''} onChange={(e) => setTo(e.target.value)} className={`${inputCls} !w-auto !py-1 text-xs`} />
      </div>
      <div className={cardCls}>
        {incidents.isError ? <div className="p-4"><ErrorText error={incidents.error} /></div>
          : list.length === 0 ? <p className="py-6 text-center text-xs text-slate-400">No incidents in this range</p>
          : list.map((i) => <IncidentCard key={i.id} i={i} tz={tz} />)}
      </div>
    </section>
  );
}

function WorkingCard({ w, serverNow }: { w: Dashboard['currentlyWorking'][number]; serverNow: string }) {
  const elapsed = useElapsed(w.startedAt, serverNow);
  return (
    <div className={`${cardCls} p-4`}>
      <div className="flex items-start gap-3">
        <Avatar name={w.name} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{w.name}</div>
          <div className="text-[11px] font-semibold text-emerald-500">{formatMinutes(Math.floor(elapsed / 60_000))}</div>
        </div>
        <StatusDot active />
      </div>
      <div className="mt-2 text-[11px] text-slate-500">{w.job}</div>
      <div className="text-[11px] text-slate-400">{w.workType}</div>
    </div>
  );
}

function ActivityRow({ row, tz }: { row: Dashboard['activity'][number]; tz: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cardCls}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-3 text-left">
        <Avatar name={row.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold">{row.name}{row.isActive && <StatusDot active />}</div>
          <div className="text-[11px] text-slate-400">{row.entries.length} {row.entries.length === 1 ? 'entry' : 'entries'} · {formatMinutes(row.totalMinutes)}</div>
        </div>
        {open ? <ChevronUp size={14} className="text-slate-400" /> : <ChevronDown size={14} className="text-slate-400" />}
      </button>
      {open && (
        <ul className="space-y-1 border-t border-slate-100 px-4 py-2">
          {row.entries.map((e) => (
            <li key={e.id} className="flex items-center justify-between text-[11px] text-slate-500">
              <span><b className="text-slate-700">{e.job}</b> · {e.workType}
                <span className="ml-2 font-mono text-[10px] text-slate-400">{formatTime(e.startedAt, tz)} → {e.endedAt ? formatTime(e.endedAt, tz) : 'Active'}</span>
              </span>
              <span className="font-semibold">{formatMinutes(e.minutes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DashboardPage() {
  const dash = useDashboard();
  if (dash.isLoading) return <Loading />;
  if (dash.isError || !dash.data) return <ErrorText error={dash.error ?? new Error('failed')} />;
  const d = dash.data;
  const dateLabel = new Date(`${d.today}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

  return (
    <div>
      <div className="mb-4 flex items-baseline justify-between">
        <h1 className="text-sm font-bold">Overview</h1>
        <span className="text-xs text-slate-400">{dateLabel}</span>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active now" value={d.stats.activeNow} accent />
        <Stat label="Workers today" value={d.stats.workersToday} />
        <Stat label="Hours today" value={d.stats.hoursToday.toFixed(1)} />
        <Stat label="Hours this week" value={d.stats.hoursWeek.toFixed(1)} />
      </div>

      {d.attention.length > 0 && (
        <section className="mt-6">
          <h2 className={`${heading} text-amber-500`}>Attention ({d.attention.length})</h2>
          <div className="space-y-2">{d.attention.map((a) => <AttentionRow key={`${a.kind}:${a.refId}`} a={a} />)}</div>
        </section>
      )}

      <IncidentSection tz={d.timezone} />

      <section className="mt-6">
        <h2 className={`${heading} text-slate-400`}>Currently working</h2>
        {d.currentlyWorking.length === 0
          ? <p className="text-xs text-slate-400">Nobody is clocked in.</p>
          : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{d.currentlyWorking.map((w) => <WorkingCard key={w.entryId} w={w} serverNow={d.serverNow} />)}</div>}
      </section>

      <section className="mt-6">
        <h2 className={`${heading} text-slate-400`}>Today&apos;s activity ({d.entryCountToday} {d.entryCountToday === 1 ? 'entry' : 'entries'})</h2>
        <div className="space-y-2">
          {d.activity.length === 0 && <p className="text-xs text-slate-400">No time recorded today.</p>}
          {d.activity.map((r) => <ActivityRow key={r.workerId} row={r} tz={d.timezone} />)}
        </div>
      </section>
    </div>
  );
}
