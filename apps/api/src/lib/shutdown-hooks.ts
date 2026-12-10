// Extra work to do when the API process shuts down (M8).
//
// Why: on the free hosting plan the background worker runs INSIDE the API's
// container (apps/worker/src/all-in-one.ts). The API's entry points
// (server.ts, cluster.ts) own the SIGTERM handler and end with process.exit,
// so anything else living in the process must get a chance to finish first:
// the worker registers "finish the job in progress" here, and the entry point
// awaits it before exiting.
//
// Clinic analogy: the last receptionist out locks the door, but first asks
// "is anyone still on a call?" and waits for the assistant to hang up.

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
