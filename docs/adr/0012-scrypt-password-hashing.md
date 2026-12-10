# ADR 0012: scrypt for password hashing

**Status:** Accepted (M1). Settles the hash choice left open in ADR 0006.

## Context

Passwords must be stored so that a stolen database doesn't reveal them. That
needs a deliberately slow, salted, memory-hard hash.

## Decision

`scrypt` from Node's built-in `crypto` module, with N = 2^15, r = 8, p = 1,
a 16-byte random salt and a 64-byte key. Stored as
`scrypt$N$r$p$salt$hash` so parameters can be raised later without breaking
old hashes. Comparison uses `timingSafeEqual`. Login always runs one hash,
against a dummy when the email is unknown, so timing doesn't reveal accounts.

## Alternatives considered

- **argon2id**: the current first choice in OWASP's guidance. Rejected for
  now because the Node packages are native add-ons (compiled C), which adds
  install and Docker build risk. scrypt is also on OWASP's list and needs nothing extra.
- **bcrypt**: also a native add-on, and silently ignores bytes past 72.
- **SHA-256 (even salted)**: rejected: far too fast, billions of guesses
  per second on a GPU.

## Consequences / trade-offs

- OWASP suggests N = 2^17 for scrypt (128 MiB per hash). We use 2^15
  (32 MiB) because the free hosting tier has 512 MB RAM and a few
  simultaneous logins at 128 MiB each could run it out of memory. Because the
  parameters are stored per hash, raising N later only needs a rehash on next login.
- Hashing runs on libuv's thread pool, so it doesn't block other requests.
  The pool has 4 threads by default, which caps hashes in flight. Login rate limiting comes in M5.

## Interview explanation

"Passwords are hashed with scrypt from Node's standard library: salted,
memory-hard, compared in constant time. I chose memory cost 2^15 instead of
OWASP's 2^17 because of the 512 MB free tier, and stored the parameters in
each hash so I can raise them later without a migration."
