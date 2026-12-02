import { pageReady, retryDelay, withRetry } from './retry.ts';

function httpError(status: number, message = 'oops', headers: Record<string, string> = {}): Error {
  return Object.assign(new Error(message), { status, response: { headers } });
}

const instant = {
  delaysMs: [1, 1, 1],
  sleep: async (): Promise<void> => {
    await Promise.resolve();
  },
  ready: async (): Promise<void> => {
    await Promise.resolve();
  },
};

describe('retryDelay', () => {
  it('retries dropped connections and GitHub 5xx', () => {
    expect(retryDelay(new TypeError('Failed to fetch'), 1000)).toBe(1000);
    // @octokit/request reports a failed fetch as status 500.
    expect(retryDelay(httpError(500, 'Failed to fetch'), 1000)).toBe(1000);
    expect(retryDelay(httpError(502), 1000)).toBe(1000);
    expect(retryDelay(httpError(504), 1000)).toBe(1000);
  });

  it('waits out a secondary rate limit, but not a long one', () => {
    expect(retryDelay(httpError(403, 'You have exceeded a secondary rate limit'), 1000)).toBe(
      60_000,
    );
    expect(retryDelay(httpError(429, 'slow down', { 'retry-after': '5' }), 1000)).toBe(5000);
    expect(retryDelay(httpError(403, 'x', { 'retry-after': '3600' }), 1000)).toBeNull();
  });

  it('fails at once on everything else', () => {
    expect(retryDelay(httpError(401, 'Bad credentials'), 1000)).toBeNull();
    expect(retryDelay(httpError(403, 'Resource not accessible'), 1000)).toBeNull();
    expect(retryDelay(new DOMException('aborted', 'AbortError'), 1000)).toBeNull();
    expect(retryDelay(new Error('no status'), 1000)).toBeNull();
  });
});

describe('withRetry', () => {
  it('recovers after passing failures', async () => {
    const attempt = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(httpError(502))
      .mockResolvedValue('ok');
    await expect(withRetry(attempt, undefined, instant)).resolves.toBe('ok');
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('gives up after the last delay', async () => {
    const attempt = vi.fn<() => Promise<string>>().mockRejectedValue(httpError(503));
    await expect(withRetry(attempt, undefined, instant)).rejects.toMatchObject({ status: 503 });
    expect(attempt).toHaveBeenCalledTimes(4);
  });

  it('does not retry a bad token', async () => {
    const attempt = vi.fn<() => Promise<string>>().mockRejectedValue(httpError(401));
    await expect(withRetry(attempt, undefined, instant)).rejects.toMatchObject({ status: 401 });
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('does not retry once aborted', async () => {
    const controller = new AbortController();
    const attempt = vi.fn<() => Promise<string>>().mockImplementation(async () => {
      controller.abort();
      await Promise.resolve();
      throw httpError(500);
    });
    await expect(withRetry(attempt, controller.signal, instant)).rejects.toMatchObject({
      status: 500,
    });
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe('pageReady', () => {
  it('resolves at once outside a browser', async () => {
    await expect(pageReady(undefined)).resolves.toBeUndefined();
  });
});
