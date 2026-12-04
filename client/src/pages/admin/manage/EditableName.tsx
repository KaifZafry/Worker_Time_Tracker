import { useRef, useState, type FormEvent } from 'react';
import { ErrorText } from '../../../components/ui';

export function EditableName({ name, kind, save }: { name: string; kind: string; save: (name: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const saving = useRef(false);

  const commit = async () => {
    if (saving.current) return;
    const next = draft.trim();
    if (!next || next === name) { setEditing(false); setDraft(name); return; }
    saving.current = true;
    setPending(true);
    setError(null);
    try {
      await save(next);
      setEditing(false);
    } catch (err) {
      setError(err);
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  if (!editing) return <button type="button" title="Click to edit name" onClick={() => { setDraft(name); setError(null); setEditing(true); }} className="min-w-0 truncate text-left hover:text-blue-600 focus-visible:outline-blue-500">{name}</button>;
  return (
    <form className="min-w-0 flex-1" onSubmit={(e: FormEvent) => { e.preventDefault(); void commit(); }}>
      <input autoFocus aria-label={`${kind} name`} maxLength={80} value={draft} disabled={pending}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => { void commit(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setEditing(false); setDraft(name); } }}
        className="w-full rounded border border-blue-500 bg-transparent px-1 py-0.5 text-sm outline-none" />
      <ErrorText error={error} />
    </form>
  );
}
