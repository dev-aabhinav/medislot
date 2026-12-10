import { describe, expect, it } from 'vitest';
import { loginRequestSchema, signupRequestSchema } from './auth.ts';

describe('signupRequestSchema', () => {
  const valid = { email: 'asha@example.com', password: 'correct horse', fullName: 'Asha' };

  it('normalises email to trimmed lower case', () => {
    const parsed = signupRequestSchema.parse({ ...valid, email: '  Asha@Example.COM ' });
    expect(parsed.email).toBe('asha@example.com');
  });

  it.each([
    ['short password', { password: 'short' }],
    ['huge password', { password: 'x'.repeat(129) }],
    ['bad email', { email: 'not-an-email' }],
    ['empty name', { fullName: '   ' }],
  ])('rejects %s', (_label, override) => {
    expect(signupRequestSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });

  it('ignores a role field sent by the client', () => {
    const parsed = signupRequestSchema.parse({ ...valid, role: 'clinic_admin' });
    expect(parsed).not.toHaveProperty('role');
  });
});

describe('loginRequestSchema', () => {
  it('accepts any non-empty password', () => {
    expect(loginRequestSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });
});
