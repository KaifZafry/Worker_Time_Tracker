/** Phase-1 stand-in so routes and layouts are navigable; replaced by real screens in later phases. */
export function PagePlaceholder({ title, phase }: { title: string; phase: string }) {
  return (
    <div>
      <h1 className="text-sm font-bold text-slate-900 dark:text-white">{title}</h1>
      <p className="mt-2 text-xs text-slate-400">Implemented in {phase}.</p>
    </div>
  );
}
