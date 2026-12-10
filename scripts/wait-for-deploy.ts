// CI deploy step 3 (M8): wait until the API at <url> reports <commit>.
// Render builds the Docker image and swaps the old instance for the new one
// only when the new one is healthy; /api/health/live returns the running
// commit, so we know exactly when the new code is serving.
//
// Usage: node scripts/wait-for-deploy.ts https://…/api/health/live <git sha>

const [url, commit] = process.argv.slice(2);
if (!url || !commit) {
  console.error('Usage: wait-for-deploy.ts <live-url> <commit>');
  process.exit(2);
}

const TIMEOUT_MS = 15 * 60_000; // a free-plan Docker build can take several minutes
const started = Date.now();
let last = '';
while (Date.now() - started < TIMEOUT_MS) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    const body = (await res.json()) as { commit?: string };
    last = body.commit ?? '(no commit in response)';
    if (body.commit === commit) {
      console.log(`Live: ${commit} after ${Math.round((Date.now() - started) / 1000)} s`);
      process.exit(0);
    }
  } catch (err) {
    // A sleeping free instance takes up to a minute to wake; keep trying.
    last = (err as Error).message;
  }
  await new Promise((r) => setTimeout(r, 10_000));
}
console.error(`Timed out waiting for ${commit}; last answer: ${last}`);
process.exit(1);
