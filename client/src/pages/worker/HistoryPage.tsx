import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { formatDay, formatHoursDecimal, formatMinutes, formatShortDate, formatTime } from '../../lib/format';
import { useHistory, type HistoryDay } from '../../lib/historyApi';

const card = 'rounded-xl border border-worker-line bg-worker-card';

function DayRow({ day, tz, defaultOpen }: { day: HistoryDay; tz: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`${card} overflow-hidden`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between px-3 py-2.5 text-left">
        <span className="text-xs font-semibold">{formatDay(day.date)}</span>
        <span className="flex items-center gap-2 text-xs">
          <span className="text-[10px] text-worker-muted">{day.entries.length} {day.entries.length === 1 ? 'entry' : 'entries'}</span>
          <b>{formatMinutes(day.totalMinutes)}</b>
          {open ? <ChevronUp size={13} className="text-worker-muted" /> : <ChevronDown size={13} className="text-worker-muted" />}
        </span>
      </button>
      {open && (
        <div className="space-y-1.5 px-2 pb-2">
          {day.entries.map((e) => (
            <div key={e.id} className="flex items-center justify-between rounded-lg bg-white/5 px-2.5 py-2">
              <div className="min-w-0">
                <div className="truncate text-[11px]">
                  <b>{e.job}</b> <span className="ml-1 text-worker-muted">{e.workType}{e.isTailgate ? ' · Tailgate' : ''}{e.identity ? ` · ${e.identity}` : ''}</span>
                </div>
                <div className="mt-0.5 font-mono text-[9px] text-worker-muted">
                  {formatTime(e.startedAt, tz)} → {e.endedAt ? formatTime(e.endedAt, tz) : 'Active'}
                  {e.travelMinutes > 0 && ` · +${e.travelMinutes}m travel`}
                </div>
              </div>
              <b className="shrink-0 pl-2 text-[11px]">{formatMinutes(e.minutes)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function HistoryPage() {
  const history = useHistory();
  if (history.isLoading) return <p className="pt-20 text-center text-xs text-worker-muted">Loading…</p>;
  if (history.isError || !history.data) return <p role="alert" className="pt-20 text-center text-xs text-red-400">Could not load your history.</p>;
  const h = history.data;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className={`${card} p-3`}>
          <div className="text-[9px] uppercase tracking-wide text-worker-muted">This week</div>
          <div className="mt-1 text-xl font-bold">{formatMinutes(h.weekMinutes)}</div>
        </div>
        <div className={`${card} p-3`}>
          <div className="text-[9px] uppercase tracking-wide text-worker-muted">
            Last 14 days · {formatShortDate(h.period.from)} – {formatShortDate(h.period.to)}
          </div>
          <div className="mt-1 text-xl font-bold">{formatHoursDecimal(h.period.minutes)}</div>
        </div>
      </div>
      {h.days.length === 0 && <p className="py-10 text-center text-xs text-worker-muted">No time recorded yet.</p>}
      <div className="space-y-2">
        {h.days.map((d, i) => <DayRow key={d.date} day={d} tz={h.timezone} defaultOpen={i === 0} />)}
      </div>
    </div>
  );
}
