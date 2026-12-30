import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ErrorText, inputCls, secondaryBtn } from '../../components/ui';

interface Item { id: string; segmented?: boolean; eventId: string; kind: 'conflict' | 'flag'; worker: string; identity: string; job: string; workType: string; action: string; recordedAt: string; receivedAt: string; reason: string; acknowledgmentAvailable: boolean; originalPayload: { deviceId?: string; sessionId?: string; sequence?: number; serverEntryId?: string; isTailgate?: boolean } | null; entryId: string | null; reviewedAt: string | null; reviewedBy: string | null; reviewNote: string | null; status: 'pending' | 'reviewed' | 'resolved' | 'reversed' | 'synced' | 'closed'; closure: null | { note: string; at: string; adminId: string }; resolution: null | { id: string; note: string; at: string; adminId: string; auditId: string; reversedAt: string | null; reversalNote: string | null; reversedBy: string | null; previousCorrections: { entryId: string; reversalNote: string; reversedAt: string }[] } }
function ReviewRow({ item }: { item: Item }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [correctionEntryId, setCorrectionEntryId] = useState('');
  const review = useMutation({ mutationFn: () => api(`/admin/offline-review/${item.id}/review`, { method: 'POST', body: { note, ...(correctionEntryId.trim() ? { correctionEntryId: correctionEntryId.trim() } : {}) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'offline-review'] }) });
  const resolve = useMutation({ mutationFn: () => api(`/admin/offline-review/${item.id}/resolve`, { method: 'POST', body: { note, correctionEntryId: correctionEntryId.trim() } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'offline-review'] }) });
  const close = useMutation({ mutationFn: (wholeWorkday: boolean) => api(`/admin/offline-review/${item.id}/close`, { method: 'POST', body: { note, ...(wholeWorkday ? { wholeWorkday } : {}) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'offline-review'] }) });
  const reverse = useMutation({ mutationFn: () => api(`/admin/offline-resolutions/${item.resolution!.id}/reverse`, { method: 'POST', body: { note, expectedEntryId: item.entryId } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
  const replace = useMutation({ mutationFn: () => api(`/admin/offline-resolutions/${item.resolution!.id}/replace`, { method: 'POST', body: { note, correctionEntryId: correctionEntryId.trim() } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
  const busy = review.isPending || resolve.isPending || close.isPending || reverse.isPending || replace.isPending;
  return <div className="space-y-2 border-t border-amber-200 py-3 text-xs">
    <p className="font-semibold">{item.worker} · {item.identity} · {item.job} · {item.workType}</p>
    <p className="font-semibold">Status: {item.status}</p>
    <p>{item.kind === 'conflict' ? 'Conflict' : 'Audit flag'}: {item.reason}</p>
    <p>Original {item.action === 'in' ? 'clock-in' : item.action === 'switch' ? 'task switch' : 'clock-out'}: {new Date(item.recordedAt).toLocaleString()} · received {new Date(item.receivedAt).toLocaleString()}</p>
    <p>Event {item.eventId}{item.entryId ? ` · Time entry ${item.entryId}` : ''}</p>
    {item.originalPayload ? <p>Device {item.originalPayload.deviceId ?? 'unavailable'} · session {item.originalPayload.sessionId ?? 'unavailable'} · sequence {item.originalPayload.sequence ?? 'unavailable'}{item.originalPayload.serverEntryId ? ` · original server entry ${item.originalPayload.serverEntryId}` : ''} · tailgate {item.originalPayload.isTailgate == null ? 'unavailable' : item.originalPayload.isTailgate ? 'yes' : 'no'}</p> : item.kind === 'conflict' && <p>Original device payload unavailable.</p>}
    {item.kind === 'conflict' && !item.acknowledgmentAvailable && <p>The original payload hash is unavailable. Closure cannot automatically acknowledge this device event; preserve the device record for manual recovery.</p>}
    {item.resolution && <p>Resolved {new Date(item.resolution.at).toLocaleString()} by admin {item.resolution.adminId}: {item.resolution.note}. Audit {item.resolution.auditId}.</p>}
    {item.resolution?.reversedAt && <p>Correction reversed {new Date(item.resolution.reversedAt).toLocaleString()} by admin {item.resolution.reversedBy}: {item.resolution.reversalNote}. No replacement is linked yet.</p>}
    {item.resolution?.previousCorrections?.map(previous => <p key={previous.entryId}>Previous entry {previous.entryId} reversed {new Date(previous.reversedAt).toLocaleString()}: {previous.reversalNote}.</p>)}
    {item.closure && <p>Administratively closed {new Date(item.closure.at).toLocaleString()} by admin {item.closure.adminId}: {item.closure.note}. No attendance was created by this action.</p>}
    {item.reviewedAt && <p>Reviewed {new Date(item.reviewedAt).toLocaleString()} by admin {item.reviewedBy ?? 'unavailable'}: {item.reviewNote}.</p>}
    {(review.isSuccess || resolve.isSuccess) && <p role="status">{resolve.isSuccess ? 'Correction linked and conflict resolved.' : 'Review recorded.'}</p>}
    {(item.status === 'pending' || item.status === 'reviewed') && <><p>Use the timesheet controls to make any needed audited correction. Reviewing this item does not remove the worker’s pending event.</p>
    <input className={inputCls} placeholder="Review note (required)" aria-label="Review note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
    <input className={inputCls} placeholder="Corrected time entry ID (optional)" aria-label="Corrected time entry ID" value={correctionEntryId} onChange={(e) => setCorrectionEntryId(e.target.value)} />
    <ErrorText error={review.error} />
    <ErrorText error={resolve.error} />
    <ErrorText error={close.error} />
    {!item.reviewedAt && <button className={secondaryBtn} disabled={!note.trim() || busy} onClick={() => review.mutate()}>Record review</button>}
    {item.kind === 'conflict' && !item.segmented && <button className={secondaryBtn} disabled={!note.trim() || !correctionEntryId.trim() || busy} onClick={() => resolve.mutate()}>Resolve with audited correction</button>}
    {item.kind === 'conflict' && <button className={secondaryBtn} disabled={!note.trim() || busy} onClick={() => { if (window.confirm('Close this event without creating worked time? A matching event must be reviewed separately.')) close.mutate(false); }}>Close without worked time</button>}
    {item.kind === 'conflict' && item.segmented && <><p>This workday contains task switches. Add one time entry per task under Timesheets, then close the workday’s events together.</p>
      <button className={secondaryBtn} disabled={!note.trim() || busy} onClick={() => { if (window.confirm('Close all rejected events of this workday? Only time entries you added will count.')) close.mutate(true); }}>Close whole workday</button></>}
    </>}
    {item.resolution && <><input className={inputCls} placeholder="Reversal or replacement reason" aria-label="Reversal or replacement reason" maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
      <ErrorText error={reverse.error} /><ErrorText error={replace.error} />
      {!item.resolution.reversedAt ? <button className={secondaryBtn} disabled={busy || !note.trim()} onClick={() => { if (window.confirm('Reverse and void this correction? It will no longer count as worked time.')) reverse.mutate(); }}>Reverse correction</button> : <><p>Create an audited replacement using the timesheet controls, then link it here.</p><input className={inputCls} placeholder="Replacement time entry ID" aria-label="Replacement time entry ID" value={correctionEntryId} onChange={e => setCorrectionEntryId(e.target.value)} /><button className={secondaryBtn} disabled={busy || !note.trim() || !correctionEntryId.trim()} onClick={() => replace.mutate()}>Link replacement</button></>}
    </>}
  </div>;
}
export function OfflineReviewPanel() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('outstanding');
  const [workerId, setWorkerId] = useState('');
  const [identityId, setIdentityId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const params = new URLSearchParams({ page: String(page), status });
  if (/^[0-9a-f]{24}$/i.test(workerId)) params.set('workerId', workerId);
  if (/^[0-9a-f]{24}$/i.test(identityId)) params.set('identityId', identityId);
  if (from) params.set('from', new Date(`${from}T00:00:00.000Z`).toISOString());
  if (to) params.set('to', new Date(`${to}T23:59:59.999Z`).toISOString());
  const items = useQuery({ queryKey: ['admin', 'offline-review', params.toString()], queryFn: () => api<{ items: Item[]; total: number; pageSize: number }>(`/admin/offline-review?${params}`) });
  return <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
    <button className="text-sm font-semibold" onClick={() => setOpen(!open)} aria-expanded={open}>Offline attendance review{items.data ? ` (${items.data.total})` : ''}</button>
    {open && <><div className="mt-2 grid gap-2 sm:grid-cols-5">
      <select className={inputCls} aria-label="Review status" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>{['outstanding', 'all', 'pending', 'reviewed', 'resolved', 'reversed', 'synced', 'closed'].map(v => <option key={v} value={v}>{v}</option>)}</select>
      <input className={inputCls} placeholder="Worker ID" aria-label="Filter worker ID" value={workerId} onChange={e => { setWorkerId(e.target.value); setPage(1); }} />
      <input className={inputCls} placeholder="Identity ID" aria-label="Filter identity ID" value={identityId} onChange={e => { setIdentityId(e.target.value); setPage(1); }} />
      <input className={inputCls} type="date" aria-label="From date UTC" value={from} onChange={e => { setFrom(e.target.value); setPage(1); }} />
      <input className={inputCls} type="date" aria-label="To date UTC" value={to} onChange={e => { setTo(e.target.value); setPage(1); }} />
    </div><ErrorText error={items.error} />{items.isLoading && <p>Loading review items…</p>}{items.data?.items.length === 0 && <p className="mt-2 text-xs">No matching review items.</p>}{items.data?.items.map((item) => <ReviewRow key={item.id} item={item} />)}
    {items.data && <div className="flex gap-2"><button className={secondaryBtn} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page}</span><button className={secondaryBtn} disabled={page * items.data.pageSize >= items.data.total} onClick={() => setPage(page + 1)}>Next</button></div>}</>}
  </section>;
}
