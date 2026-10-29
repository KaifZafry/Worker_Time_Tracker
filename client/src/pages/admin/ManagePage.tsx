import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { primaryBtn } from '../../components/ui';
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
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} onClick={() => setFormFor(null)}
              className={({ isActive }) => `rounded-lg px-3 py-1.5 text-xs font-medium ${isActive ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-slate-800'}`}>
              {t.label}
            </NavLink>
          ))}
        </div>
        {current?.newLabel && (
          <button onClick={() => setFormFor(current.to)} className={`${primaryBtn} flex items-center gap-1 !py-1.5 text-xs`}>
            <Plus size={14} />{current.newLabel}
          </button>
        )}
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
