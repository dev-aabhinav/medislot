// Races a promise against a timer. Used so a hung database cannot make the
// health endpoint hang too: a load balancer would rather get a quick "down".
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    // Always clear the timer, or it keeps the process alive and leaks memory.
    clearTimeout(timer);
  }
}
