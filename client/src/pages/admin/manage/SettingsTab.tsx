import { useState, type FormEvent } from 'react';
import { useAddHoliday, useHolidays, usePrefillBc, useRemoveHoliday } from '../../../lib/adminApi';
import { cardCls, ErrorText, inputCls, Loading, primaryBtn } from '../../../components/ui';

export function SettingsTab() {
  const holidays = useHolidays();
  const add = useAddHoliday();
  const remove = useRemoveHoliday();
  const prefill = usePrefillBc();
  const [date, setDate] = useState('');
  const [label, setLabel] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await add.mutateAsync({ date, label });
    setDate('');
    setLabel('');
  };
  const smallLabel = 'mb-1 block text-[11px] text-slate-500';

  return (
    <div className={`${cardCls} p-5`}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Statutory holidays</h3>
        <button onClick={() => prefill.mutate(new Date().getFullYear())} disabled={prefill.isPending}
          className="rounded-lg border border-slate-200 transition-colors px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
          Pre-fill BC Holidays
        </button>
      </div>
      {holidays.isLoading ? <Loading /> : (
        <ul>
          {holidays.data?.map((h) => (
            <li key={h.id} className="flex items-baseline justify-between border-b border-slate-300 py-2 text-sm">
              <span><span className="font-medium">{h.label}</span> <span className="ml-1 font-mono text-[10px] text-slate-500">{h.date}</span></span>
              <button onClick={() => remove.mutate(h.id)} className="text-xs text-slate-500 hover:text-red-500">Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="mt-4 flex items-end gap-3">
        <div><label className={smallLabel}>Date</label><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></div>
        <div className="flex-1"><label className={smallLabel}>Label</label><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Canada Day" className={inputCls} /></div>
        <button disabled={!date || !label.trim() || add.isPending} className={primaryBtn}>Add</button>
      </form>
      <div className="mt-2"><ErrorText error={add.error ?? prefill.error ?? remove.error} /></div>
    </div>
  );
}
