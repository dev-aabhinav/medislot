import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import type { Role } from '@medislot/shared';
import { useAuth } from '../auth/AuthProvider.tsx';
import { ApiStatus } from './ApiStatus.tsx';
import { DemoResetButton } from './DemoResetButton.tsx';

// The frame around every page: demo banner, header with navigation for the
// user's role, and the page itself (<Outlet />). On small screens the links
// fold into a menu button.

const NAV: Record<Role | 'guest', { to: string; label: string }[]> = {
  guest: [
    { to: '/doctors', label: 'Find a doctor' },
    { to: '/lab', label: 'Concurrency Lab' },
  ],
  patient: [
    { to: '/doctors', label: 'Find a doctor' },
    { to: '/appointments', label: 'My appointments' },
    { to: '/lab', label: 'Concurrency Lab' },
  ],
  doctor: [
    { to: '/doctor', label: 'My day' },
    { to: '/doctor/schedule', label: 'Weekly hours' },
    { to: '/doctor/leave', label: 'Leave' },
    { to: '/lab', label: 'Concurrency Lab' },
  ],
  clinic_admin: [
    { to: '/admin', label: 'Clinic' },
    { to: '/admin/doctors', label: 'Doctors' },
    { to: '/admin/jobs', label: 'Failed jobs' },
    { to: '/lab', label: 'Concurrency Lab' },
  ],
};

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const links = NAV[user?.role ?? 'guest'];

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-lg px-3 py-2 text-sm font-medium ${isActive ? 'bg-teal-50 text-teal-800' : 'text-slate-700 hover:bg-slate-100'}`;

  return (
    <div className="flex min-h-screen flex-col">
      {/* Required on every page of the public demo. */}
      <div
        role="note"
        className="bg-amber-100 px-4 py-2 text-center text-sm font-medium text-amber-900"
      >
        Demo only – not for real medical bookings.
      </div>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <Link to="/" className="text-lg font-bold tracking-tight text-teal-800">
            MediSlot
          </Link>
          <button
            type="button"
            className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 md:hidden"
            aria-expanded={open}
            aria-controls="main-nav"
            onClick={() => setOpen((o) => !o)}
          >
            Menu
          </button>
          <nav
            id="main-nav"
            aria-label="Main"
            className={`${open ? 'flex' : 'hidden'} absolute left-0 right-0 top-[6.5rem] z-10 flex-col gap-1 border-b border-slate-200 bg-white p-3 md:static md:flex md:flex-row md:items-center md:border-0 md:p-0`}
            onClick={() => setOpen(false)}
          >
            {links.map((l) => (
              // `end` on dashboard roots so "/doctor" isn't highlighted on "/doctor/leave".
              <NavLink
                key={l.to}
                to={l.to}
                end={l.to === '/doctor' || l.to === '/admin'}
                className={linkClass}
              >
                {l.label}
              </NavLink>
            ))}
            {user ? (
              <div className="flex items-center gap-2 md:ml-3 md:border-l md:border-slate-200 md:pl-3">
                <span className="hidden text-sm text-slate-500 lg:inline">{user.fullName}</span>
                <button
                  type="button"
                  className="rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-100"
                  onClick={async () => {
                    await logout();
                    navigate('/');
                  }}
                >
                  Log out
                </button>
              </div>
            ) : (
              <>
                <NavLink to="/login" className={linkClass}>
                  Log in
                </NavLink>
                <Link
                  to="/signup"
                  className="rounded-lg bg-teal-700 px-3 py-2 text-center text-sm font-medium text-white hover:bg-teal-800"
                >
                  Sign up
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <Outlet />
      </main>
      <footer className="flex flex-wrap justify-center gap-x-4 gap-y-1 border-t border-slate-200 px-4 py-6 text-xs text-slate-500">
        <span>MediSlot demo · fake doctors and clinics · never enter real health information</span>
        <ApiStatus />
        <DemoResetButton />
      </footer>
    </div>
  );
}
