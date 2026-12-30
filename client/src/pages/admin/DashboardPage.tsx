import {
  AlertTriangle, BellRing, Briefcase, CalendarDays, CheckCircle2, ChevronDown, Clock, ImageOff, ShieldAlert, Timer, Users, X,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Avatar, Badge, cardCls, cardHoverCls, EmptyState, ErrorText, inputCls, PageHeader, secondaryBtn, sectionHeading, Skeleton, StatusDot,
} from '../../components/ui';
import {
  useAcknowledgeIncident, useDashboard, useDismissAlert, useIncidents,
  type AttentionAlert, type Dashboard, type IncidentDto,
} from '../../lib/dashboardApi';
import { formatDateTime, formatMinutes, formatTime } from '../../lib/format';
import { useElapsed } from '../../lib/useElapsed';

type Tone = 'brand' | 'success' | 'warning' | 'danger';
const TONE_ICON: Record<Tone, string> = {
  brand: 'bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-200',
  success: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400',
  warning: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400',
  danger: 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400',
};

function Stat({ label, value, hint, icon: Icon, tone }: { label: string; value: string | number; hint: string; icon: LucideIcon; tone: Tone }) {
  return (
    <div className={`${cardHoverCls} p-4 sm:p-5`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</div>
          <div className="mt-2 text-3xl font-bold tracking-tight text-slate-800 dark:text-white">{value}</div>
        </div>
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${TONE_ICON[tone]}`}><Icon size={18} /></div>
      </div>
      <div className="mt-3 truncate text-xs text-slate-500">{hint}</div>
    </div>
  );
}

const DANGER = 'border-red-100 bg-red-50 text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300';
const INFO = 'border-blue-100 bg-blue-50 text-blue-800 dark:border-blue-400/20 dark:bg-blue-500/10 dark:text-blue-200';
const WARN = 'border-amber-100 bg-amber-50 text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300';
const ALERT_STYLE: Record<AttentionAlert['kind'], { tone: string; icon: LucideIcon }> = {
  incident: { tone: DANGER, icon: ShieldAlert },
  'long-running': { tone: DANGER, icon: Timer },
  'clock-in': { tone: INFO, icon: Clock },
  'clock-out': { tone: INFO, icon: CheckCircle2 },
  discarded: { tone: WARN, icon: AlertTriangle },
  'short-entry': { tone: WARN, icon: AlertTriangle },
};

function AttentionRow({ a, tz }: { a: AttentionAlert; tz: string }) {
  const dismiss = useDismissAlert();
  const ack = useAcknowledgeIncident();
  const isIncident = a.kind === 'incident';
  const { tone, icon: Icon } = ALERT_STYLE[a.kind];
  return (
    <div className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition-colors duration-150 ${tone}`}>
      <Icon size={15} className="shrink-0" />
      <span className="min-w-0 flex-1 font-medium">{a.message}</span>
      <span className="hidden shrink-0 text-[10px] opacity-70 sm:inline">{formatTime(a.at, tz)}</span>
      {/* A long-running session clears itself when the worker clocks out. */}
      {a.kind !== 'long-running' && (
        <button aria-label="Dismiss" disabled={dismiss.isPending || ack.isPending}
          title={isIncident ? 'Mark as acknowledged' : 'Dismiss'}
          onClick={() => (isIncident ? ack.mutate(a.refId) : dismiss.mutate(a))}
          className="shrink-0 rounded-md p-1 opacity-60 transition-opacity hover:bg-black/5 hover:opacity-100"><X size={14} /></button>
      )}
    </div>
  );
}

function IncidentPhoto({ src, n }: { src: string; n: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <a href={src} target="_blank" rel="noreferrer" aria-label={`Open photo ${n}`}
      className="group block h-20 w-20 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-white/10 dark:bg-slate-700">
      {failed ? (
        <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-[9px] text-slate-500"><ImageOff size={16} />Unavailable</span>
      ) : (
        <img src={src} alt={`Incident photo ${n}`} loading="lazy" onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
      )}
    </a>
  );
}

function IncidentCard({ i, tz }: { i: IncidentDto; tz: string }) {
  const ack = useAcknowledgeIncident();
  const open = i.status === 'open';
  return (
    <div className={`border-b border-slate-100 p-4 last:border-b-0 sm:p-5 dark:border-white/5 ${open ? 'border-l-[3px] border-l-red-400' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={i.worker.name} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800 dark:text-white">
              {i.worker.name}
              {open ? <Badge tone="danger">Pending</Badge> : <Badge tone="success"><CheckCircle2 size={10} />Acknowledged</Badge>}
            </div>
            <div className="text-[11px] text-slate-500">
              {formatDateTime(i.createdAt, tz)}{i.job && <> · <span className="inline-flex items-center gap-1"><Briefcase size={10} />{i.job.name}</span></>}
            </div>
          </div>
        </div>
        {open ? (
          <button onClick={() => ack.mutate(i.id)} disabled={ack.isPending} className={`${secondaryBtn} !px-3 !py-1.5 text-xs`}>Acknowledge</button>
        ) : (
          i.acknowledgedBy && <span className="text-[11px] text-slate-500">by {i.acknowledgedBy}</span>
        )}
      </div>
      <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-600 dark:text-slate-300">{i.description}</p>
      {i.photos.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">{i.photos.map((src, n) => <IncidentPhoto key={src} src={src} n={n + 1} />)}</div>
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
  const pending = list.filter((i) => i.status === 'open').length;
  return (
    <section className="mt-8" aria-labelledby="incidents-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="incidents-h" className={`${sectionHeading} text-red-600 dark:text-red-400`}>Incident reports ({list.length})</h2>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <input type="date" aria-label="From" value={from || range?.from || ''} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} !w-auto !py-1.5 text-xs`} />
          to
          <input type="date" aria-label="To" value={to || range?.to || ''} onChange={(e) => setTo(e.target.value)} className={`${inputCls} !w-auto !py-1.5 text-xs`} />
        </div>
      </div>
      {pending > 0 && (
        <div role="status" className={`mb-3 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${DANGER}`}>
          <ShieldAlert size={15} />{pending} {pending === 1 ? 'incident requires' : 'incidents require'} your attention
        </div>
      )}
      <div className={`${cardCls} overflow-hidden`}>
        {incidents.isError ? <div className="p-4"><ErrorText error={incidents.error} /></div>
          : incidents.isLoading ? <div className="space-y-3 p-4"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
          : list.length === 0 ? <EmptyState icon={<CheckCircle2 size={18} />} title="No incidents in this range" hint="Reports submitted by workers will appear here." />
          : list.map((i) => <IncidentCard key={i.id} i={i} tz={tz} />)}
      </div>
    </section>
  );
}

function WorkingCard({ w, serverNow }: { w: Dashboard['currentlyWorking'][number]; serverNow: string }) {
  const elapsed = useElapsed(w.startedAt, serverNow);
  return (
    <div className={`${cardHoverCls} p-4`}>
      <div className="flex items-start gap-3">
        <Avatar name={w.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-slate-800 dark:text-white">{w.name}</div>
          <div className="mt-0.5 truncate text-xs text-slate-500">{w.identity ? `${w.identity} · ` : ''}{w.workType}</div>
        </div>
        <Badge tone="success"><StatusDot active />Active</Badge>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-white/5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          <Briefcase size={12} className="shrink-0 text-slate-400" /><span className="truncate">{w.job}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1 text-sm font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
          <Timer size={13} />{formatMinutes(Math.floor(elapsed / 60_000))}
        </div>
      </div>
    </div>
  );
}

function ActivityRow({ row, tz }: { row: Dashboard['activity'][number]; tz: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`${cardCls} overflow-hidden transition-shadow duration-200 ${open ? 'shadow-lift' : ''}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-white/5">
        <Avatar name={row.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-white">
            {row.name}{row.isActive && <Badge tone="success"><StatusDot active />Working</Badge>}
          </div>
          <div className="text-[11px] text-slate-500">{row.entries.length} {row.entries.length === 1 ? 'entry' : 'entries'}</div>
        </div>
        <span className="text-sm font-bold tabular-nums text-slate-700 dark:text-slate-200">{formatMinutes(row.totalMinutes)}</span>
        <ChevronDown size={16} className={`text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="divide-y divide-slate-100 border-t border-slate-100 bg-slate-50/60 px-4 dark:divide-white/5 dark:border-white/5 dark:bg-white/[0.02]">
          {row.entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-xs text-slate-500">
              <span className="min-w-0">
                <b className="font-semibold text-slate-700 dark:text-slate-200">{e.job}</b> · {e.workType}
                {e.identity && <span> · {e.identity}</span>}
                <span className="ml-2 font-mono text-[10px] text-slate-500">{formatTime(e.startedAt, tz)} → {e.endedAt ? formatTime(e.endedAt, tz) : 'Active'}</span>
              </span>
              <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatMinutes(e.minutes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, tone = 'text-slate-500', icon, children }: { title: string; tone?: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className={`${sectionHeading} mb-3 flex items-center gap-1.5 ${tone}`}>{icon}{title}</h2>
      {children}
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading dashboard">
      <Skeleton className="mb-6 h-12 w-72" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((n) => <Skeleton key={n} className="h-32" />)}</div>
      <Skeleton className="mt-8 h-40" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function DashboardPage() {
  const dash = useDashboard();
  if (dash.isLoading) return <DashboardSkeleton />;
  if (dash.isError || !dash.data) return <ErrorText error={dash.error ?? new Error('failed')} />;
  const d = dash.data;
  const dateLabel = new Date(`${d.today}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const jobsActive = new Set(d.currentlyWorking.map((w) => w.job)).size;
  const { stats } = d;

  return (
    <div>
      <PageHeader title="Dashboard Overview" subtitle="Live workforce activity, hours and items that need your attention.">
        <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 shadow-card dark:border-white/10 dark:bg-slate-800 dark:text-slate-300">
          <CalendarDays size={14} className="text-blue-600 dark:text-blue-300" />{dateLabel}
        </span>
      </PageHeader>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active now" value={stats.activeNow} icon={Clock} tone="success"
          hint={stats.activeNow === 0 ? 'Nobody is clocked in' : `Across ${jobsActive} ${jobsActive === 1 ? 'job' : 'jobs'}`} />
        <Stat label="Workers today" value={stats.workersToday} icon={Users} tone="brand"
          hint={`${d.entryCountToday} ${d.entryCountToday === 1 ? 'entry' : 'entries'} logged today`} />
        <Stat label="Hours today" value={formatMinutes(stats.minutesToday)} icon={Timer} tone="warning"
          hint={stats.workersToday > 0 ? `${formatMinutes(Math.round(stats.minutesToday / stats.workersToday))} average per worker` : 'No time logged yet'} />
        <Stat label="Hours this week" value={formatMinutes(stats.minutesWeek)} icon={CalendarDays} tone="brand"
          hint={`${formatMinutes(stats.minutesToday)} of it logged today`} />
      </div>

      {d.attention.length > 0 && (
        <Section title={`Attention (${d.attention.length})`} tone="text-amber-600 dark:text-amber-400" icon={<BellRing size={13} />}>
          <div className="space-y-2">{d.attention.map((a) => <AttentionRow key={`${a.kind}:${a.refId}`} a={a} tz={d.timezone} />)}</div>
        </Section>
      )}

      <IncidentSection tz={d.timezone} />

      <Section title="Currently working">
        {d.currentlyWorking.length === 0
          ? <div className={cardCls}><EmptyState icon={<Users size={18} />} title="Nobody is clocked in" hint="Workers appear here as soon as they clock in." /></div>
          : <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{d.currentlyWorking.map((w) => <WorkingCard key={w.entryId} w={w} serverNow={d.serverNow} />)}</div>}
      </Section>

      <Section title={`Today's activity (${d.entryCountToday} ${d.entryCountToday === 1 ? 'entry' : 'entries'})`}>
        <div className="space-y-2">
          {d.activity.length === 0 && <div className={cardCls}><EmptyState icon={<CalendarDays size={18} />} title="No time recorded today" /></div>}
          {d.activity.map((r) => <ActivityRow key={r.workerId} row={r} tz={d.timezone} />)}
        </div>
      </Section>
    </div>
  );
}
