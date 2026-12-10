# ADR 0008: React + Vite + Tailwind for the frontend

**Status:** Accepted (M0)

## Context

Three dashboards plus the Concurrency Lab. All pages are behind login, so
search-engine indexing and server rendering do not matter.

## Decision

React 19 + TypeScript, built by Vite into static files; Tailwind CSS v4 for styling.

## Alternatives considered

- **Next.js**: rejected: server rendering and its routing model add concepts
  we don't need for a logged-in dashboard.
- **CSS modules**: fine; Tailwind chosen to avoid naming and maintaining CSS files.

## Consequences

- The build is a folder of static files: trivial to host on Vercel.
- In development, Vite proxies `/api` to the API, so there is no CORS setup.

## Interview explanation

"It's a logged-in dashboard app, so I didn't need server rendering. Vite gives
a fast dev server and a static build, and Tailwind keeps styling next to markup."
