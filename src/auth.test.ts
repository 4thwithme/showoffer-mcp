import { describe, expect, it, vi } from 'vitest';

import {
  checkPat,
  deviceLogin,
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
});

describe('tokenKind', () => {
  it('names the token by its prefix', () => {
    expect(tokenKind('ghp_x')).toBe('personal access token');
    expect(tokenKind('github_pat_x')).toBe('personal access token');
    expect(tokenKind('ghu_x')).toBe('ShowOffer Tech GitHub App');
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
});
