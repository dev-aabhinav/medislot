import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { PublicUser, Role } from '@medislot/shared';
import { api, ApiError } from '../lib/api.ts';
import { DEFAULT_TIMEZONE } from '../lib/format.ts';
import { Spinner } from '../components/ui.tsx';

// Who is logged in, available to every component through React context.
//
// The session itself is an HttpOnly cookie that JavaScript can't read (so an
// XSS bug can't steal it). The app learns who it is by asking /api/auth/me.

type AuthState = {
  user: PublicUser | null;
  // true until the first /me answer, so pages don't flash "logged out".
  loading: boolean;
  // The timezone to show times in: the user's own, or the default.
  timezone: string;
  login(email: string, password: string): Promise<PublicUser>;
  signup(fullName: string, email: string, password: string): Promise<PublicUser>;
  logout(): Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<{ user: PublicUser }>('/api/auth/me')
      .then((r) => setUser(r.user))
      // 401 just means "not logged in".
      .catch((err) => {
        if (!(err instanceof ApiError && err.status === 401)) console.error(err);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setUser(r.user);
    return r.user;
  }, []);

  const signup = useCallback(async (fullName: string, email: string, password: string) => {
    const r = await api<{ user: PublicUser }>('/api/auth/signup', {
      method: 'POST',
      body: { fullName, email, password },
    });
    setUser(r.user);
    return r.user;
  }, []);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
  }, []);

  // useMemo: a new object only when something changed, so components that
  // read the context don't re-render on every render of the provider.
  const value = useMemo(
    () => ({ user, loading, timezone: user?.timezone ?? DEFAULT_TIMEZONE, login, signup, logout }),
    [user, loading, login, signup, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

// Where each role lands after logging in.
export function homeFor(role: Role): string {
  return role === 'doctor' ? '/doctor' : role === 'clinic_admin' ? '/admin' : '/appointments';
}

// Wraps pages that need a login (and optionally a role). This only hides
// pages; the API enforces the same rules on every request, which is what
// actually protects the data.
export function RequireRole({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner label="Checking your session" />;
  if (!user)
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}
