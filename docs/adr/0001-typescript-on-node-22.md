# ADR 0001: TypeScript on Node 22, run directly (no build step)

**Status:** Accepted (M0)

## Context

The API, worker and web app all need a language. Booking code passes many
similar-looking values around (slot ids, doctor ids, UTC timestamps); mixing
them up is a real bug risk. The project must stay small enough for one person
to explain end to end.

## Decision

TypeScript everywhere, on Node.js 22. The backend `.ts` files are run
**directly by Node** using its built-in _type stripping_ (on by default since
Node 22.18): Node deletes the type annotations and runs what is left. `tsc` is
used only as a checker (`noEmit: true`), in the editor and in CI.

To make this safe, `tsconfig.base.json` turns on `erasableSyntaxOnly`, which
forbids TypeScript features that would need code generation (enums,
namespaces, parameter properties), and imports use the real `.ts` file name.

## Alternatives considered

- **Compile with `tsc` to `dist/`**: the classic setup. Rejected: an extra
  build step, source maps, and a second copy of every file to keep in sync.
- **`tsx` / `ts-node`**: rejected: an extra dependency doing what Node now does natively.
- **Plain JavaScript**: rejected: no compile-time safety for ids and shapes.
- **Go / Java**: rejected: a second language next to the React frontend.

## Consequences

- `node src/server.ts` is the whole start command, locally and in Docker.
- No enums: we use `as const` objects and string unions instead.
- Requires Node ≥ 22.18 (pinned in `.nvmrc` and `engines`).
- Type errors do not stop the app from running, so CI must run `npm run typecheck`.

## Interview explanation

"I use TypeScript for safety, but I don't compile it: Node 22 strips the types
and runs the files directly, so there is no build step on the backend. tsc
runs in CI purely as a type checker, and a compiler flag bans the few TS
features that would need real compilation."
