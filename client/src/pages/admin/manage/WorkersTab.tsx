import { useState, type FormEvent } from 'react';
import {
  useCreateWorker, useDeleteWorker, useResetPassword, useSetWorkerActive, useUpdateWorker, useWorkers, type Worker,
} from '../../../lib/adminApi';
import { Avatar, cardHoverCls, ErrorText, FormCard, inputCls, Loading, Modal, primaryBtn, StatusDot } from '../../../components/ui';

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
