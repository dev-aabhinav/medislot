// One error type for every "expected" failure (bad input, not logged in,
// forbidden, conflict). Routes `throw new HttpError(...)`; the central error
// handler in app.ts turns it into a JSON response. Anything that is not an
// HttpError is a bug and becomes a generic 500.

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  // (No "constructor(readonly status...)" shorthand: that is TypeScript-only
  // syntax that generates code, which Node's type stripping can't run.)
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const unauthorized = () => new HttpError(401, 'UNAUTHENTICATED', 'Please log in');
export const forbidden = () =>
  new HttpError(403, 'FORBIDDEN', 'You do not have permission to do this');
