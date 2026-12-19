import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  checkPat,
  deviceLogin,
  ghToken,
  NO_TOKEN,
  resolveToken,
  type StoredToken,
  type TokenDeps,
  tokenKind,
  keychainStore,
  NO_KEYCHAIN_MESSAGE,
} from './auth.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');

function deps(over: Partial<TokenDeps> & { stored?: StoredToken | null } = {}): TokenDeps {
  const stored = over.stored ?? null;
  return {
    store: over.store ?? { get: () => stored, set: vi.fn(), clear: () => true },
    gh: over.gh ?? (async () => Promise.resolve(null)),
    env: over.env ?? {},
    now: () => NOW,
  };
}

describe('resolveToken', () => {
  it('takes the keychain token first', async () => {
    const r = await resolveToken(
      deps({
        stored: { token: 'kc', expiresAt: null },
        gh: async () => Promise.resolve('gh'),
        env: { GITHUB_TOKEN: 'env' },
      }),
    );
    expect(r).toEqual({ ok: true, token: 'kc', source: 'keychain' });
  });

  it('skips an expired keychain token for GITHUB_TOKEN', async () => {
    const r = await resolveToken(
      deps({
        stored: { token: 'kc', expiresAt: '2026-12-01T00:00:00Z' },
        gh: async () => Promise.resolve('gh'),
        env: { GITHUB_TOKEN: ' env ' },
      }),
    );
    expect(r).toEqual({ ok: true, token: 'env', source: 'env' });
  });

  it('falls back to gh last', async () => {
    expect(await resolveToken(deps({ gh: async () => Promise.resolve('gh') }))).toEqual({
      ok: true,
      token: 'gh',
      source: 'gh',
    });
  });

  it('survives a machine without a keychain', async () => {
    const store = {
      get: () => {
        throw new Error('no secret service');
      },
      set: vi.fn(),
      clear: () => false,
    };
    expect(await resolveToken(deps({ store, env: { GITHUB_TOKEN: 'env' } }))).toMatchObject({
      source: 'env',
    });
  });

  it('says how to sign in when nothing is found, and when the sign-in expired', async () => {
    expect(await resolveToken(deps())).toEqual({ ok: false, message: NO_TOKEN });
    const expired = await resolveToken(
      deps({ stored: { token: 'kc', expiresAt: '2026-01-01T00:00:00Z' } }),
    );
    expect(expired).toMatchObject({
      ok: false,
      message: expect.stringContaining('expired') as unknown,
    });
  });

  it.each<[string, Parameters<typeof deps>[0], string]>([
    ['GITHUB_TOKEN', { env: { GITHUB_TOKEN: 'ghp_a\nghp_b' } }, 'GITHUB_TOKEN'],
    ['the keychain', { stored: { token: 'ghp_a\u0000', expiresAt: null } }, 'keychain'],
    ['gh', { gh: async () => Promise.resolve('warning: old\nghp_a') }, 'gh auth token'],
    [
      'GITHUB_TOKEN in curly quotes',
      { env: { GITHUB_TOKEN: '\u201cghp_a\u201d' } },
      'GITHUB_TOKEN',
    ],
  ])(
    'refuses a broken token from %s, naming the place and not the token',
    async (_, over, place) => {
      const r = await resolveToken(deps(over));
      expect(r).toMatchObject({ ok: false, message: expect.stringContaining(place) as unknown });
      expect(JSON.stringify(r)).not.toContain('ghp_');
    },
  );
});

describe.skipIf(process.platform === 'win32')('ghToken', () => {
  let bin = '';

  beforeEach(async () => {
    bin = await mkdtemp(join(tmpdir(), 'so-gh-test-'));
    vi.stubEnv('PATH', bin);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(bin, { recursive: true, force: true });
  });

  async function gh(script: string): Promise<void> {
    await writeFile(join(bin, 'gh'), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, 'gh'), 0o755);
  }

  it('asks the GitHub CLI for its token', async () => {
    await gh('[ "$1 $2" = "auth token" ] && echo gho_abc');
    expect(await ghToken()).toBe('gho_abc');
  });

  it('is null when gh is missing, signed out or prints nothing', async () => {
    expect(await ghToken()).toBeNull();
    await gh('echo "no oauth token found"; exit 1');
    expect(await ghToken()).toBeNull();
    await gh('exit 0');
    expect(await ghToken()).toBeNull();
  });
});

describe('deviceLogin', () => {
  function reply(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
  }

  it('shows the code, polls until approved and returns the token with its expiry', async () => {
    const calls: string[] = [];
    const answers = [
      reply({
        device_code: 'dc',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      }),
      reply({ error: 'authorization_pending' }),
      reply({ access_token: 'ghu_x', expires_in: 28800 }),
    ];
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      calls.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(answers.shift() ?? reply({}));
    });
    const show = vi.fn();
    let t = NOW;
    const token = await deviceLogin({
      fetch: fetchFn,
      sleep: async (ms) => {
        t += ms;
        return Promise.resolve();
      },
      now: () => t,
      show,
    });
    expect(show).toHaveBeenCalledWith('ABCD-1234', 'https://github.com/login/device');
    expect(token.token).toBe('ghu_x');
    expect(token.expiresAt).toBe(new Date(NOW + 10_000 + 28_800_000).toISOString());
    expect(calls.every((u) => u.startsWith('https://github.com/login/'))).toBe(true);
  });

  it('stops with a clear message when the person cancels', async () => {
    const answers = [
      reply({
        device_code: 'dc',
        user_code: 'X',
        verification_uri: 'u',
        expires_in: 900,
        interval: 5,
      }),
      reply({ error: 'access_denied' }),
    ];
    await expect(
      deviceLogin({
        fetch: async () => Promise.resolve(answers.shift() ?? reply({})),
        sleep: async () => Promise.resolve(),
        now: () => NOW,
        show: vi.fn(),
      }),
    ).rejects.toThrow('cancelled');
  });

  it('reports a GitHub App without device flow', async () => {
    await expect(
      deviceLogin({
        fetch: async () =>
          Promise.resolve(
            reply({ error: 'device_flow_disabled', error_description: 'Device flow is disabled.' }),
          ),
        sleep: async () => Promise.resolve(),
        now: () => NOW,
        show: vi.fn(),
      }),
    ).rejects.toThrow('personal access token');
  });

  const CODE = {
    device_code: 'dc',
    user_code: 'X',
    verification_uri: 'u',
    expires_in: 60,
    interval: 1,
  };

  /** Runs the flow on a clock that only `sleep` moves; keeps how long each wait was. */
  async function login(...answers: Response[]): Promise<{ token: StoredToken; waits: number[] }> {
    let t = NOW;
    const waits: number[] = [];
    const token = await deviceLogin({
      fetch: async () =>
        Promise.resolve(answers.shift() ?? reply({ error: 'authorization_pending' })),
      sleep: async (ms) => {
        waits.push(ms);
        t += ms;
        return Promise.resolve();
      },
      now: () => t,
      show: vi.fn(),
    });
    return { token, waits };
  }

  it('waits longer when GitHub says slow down, and takes a token without an expiry', async () => {
    const r = await login(
      reply(CODE),
      reply({ error: 'slow_down' }),
      reply({ error: 'slow_down', interval: 20 }),
      reply({ access_token: 'ghu_x' }),
    );
    expect(r.waits).toEqual([5000, 10_000, 20_000]);
    expect(r.token).toEqual({ token: 'ghu_x', expiresAt: null });
  });

  it.each<[string, Response[], string]>([
    ['GitHub says the code expired', [reply({ error: 'expired_token' })], 'The code expired'],
    ['nobody enters the code in time', [], 'The code expired'],
    [
      'GitHub gives another reason',
      [reply({ error: 'incorrect_client_credentials', error_description: 'Wrong client.' })],
      'Wrong client.',
    ],
    ['GitHub gives only a code', [reply({ error: 'unsupported' })], 'unsupported'],
    ['the answer holds neither a token nor an error', [reply({})], 'GitHub sign-in failed.'],
    [
      'GitHub is down',
      [new Response('<html>Unicorn!</html>', { status: 502 })],
      'GitHub answered 502 to the sign-in request.',
    ],
  ])('stops with a clear message when %s', async (_, answers, message) => {
    await expect(login(reply(CODE), ...answers)).rejects.toThrow(message);
  });
});

describe('tokenKind', () => {
  it('names the token by its prefix', () => {
    expect(tokenKind('ghp_x')).toBe('personal access token');
    expect(tokenKind('github_pat_x')).toBe('personal access token');
    expect(tokenKind('ghu_x')).toBe('ShowOffer Tech GitHub App');
    expect(tokenKind('gho_x')).toBe('OAuth token');
    expect(tokenKind('x')).toBe('token');
  });
});

describe('checkPat', () => {
  function reply(status: number, scopes: string | null, login = 'octo'): typeof fetch {
    return vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify({ login }), {
          status,
          headers: scopes === null ? {} : { 'x-oauth-scopes': scopes },
        }),
      ),
    );
  }

  it('sends the token only to api.github.com and returns the login', async () => {
    const f = reply(200, 'repo, read:org, read:user');
    expect(await checkPat(f, ' ghp_abc \n')).toEqual({ login: 'octo', warnings: [] });
    const call = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(call?.[0]).toBe('https://api.github.com/user');
    expect(JSON.stringify(call?.[1].headers)).toContain('Bearer ghp_abc');
  });

  it('warns about missing classic scopes', async () => {
    const r = await checkPat(reply(200, 'read:user'), 'ghp_abc');
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings.join(' ')).toContain('private repositories');
  });

  it('gives fine-grained tokens no scope warnings', async () => {
    expect((await checkPat(reply(200, null), 'github_pat_abc')).warnings).toEqual([]);
  });

  it('refuses an empty paste and a token GitHub rejects, without the token in the message', async () => {
    await expect(checkPat(reply(200, ''), '  ')).rejects.toThrow('No token pasted');
    const err: unknown = await checkPat(reply(401, null), 'ghp_secret').catch((e: unknown) => e);
    expect(String(err)).toContain('does not accept');
    expect(String(err)).not.toContain('ghp_secret');
  });

  it('never sends a paste that is not one token', async () => {
    const f = reply(200, null);
    for (const paste of ['ghp_a ghp_b', 'ghp_a\nghp_b', 'ghp_a\u0000', 'ghp_a\u2026']) {
      const err: unknown = await checkPat(f, paste).catch((e: unknown) => e);
      expect(String(err)).toContain('paste one token');
      expect(String(err)).not.toContain('ghp_a');
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('says to try again when GitHub is down, without the token', async () => {
    const err: unknown = await checkPat(reply(503, null), 'ghp_secret').catch((e: unknown) => e);
    expect(String(err)).toContain('GitHub answered 503');
    expect(String(err)).not.toContain('ghp_secret');
  });

  it('takes admin:org for read:org, and an answer without a login', async () => {
    expect((await checkPat(reply(200, 'repo, admin:org'), 'ghp_abc')).warnings).toEqual([]);
    const f = vi.fn(async () => Promise.resolve(new Response('not json')));
    expect((await checkPat(f, 'ghp_abc')).login).toBe('unknown');
  });
});

describe('keychainStore', () => {
  const broken = {
    getPassword: (): string | null => {
      throw new Error('Platform secure storage failure: no Secret Service');
    },
    setPassword: (): void => {
      throw new Error('Platform secure storage failure: no Secret Service');
    },
    deleteCredential: (): boolean => {
      throw new Error('Platform secure storage failure: no Secret Service');
    },
  };

  it('says how to go on when there is no keychain to save to or delete from', () => {
    const store = keychainStore(() => broken);
    expect(() => {
      store.set({ token: 'ghp_x', expiresAt: null });
    }).toThrow(NO_KEYCHAIN_MESSAGE);
    expect(() => store.clear()).toThrow(NO_KEYCHAIN_MESSAGE);
    expect(NO_KEYCHAIN_MESSAGE).toContain('GITHUB_TOKEN');
    expect(NO_KEYCHAIN_MESSAGE).toContain('gh auth login');
  });

  it('keeps the token as JSON', () => {
    let saved = '';
    const store = keychainStore(() => ({
      getPassword: () => saved,
      setPassword: (v: string) => {
        saved = v;
      },
      deleteCredential: () => true,
    }));
    store.set({ token: 'ghp_x', expiresAt: null });
    expect(store.get()).toEqual({ token: 'ghp_x', expiresAt: null });
    expect(store.clear()).toBe(true);
  });

  it.each<[string, string | null]>([
    ['nothing', null],
    ['text that is not JSON', 'ghp_x'],
    ['JSON without a token', '{"expiresAt":null}'],
  ])('has no token when the keychain holds %s', (_, saved) => {
    const store = keychainStore(() => ({
      getPassword: () => saved,
      setPassword: vi.fn(),
      deleteCredential: () => false,
    }));
    expect(store.get()).toBeNull();
  });

  it('keeps the expiry, and reads a broken one as none', () => {
    const store = (saved: string): StoredToken | null =>
      keychainStore(() => ({
        getPassword: () => saved,
        setPassword: vi.fn(),
        deleteCredential: () => false,
      })).get();
    expect(store('{"token":"t","expiresAt":"2026-12-03T00:00:00Z"}')?.expiresAt).toBe(
      '2026-12-03T00:00:00Z',
    );
    expect(store('{"token":"t","expiresAt":5}')).toEqual({ token: 't', expiresAt: null });
  });
});

describe('the keychain entry of the old package', () => {
  const held = (start: string | null): Parameters<typeof keychainStore>[0] & object => {
    let value = start;
    return () => ({
      getPassword: () => value,
      setPassword: (next: string) => {
        value = next;
      },
      deleteCredential: () => {
        const had = value !== null;
        value = null;
        return had;
      },
    });
  };
  const saved = (token: string): string => JSON.stringify({ token, expiresAt: null });

  it('is read when there is no new one, and the new one wins', () => {
    expect(keychainStore(held(null), held(saved('old'))).get()?.token).toBe('old');
    expect(keychainStore(held(saved('new')), held(saved('old'))).get()?.token).toBe('new');
  });

  it('goes with a sign-out', () => {
    const store = keychainStore(held(null), held(saved('old')));
    expect(store.clear()).toBe(true);
    expect(store.get()).toBeNull();
    expect(store.clear()).toBe(false);
  });
});
