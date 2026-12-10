import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { signupRequestSchema } from '@medislot/shared';
import { useAuth } from '../auth/AuthProvider.tsx';
import { errorMessage } from '../lib/api.ts';
import { validate } from '../lib/form.ts';
import { Alert, Button, Card, Field } from '../components/ui.tsx';

// Sign-up always creates a PATIENT. Doctors are added by a clinic admin.
export function Signup() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const v = validate(signupRequestSchema, form);
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setError(null);
    setBusy(true);
    try {
      await signup(v.data.fullName, v.data.email, v.data.password);
      navigate(from ?? '/doctors', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <h1 className="mb-2 text-2xl font-bold">Create a patient account</h1>
      <p className="mb-6 text-sm text-slate-600">
        Use a made-up name and an address like you@example.com. This is a demo.
      </p>
      <Card>
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <Field
            id="fullName"
            label="Full name"
            autoComplete="name"
            value={form.fullName}
            onChange={set('fullName')}
            error={errors.fullName}
          />
          <Field
            id="email"
            label="Email"
            type="email"
            autoComplete="email"
            value={form.email}
            onChange={set('email')}
            error={errors.email}
          />
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete="new-password"
            hint="At least 8 characters."
            value={form.password}
            onChange={set('password')}
            error={errors.password}
          />
          <Button type="submit" busy={busy} className="w-full">
            Create account
          </Button>
        </form>
      </Card>
      <p className="mt-4 text-sm text-slate-600">
        Already have an account?{' '}
        <Link to="/login" state={{ from }} className="font-medium text-teal-800 hover:underline">
          Log in
        </Link>
      </p>
    </div>
  );
}
