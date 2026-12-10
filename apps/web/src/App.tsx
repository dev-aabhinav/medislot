import { createBrowserRouter, RouterProvider } from 'react-router';
import type { ReactNode } from 'react';
import type { Role } from '@medislot/shared';
import { AuthProvider, RequireRole } from './auth/AuthProvider.tsx';
import { Layout } from './components/Layout.tsx';
import { Home } from './pages/Home.tsx';
import { Login } from './pages/Login.tsx';
import { Signup } from './pages/Signup.tsx';
import { NotFound } from './pages/NotFound.tsx';
import { DoctorSearch } from './pages/patient/DoctorSearch.tsx';
import { DoctorDetail } from './pages/patient/DoctorDetail.tsx';
import { Appointments } from './pages/patient/Appointments.tsx';
import { DoctorDay } from './pages/doctor/DoctorDay.tsx';
import { WeeklySchedule } from './pages/doctor/WeeklySchedule.tsx';
import { Leave } from './pages/doctor/Leave.tsx';
import { ClinicOverview } from './pages/admin/ClinicOverview.tsx';
import { Doctors } from './pages/admin/Doctors.tsx';
import { FailedJobs } from './pages/admin/FailedJobs.tsx';
import { ConcurrencyLab } from './pages/lab/ConcurrencyLab.tsx';

// Every page and who may see it. Browsing doctors is public; booking and the
// dashboards need a login with the right role (the API checks again).
const only = (roles: Role[], page: ReactNode) => <RequireRole roles={roles}>{page}</RequireRole>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <Home /> },
      { path: '/login', element: <Login /> },
      { path: '/signup', element: <Signup /> },
      { path: '/doctors', element: <DoctorSearch /> },
      { path: '/doctors/:id', element: <DoctorDetail /> },
      { path: '/lab', element: <ConcurrencyLab /> },
      { path: '/appointments', element: only(['patient'], <Appointments />) },
      { path: '/doctor', element: only(['doctor'], <DoctorDay />) },
      { path: '/doctor/schedule', element: only(['doctor'], <WeeklySchedule />) },
      { path: '/doctor/leave', element: only(['doctor'], <Leave />) },
      { path: '/admin', element: only(['clinic_admin'], <ClinicOverview />) },
      { path: '/admin/doctors', element: only(['clinic_admin'], <Doctors />) },
      { path: '/admin/jobs', element: only(['clinic_admin'], <FailedJobs />) },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
