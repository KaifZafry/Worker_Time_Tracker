import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { PageHeader, primaryBtn } from '../../components/ui';
import { SettingsTab } from './manage/SettingsTab';
import { TypesTab } from './manage/TypesTab';
import { WorkersTab } from './manage/WorkersTab';
import { ZonesTab } from './manage/ZonesTab';

const TABS = [
  { to: 'types', label: 'Types', newLabel: 'New' },
  { to: 'workers', label: 'Workers', newLabel: 'New' },
  { to: 'zones', label: 'Zones', newLabel: 'New Zone' },
  { to: 'settings', label: 'Settings', newLabel: null },
];

export function ManagePage() {
  const [formFor, setFormFor] = useState<string | null>(null);
  const { pathname } = useLocation();
  const current = TABS.find((t) => pathname.endsWith(`/${t.to}`));
  const form = (tab: string) => ({ showForm: formFor === tab, closeForm: () => setFormFor(null) });

  return (
    <div>
      <PageHeader title="Manage" subtitle="Work types, workers, zones and organization settings.">
        {current?.newLabel && (
          <button onClick={() => setFormFor(current.to)} className={`${primaryBtn} flex items-center gap-1.5 !py-2 text-xs`}>
            <Plus size={14} />{current.newLabel}
          </button>
        )}
      </PageHeader>
      <div className="mb-5 overflow-x-auto">
        <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-card dark:border-white/10 dark:bg-slate-800">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} onClick={() => setFormFor(null)}
              className={({ isActive }) => `rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ${isActive ? 'bg-blue-600 text-white shadow-card' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}>
              {t.label}
            </NavLink>
          ))}
        </div>
      </div>
      <Routes>
        <Route index element={<Navigate to="types" replace />} />
        <Route path="types" element={<TypesTab {...form('types')} />} />
        <Route path="workers" element={<WorkersTab {...form('workers')} />} />
        <Route path="zones" element={<ZonesTab {...form('zones')} />} />
        <Route path="settings" element={<SettingsTab />} />
      </Routes>
    </div>
  );
}
