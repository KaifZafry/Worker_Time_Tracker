import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';

export type Role = 'admin' | 'worker';
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

interface AuthState {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);
const ME_KEY = ['auth', 'me'];
const OFFLINE_USER = 'wsn-offline-user';
function rememberWorker(user: AuthUser | null) {
  try {
    if (user?.role === 'worker') localStorage.setItem(OFFLINE_USER, JSON.stringify({ id: user.id, name: user.name, role: user.role }));
    else localStorage.removeItem(OFFLINE_USER);
  } catch { /* Offline access is unavailable when storage is blocked. */ }
}
function rememberedWorker(): AuthUser | null {
  try {
    const user = JSON.parse(localStorage.getItem(OFFLINE_USER) ?? 'null');
    return user?.role === 'worker' && typeof user.id === 'string' && typeof user.name === 'string' ? { ...user, email: '' } : null;
  } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        const user = (await api<{ user: AuthUser }>('/auth/me')).user;
        rememberWorker(user);
        return user;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { rememberWorker(null); return null; }
        if (!(e instanceof ApiError)) return rememberedWorker();
        throw e;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  const loginMut = useMutation({
    mutationFn: (v: { email: string; password: string }) => api<{ user: AuthUser }>('/auth/login', { method: 'POST', body: v }),
    onSuccess: ({ user }) => { qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' }); rememberWorker(user); qc.setQueryData(ME_KEY, user); },
  });
  const logoutMut = useMutation({
    mutationFn: () => api<void>('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.setQueryData(ME_KEY, null);
      rememberWorker(null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
    },
  });

  const value: AuthState = {
    user: me.data ?? null,
    loading: me.isLoading,
    login: async (email, password) => (await loginMut.mutateAsync({ email, password })).user,
    logout: () => logoutMut.mutateAsync(),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used inside AuthProvider');
  return v;
}

export const homeFor = (role: Role) => (role === 'admin' ? '/admin' : '/worker');
