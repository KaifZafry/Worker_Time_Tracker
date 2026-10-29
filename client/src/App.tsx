import { Navigate, Route, Routes } from 'react-router-dom';
import { homeFor, useAuth } from './auth/AuthContext';
import { RequireRole } from './auth/RequireRole';
import { AdminLayout } from './layouts/AdminLayout';
import { WorkerLayout } from './layouts/WorkerLayout';
import { DashboardPage } from './pages/admin/DashboardPage';
import { JobsPage } from './pages/admin/JobsPage';
import { ManagePage } from './pages/admin/ManagePage';
import { TimesheetsPage } from './pages/admin/TimesheetsPage';
import { LoginPage } from './pages/LoginPage';
import { ClockPage } from './pages/worker/ClockPage';
import { HistoryPage } from './pages/worker/HistoryPage';
import { IncidentPage } from './pages/worker/IncidentPage';

function RootRedirect() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/login" element={<LoginPage />} />

      <Route element={<RequireRole role="admin" />}>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path="timesheets" element={<TimesheetsPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="manage/*" element={<ManagePage />} />
        </Route>
      </Route>

      <Route element={<RequireRole role="worker" />}>
        <Route path="/worker" element={<WorkerLayout />}>
          <Route index element={<ClockPage />} />
          <Route path="history" element={<HistoryPage />} />
          <Route path="incident" element={<IncidentPage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
