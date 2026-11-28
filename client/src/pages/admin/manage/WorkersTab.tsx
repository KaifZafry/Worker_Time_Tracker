import { useState, type FormEvent } from 'react';
import {
  useCreateWorker, useDeleteWorker, useResetPassword, useSetWorkerActive, useUpdateWorker, useWorkers, useWorkerIdentities, useIdentityAction, useDeleteIdentity, useVerifyLegacyBaseline, type Worker, type WorkerIdentity,
} from '../../../lib/adminApi';
import { Avatar, cardHoverCls, ErrorText, FormCard, inputCls, Loading, Modal, primaryBtn, StatusDot } from '../../../components/ui';

function IdentityForm({ accountId, identity, onDone }: { accountId: string; identity?: WorkerIdentity; onDone: () => void }) {
  const action = useIdentityAction(accountId);
  const remove = useDeleteIdentity(accountId);
  const [name, setName] = useState(identity?.name ?? '');
  const [label, setLabel] = useState(identity?.label ?? '');
  const [rate, setRate] = useState(identity?.hourlyRate == null ? '' : String(identity.hourlyRate));
  const save = async (isActive = identity?.isActive ?? true) => {
    try {
      await action.mutateAsync({ id: identity?.id, name, label, hourlyRate: rate.trim() ? Number(rate) : null, isActive });
      onDone();
    } catch { /* mutation exposes the error below */ }
  };
  return <div className="space-y-2 rounded-lg border border-slate-200 p-3">
    <input aria-label="Identity name" placeholder="Identity name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
    <input aria-label="Identity role" placeholder="Role or label" value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} />
    <input aria-label="Identity hourly rate" placeholder="Hourly rate ($)" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls} />
    <ErrorText error={action.error ?? remove.error} />
    <div className="flex gap-3"><button type="button" disabled={!name.trim() || action.isPending} onClick={() => void save()} className={primaryBtn}>Save identity</button>
      {identity && <button type="button" disabled={action.isPending} onClick={() => void save(!identity.isActive)} className="text-sm text-slate-600">{identity.isActive ? 'Deactivate' : 'Activate'}</button>}
      {identity && !identity.isLegacy && <button type="button" disabled={remove.isPending} className="text-sm text-red-600" onClick={async () => {
        if (window.confirm(`Delete ${identity.name}? Identities with attendance must be deactivated instead.`)) {
          try { await remove.mutateAsync(identity.id); onDone(); } catch { /* shown below */ }
        }
      }}>Delete</button>}
      <button type="button" onClick={onDone} className="text-sm text-slate-500">Cancel</button></div>
  </div>;
}

function IdentityManager({ worker }: { worker: Worker }) {
  const identities = useWorkerIdentities(worker.id);
  const baseline = useVerifyLegacyBaseline(worker.id);
  const [editing, setEditing] = useState<WorkerIdentity | 'new' | null>(null);
  const legacy = identities.data?.find((i) => i.isLegacy);
  const rate = legacy ? legacy.hourlyRate : worker.hourlyRate;
  return <div className="space-y-2 border-t border-slate-200 pt-3">
    <p className="text-sm font-semibold">Additional worker identities</p>
    <p className="text-xs text-slate-500">The worker signs in using the same account.</p>
    {identities.isLoading && <Loading />}
    <ErrorText error={identities.error} />
    <ErrorText error={baseline.error} />
    {identities.data && !legacy?.rateHistoryKnownFrom && <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
      <p>Offline use needs an administrator to verify the current legacy rate. Earlier rate history remains unknown.</p>
      <button type="button" className="mt-2 font-semibold underline" disabled={baseline.isPending} onClick={() => {
        if (window.confirm(`Verify the current legacy rate as ${rate == null ? 'unset' : `$${rate}/hour`}? This applies from now and does not establish historical rates.`)) void baseline.mutateAsync(rate).catch(() => {});
      }}>Verify current rate for offline use</button>
    </div>}
    {baseline.data && <p className="text-xs text-amber-800">Baseline effective {new Date(baseline.data.effectiveAt).toLocaleString()}. {baseline.data.historicalEntries} earlier entries retain their snapshots; earlier rates may require review.</p>}
    {legacy?.rateHistoryKnownFrom && <p className="text-xs text-slate-500">Legacy rate history starts {new Date(legacy.rateHistoryKnownFrom).toLocaleString()}; earlier rates are not established.</p>}
    {identities.data?.map((i) => <button type="button" key={i.id} onClick={() => setEditing(i)} className="block w-full rounded border border-slate-200 p-2 text-left text-sm">
      {i.name}{i.label ? ` · ${i.label}` : ''} {i.hourlyRate == null ? '' : `· $${i.hourlyRate}/hr`} {i.isActive ? '' : '· Inactive'}
    </button>)}
    {editing ? <IdentityForm key={editing === 'new' ? 'new' : editing.id} accountId={worker.id} identity={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
      : <button type="button" onClick={() => setEditing('new')} className="text-sm font-semibold text-blue-600">Add identity</button>}
  </div>;
}

function NewWorkerForm({ onClose }: { onClose: () => void }) {
  const create = useCreateWorker();
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(f);
    onClose();
  };
  return (
    <FormCard title="New worker" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <input autoFocus placeholder="Full name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={inputCls} />
        <input type="email" placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} className={inputCls} />
        <input type="password" autoComplete="new-password" placeholder="Password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} className={inputCls} />
        <ErrorText error={create.error} />
        <div className="flex items-center gap-3">
          <button disabled={!f.name.trim() || !f.email || f.password.length < 8 || create.isPending} className={primaryBtn}>Create Worker</button>
          <button type="button" onClick={onClose} className="text-sm text-slate-500">Cancel</button>
        </div>
      </form>
    </FormCard>
  );
}

function EditWorkerModal({ worker, onClose }: { worker: Worker; onClose: () => void }) {
  const update = useUpdateWorker();
  const reset = useResetPassword();
  const setActive = useSetWorkerActive();
  const del = useDeleteWorker();
  const [f, setF] = useState({
    name: worker.name, email: worker.email, phone: worker.phone,
    rate: worker.hourlyRate == null ? '' : String(worker.hourlyRate),
  });
  const [resetting, setResetting] = useState(false);
  const [newPw, setNewPw] = useState('');
  const error = update.error ?? reset.error ?? setActive.error ?? del.error;

  const save = async () => {
    await update.mutateAsync({
      id: worker.id, name: f.name, email: f.email, phone: f.phone,
      hourlyRate: f.rate.trim() === '' ? null : Number(f.rate),
    });
    onClose();
  };
  const label = 'mb-1 block text-[11px] text-slate-500';

  return (
    <Modal title="Edit Worker" onClose={onClose}>
      <div><label className={label}>Name</label><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={inputCls} /></div>
      <div><label className={label}>Email</label><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} className={inputCls} /></div>
      <div><label className={label}>Phone</label><input placeholder="Optional" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} className={inputCls} /></div>
      <div><label className={label}>Hourly Rate ($)</label><input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} className={inputCls} /></div>
      <IdentityManager worker={worker} />

      {resetting ? (
        <div className="space-y-2">
          <input type="password" autoComplete="new-password" autoFocus placeholder="New password (min 8)" value={newPw} onChange={(e) => setNewPw(e.target.value)} className={inputCls} />
          <div className="flex gap-3">
            <button disabled={newPw.length < 8 || reset.isPending} className={primaryBtn}
              onClick={async () => { await reset.mutateAsync({ id: worker.id, password: newPw }); setResetting(false); setNewPw(''); }}>
              Set password
            </button>
            <button onClick={() => setResetting(false)} className="text-sm text-slate-500">Cancel</button>
          </div>
        </div>
      ) : (
        <button onClick={() => setResetting(true)} className="w-full rounded-lg bg-blue-50 py-2.5 text-sm font-semibold text-blue-600 hover:bg-blue-100">
          Reset Password
        </button>
      )}
      <ErrorText error={error} />
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={update.isPending} className={primaryBtn}>Save</button>
        <button onClick={async () => { await setActive.mutateAsync({ id: worker.id, active: !worker.isActive }); onClose(); }}
          className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
          {worker.isActive ? 'Deactivate' : 'Activate'}
        </button>
        <button onClick={async () => { if (confirm(`Delete ${worker.name}? This cannot be undone.`)) { await del.mutateAsync(worker.id); onClose(); } }}
          className="ml-auto text-sm text-slate-500 hover:text-red-500">Delete</button>
      </div>
    </Modal>
  );
}

export function WorkersTab({ showForm, closeForm }: { showForm: boolean; closeForm: () => void }) {
  const workers = useWorkers();
  const [editing, setEditing] = useState<Worker | null>(null);

  return (
    <div>
      {showForm && <NewWorkerForm onClose={closeForm} />}
      {workers.isLoading ? <Loading /> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {workers.data?.map((w) => (
            <button key={w.id} onClick={() => setEditing(w)} className={`${cardHoverCls} flex items-center gap-3 px-4 py-3 text-left`}>
              <Avatar name={w.name} muted={!w.isActive} />
              <div className="min-w-0">
                <div className={`flex items-center gap-1.5 text-sm font-semibold ${w.isActive ? '' : 'text-slate-500'}`}>
                  {w.name}<StatusDot active={w.isActive} />
                </div>
                <div className="truncate text-[11px] text-slate-500">{w.email}</div>
                <div className="truncate text-[11px] text-slate-500">
                  {[w.hourlyRate != null && `$${w.hourlyRate}/hr`, `Sick: ${w.sickDaysUsed}/${w.sickDaysAllowed}`].filter(Boolean).join(' · ')}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
      {editing && <EditWorkerModal key={editing.id} worker={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
