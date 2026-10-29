import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { homeFor, useAuth, type Role } from './AuthContext';

/** UI-level guard only; the API enforces the same rule independently. */
export function RequireRole({ role }: { role: Role }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.role !== role) return <Navigate to={homeFor(user.role)} replace />;
  return <Outlet />;
}
