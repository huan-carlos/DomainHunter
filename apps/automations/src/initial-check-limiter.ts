/**
 * Rate limiter for initial checks (batch and import).
 *
 * - `wait()` enforces a minimum interval between consecutive initial checks.
 * - `wrap(fn)` observes provider calls: a `RATE_LIMIT` error opens an
 *   exponential pause (5 s, doubling, capped at 60 s) that the next `wait()`
 *   honours; any success resets the backoff. The original error is rethrown,
 *   so the initial check fails recoverably and the queued job retries later.
 *
 * Clock and sleep are injectable for tests.
 */
export interface InitialCheckLimiterOptions {
  /** Minimum interval between initial checks, in ms. */
  minIntervalMs: number;
  initialPauseMs?: number;
  maxPauseMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface InitialCheckLimiter {
  wait(): Promise<void>;
  wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
}

export const DEFAULT_INITIAL_CHECK_MIN_INTERVAL_MS = 500;

/** Reads `INITIAL_CHECK_MIN_INTERVAL_MS` (non-negative integer; default 500). */
export function minIntervalFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.INITIAL_CHECK_MIN_INTERVAL_MS;
  if (raw == null || raw.trim() === "") return DEFAULT_INITIAL_CHECK_MIN_INTERVAL_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_INITIAL_CHECK_MIN_INTERVAL_MS;
}

export function createInitialCheckLimiter(options: InitialCheckLimiterOptions): InitialCheckLimiter {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const initialPause = options.initialPauseMs ?? 5000;
  const maxPause = options.maxPauseMs ?? 60000;

  let nextSlot = 0;
  let pausedUntil = 0;
  let nextPause = initialPause;

  async function wait(): Promise<void> {
    const t = now();
    const start = Math.max(t, nextSlot, pausedUntil);
    nextSlot = start + options.minIntervalMs;
    if (start > t) await sleep(start - t);
  }

  function onRateLimit(): void {
    const t = now();
    // Concurrent failures inside the same pause window count once.
    if (t < pausedUntil) return;
    pausedUntil = t + nextPause;
    nextPause = Math.min(nextPause * 2, maxPause);
  }

  function wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
    return async (...args: A) => {
      try {
        const result = await fn(...args);
        nextPause = initialPause;
        return result;
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "RATE_LIMIT") onRateLimit();
        throw error;
      }
    };
  }

  return { wait, wrap };
}
