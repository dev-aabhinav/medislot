# ADR 0007: Zod schemas shared by API and web

**Status:** Accepted (M0)

## Context

Every request body, environment variable and API response has a shape. We
want it checked at runtime (untrusted input) and at compile time (our own code).

## Decision

Zod. Schemas live in `packages/shared` when both sides need them; `z.infer`
derives the TypeScript type from the schema so they never drift.

## Alternatives considered

- **Joi**: rejected: no TypeScript types from schemas.
- **Hand-written checks**: rejected: verbose and easy to forget.

## Interview explanation

"One Zod schema gives me both the runtime validator and the TypeScript type,
and the frontend imports the same schema, so a renamed field breaks the build
instead of production."
