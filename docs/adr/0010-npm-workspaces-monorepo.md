# ADR 0010: One repo, npm workspaces

**Status:** Accepted (M0)

## Context

API, worker, web and shared schemas change together (e.g. a new booking field).

## Decision

A single repository with **npm workspaces**: `apps/api`, `apps/worker`,
`apps/web`, `packages/shared`. One `package-lock.json`, one CI pipeline.

## Alternatives considered

- **Separate repos**: rejected: one feature becomes several PRs that must be
  released in lockstep.
- **pnpm / Turborepo / Nx**: faster on big repos; rejected as extra tools to
  explain for four small packages.

## Interview explanation

"One repo with npm workspaces: a change to the booking schema updates the API,
the worker and the UI in a single commit, and it needs nothing beyond npm."
