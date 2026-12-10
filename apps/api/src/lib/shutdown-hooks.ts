// Things to finish before the process exits. Used when the worker runs in
// the API process (all-in-one.ts): server.ts/cluster.ts own SIGTERM and call
// process.exit, so they await these first.

type Hook = () => Promise<void> | void;
const hooks: Hook[] = [];

export function onShutdown(hook: Hook): void {
  hooks.push(hook);
}

// Runs every hook (newest first, like closing nested resources), never throws.
export async function runShutdownHooks(log: (line: string) => void = console.error): Promise<void> {
  for (const hook of [...hooks].reverse()) {
    try {
      await hook();
    } catch (err) {
      log(`Shutdown hook failed: ${(err as Error).message}`);
    }
  }
}
