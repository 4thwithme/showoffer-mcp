/**
 * Retries for requests that fail for a moment: a dropped connection (common while a background
 * tab is throttled or frozen), a GitHub 5xx, or a secondary rate limit. Everything else fails at
 * once. Before each retry it waits out the delay, then for the tab to be visible and online, so a
 * scan left running in a background tab picks up where it stopped when the user comes back.
 */

/** Waits between attempts, ms; one entry per retry. */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 3000, 10_000];
/** Longest `retry-after` we wait out before giving up on a secondary rate limit, ms. */
const MAX_RETRY_AFTER_MS = 60_000;
/** Wait for a secondary rate limit that names no `retry-after`, ms (GitHub's advice). */
const SECONDARY_LIMIT_MS = 60_000;

export interface RetryOptions {
  readonly delaysMs?: readonly number[];
  /** Resolves when it's a good moment to send again. Defaults to visible tab and online. */
  readonly ready?: (signal: AbortSignal | undefined) => Promise<void>;
  /** Timer override for tests. */
  readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

function abortError(): DOMException {
  return new DOMException('The scan was aborted.', 'AbortError');
}

function statusOf(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const { status } = err;
    return typeof status === 'number' ? status : null;
  }
  return null;
}

function headerOf(err: unknown, name: string): string | null {
  if (typeof err !== 'object' || err === null || !('response' in err)) {
    return null;
  }
  const { response } = err;
  if (typeof response !== 'object' || response === null || !('headers' in response)) {
    return null;
  }
  const { headers } = response;
  if (typeof headers !== 'object' || headers === null || !(name in headers)) {
    return null;
  }
  const value: unknown = (headers as Record<string, unknown>)[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
}

function isSecondaryLimit(err: unknown): boolean {
  const message = err instanceof Error ? err.message.toLowerCase() : '';
  return message.includes('secondary rate limit') || headerOf(err, 'retry-after') !== null;
}

/**
 * How long to wait before retrying `err`, ms, or null when it should not be retried.
 * `fallbackMs` is the normal backoff step.
 */
export function retryDelay(err: unknown, fallbackMs: number): number | null {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return null;
  }
  const status = err instanceof TypeError ? 0 : statusOf(err);
  if (status === 0 || status === 500 || status === 502 || status === 503 || status === 504) {
    return fallbackMs;
  }
  if ((status === 403 || status === 429) && isSecondaryLimit(err)) {
    const seconds = Number(headerOf(err, 'retry-after'));
    const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : SECONDARY_LIMIT_MS;
    return ms > MAX_RETRY_AFTER_MS ? null : Math.max(ms, fallbackMs);
  }
  return null;
}

export async function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isReady(): boolean {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  return !hidden && !offline;
}

/** Resolves once the tab is visible and the browser is online (at once outside a browser). */
export async function pageReady(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  if (isReady() || typeof window === 'undefined') {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      signal?.removeEventListener('abort', onAbort);
    };
    const check = (): void => {
      if (isReady()) {
        cleanup();
        resolve();
      }
    };
    const onAbort = (): void => {
      cleanup();
      reject(abortError());
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Runs `attempt`, retrying passing failures (see `retryDelay`) with backoff. */
export async function withRetry<T>(
  attempt: () => Promise<T>,
  signal: AbortSignal | undefined,
  options: RetryOptions = {},
): Promise<T> {
  const delays = options.delaysMs ?? RETRY_DELAYS_MS;
  const wait = options.sleep ?? sleep;
  const ready = options.ready ?? pageReady;
  for (let i = 0; ; i += 1) {
    try {
      return await attempt();
    } catch (err) {
      const step = delays[i];
      const delay = step === undefined || signal?.aborted === true ? null : retryDelay(err, step);
      if (delay === null) {
        throw err;
      }
      await wait(delay, signal);
      await ready(signal);
    }
  }
}
