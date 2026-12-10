import { Link } from 'react-router';
import { useAuth, homeFor } from '../auth/AuthProvider.tsx';

// The landing page: what MediSlot is, and the way in for each kind of visitor.
export function Home() {
  const { user } = useAuth();
  return (
    <div className="space-y-12">
      <section className="py-6 sm:py-12">
        <h1 className="max-w-2xl text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
          Book a doctor. Never share your slot.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-slate-600">
          MediSlot is a demo appointment system built around one rule: two patients must never
          receive the same slot, even when hundreds try to book it at the same moment.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            to="/doctors"
            className="rounded-lg bg-teal-700 px-5 py-3 font-medium text-white hover:bg-teal-800"
          >
            Find a doctor
          </Link>
          <Link
            to="/lab"
            className="rounded-lg border border-slate-300 bg-white px-5 py-3 font-medium text-slate-800 hover:bg-slate-50"
          >
            Try the Concurrency Lab
          </Link>
          {user && (
            <Link
              to={homeFor(user.role)}
              className="px-5 py-3 font-medium text-teal-800 hover:underline"
            >
              Go to my dashboard
            </Link>
          )}
        </div>
      </section>
      <section className="grid gap-4 sm:grid-cols-3">
        {[
          [
            'Hold, then confirm',
            'Picking a slot holds it for you for 5 minutes, so nobody can take it while you check out.',
          ],
          [
            'Waitlist',
            'Day full? Join the waitlist and get a 15-minute offer the moment someone cancels.',
          ],
          [
            'See it under load',
            'The Concurrency Lab fires hundreds of simultaneous requests at one slot and proves only one wins.',
          ],
        ].map(([title, text]) => (
          <div key={title} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold text-slate-900">{title}</h2>
            <p className="mt-2 text-sm text-slate-600">{text}</p>
          </div>
        ))}
      </section>
      <p className="text-sm text-slate-500">
        All doctors, clinics and patients here are invented. Demo logins are listed on the{' '}
        <Link to="/login" className="font-medium text-teal-800 hover:underline">
          log-in page
        </Link>
        .
      </p>
    </div>
  );
}
