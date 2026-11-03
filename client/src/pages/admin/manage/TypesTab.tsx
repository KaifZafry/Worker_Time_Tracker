import { useState, type FormEvent } from 'react';
import { useCreateWorkType, useUpdateWorkType, useWorkTypes } from '../../../lib/adminApi';
import { cardHoverCls, ErrorText, FormCard, inputCls, Loading, primaryBtn, StatusDot } from '../../../components/ui';

export function TypesTab({ showForm, closeForm }: { showForm: boolean; closeForm: () => void }) {
  const types = useWorkTypes();
  const create = useCreateWorkType();
  const update = useUpdateWorkType();
  const [name, setName] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(name);
    setName('');
    closeForm();
  };

  return (
    <div>
      {showForm && (
        <FormCard title="New work type" onClose={closeForm}>
          <form onSubmit={submit} className="space-y-3">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Roofing, Framing" className={inputCls} />
            <ErrorText error={create.error} />
            <div className="flex items-center gap-3">
              <button disabled={!name.trim() || create.isPending} className={primaryBtn}>Add</button>
              <button type="button" onClick={closeForm} className="text-sm text-slate-500">Cancel</button>
            </div>
          </form>
        </FormCard>
      )}
      {types.isLoading ? <Loading /> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {types.data?.map((t) => (
            <button key={t.id} title={t.isActive ? 'Click to deactivate' : 'Click to activate'}
              onClick={() => update.mutate({ id: t.id, isActive: !t.isActive })}
              className={`${cardHoverCls} flex items-center justify-between px-4 py-3.5 text-left text-sm font-medium ${t.isActive ? '' : 'text-slate-500'}`}>
              {t.name}
              <StatusDot active={t.isActive} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
