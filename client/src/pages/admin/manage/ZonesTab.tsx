import { useState, type FormEvent } from 'react';
import { useCreateZone, useRenameZone, useSetTravelTime, useZones, type TravelTime } from '../../../lib/adminApi';
import { cardCls, ErrorText, FormCard, inputCls, Loading, primaryBtn } from '../../../components/ui';
import { EditableName } from './EditableName';

const key = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

function MatrixCell({ value, onSave }: { value: number | undefined; onSave: (m: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = draft.trim() === '' ? null : Math.round(Number(draft));
    setDraft(null);
    if (next !== null && (!Number.isFinite(next) || next < 0)) return;
    if (next !== (value ?? null)) onSave(next);
  };
  return (
    <input
      inputMode="numeric"
      value={draft ?? (value === undefined ? '' : String(value))}
      placeholder="-"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      className="w-14 rounded-md border border-transparent bg-transparent px-1 py-1 text-center text-xs font-semibold text-slate-700 placeholder:text-slate-300 hover:border-slate-200 focus:border-blue-500 focus:bg-white focus:outline-none"
    />
  );
}

export function ZonesTab({ showForm, closeForm }: { showForm: boolean; closeForm: () => void }) {
  const zones = useZones();
  const create = useCreateZone();
  const rename = useRenameZone();
  const setTravel = useSetTravelTime();
  const [name, setName] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(name);
    setName('');
    closeForm();
  };

  const list = zones.data?.zones ?? [];
  const minutes = new Map((zones.data?.travelTimes ?? []).map((t: TravelTime) => [key(t.zoneAId, t.zoneBId), t.minutes]));

  return (
    <div>
      {showForm && (
        <FormCard title="New zone" onClose={closeForm}>
          <form onSubmit={submit} className="space-y-3">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Masset, Skidegate" className={inputCls} />
            <ErrorText error={create.error} />
            <div className="flex items-center gap-3">
              <button disabled={!name.trim() || create.isPending} className={primaryBtn}>Add Zone</button>
              <button type="button" onClick={closeForm} className="text-sm text-slate-500">Cancel</button>
            </div>
          </form>
        </FormCard>
      )}
      {zones.isLoading ? <Loading /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((z) => <div key={z.id} className={`${cardCls} px-4 py-3.5 text-sm font-medium`}><EditableName name={z.name} kind="Zone" save={(name) => rename.mutateAsync({ id: z.id, name })} /></div>)}
          </div>
          {list.length > 1 && (
            <div className="mt-6">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Travel times (minutes)</h3>
              <ErrorText error={setTravel.error} />
              <div className="overflow-x-auto">
                <table className="border-separate border-spacing-y-0.5 text-xs">
                  <thead>
                    <tr>
                      <th />
                      {list.map((z) => <th key={z.id} className="max-w-[5rem] truncate px-1 pb-1 text-center font-medium text-slate-500" title={z.name}>{z.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((row, i) => (
                      <tr key={row.id}>
                        <th className="whitespace-nowrap pr-3 text-right font-medium text-slate-500">{row.name}</th>
                        {list.map((col, j) => (
                          <td key={col.id} className="text-center">
                            {j <= i ? <span className="text-slate-200">{i === j ? '—' : ''}</span> : (
                              <MatrixCell
                                value={minutes.get(key(row.id, col.id))}
                                onSave={(m) => setTravel.mutate({ zoneAId: row.id, zoneBId: col.id, minutes: m })}
                              />
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
