import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { loginRequestSchema } from '@medislot/shared';
import { homeFor, useAuth } from '../auth/AuthProvider.tsx';
import { errorMessage } from '../lib/api.ts';
import { validate } from '../lib/form.ts';
import { Alert, Button, Card, Field } from '../components/ui.tsx';

// Seeded fake accounts (apps/api/src/db/seed.ts), one per role, so a visitor
// can try every dashboard. They share the demo password.
const DEMO_ACCOUNTS = [
  { label: 'Patient', email: 'asha.patel@example.com' },
  { label: 'Doctor', email: 'meera.iyer@example.com' },
  { label: 'Clinic admin', email: 'admin.lotus@example.com' },
];
const DEMO_PASSWORD = 'demo-password';

export function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  // Where the user was going before RequireRole sent them here.
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    // Stop the browser's own full-page form submit; we send JSON instead.
    e.preventDefault();
    const v = validate(loginRequestSchema, { email, password });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setError(null);
    setBusy(true);
    try {
      const user = await login(v.data.email, v.data.password);
      navigate(from ?? homeFor(user.role), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <h1 className="mb-6 text-2xl font-bold">Log in</h1>
      <Card>
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <Field
            id="email"
            label="Email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
          />
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
          />
          <Button type="submit" busy={busy} className="w-full">
            Log in
          </Button>
        </form>
      </Card>
      <div className="mt-6 rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <p className="font-medium text-slate-700">Try a demo account</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {DEMO_ACCOUNTS.map((a) => (
            <Button
              key={a.email}
              variant="secondary"
              onClick={() => {
                setEmail(a.email);
                setPassword(DEMO_PASSWORD);
              }}
            >
              {a.label}
            </Button>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Fills in the form; then press Log in. Password: {DEMO_PASSWORD}
        </p>
      </div>
      <p className="mt-4 text-sm text-slate-600">
        New here?{' '}
        <Link to="/signup" state={{ from }} className="font-medium text-teal-800 hover:underline">
          Create a patient account
        </Link>
      </p>
    </div>
  );
}
