import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VERSION } from './version.ts';

const TOKEN = 'ghp_SECRET_TOKEN_123';

/** The OS keychain of these tests: one value in memory. */
const keychain = vi.hoisted(() => ({
  value: null as string | null,
  broken: false,
  entry: [] as string[],
}));

vi.mock('@napi-rs/keyring', () => ({
  Entry: class {
    constructor(service: string, account: string) {
      keychain.entry = [service, account];
    }
    private check(): void {
      if (keychain.broken) {
        throw new Error('Platform secure storage failure');
      }
    }
    getPassword(): string | null {
      this.check();
      return keychain.value;
    }
    setPassword(v: string): void {
      this.check();
      keychain.value = v;
    }
    deleteCredential(): boolean {
      this.check();
      const had = keychain.value !== null;
      keychain.value = null;
      return had;
    }
  },
}));

type Terminal = PassThrough & { isTTY?: boolean; setRawMode: (on: boolean) => unknown };

const realStdin = Object.getOwnPropertyDescriptor(process, 'stdin');
const realArgv = process.argv;
let stdin: Terminal;
let rawModes: boolean[] = [];
let stdout = '';
let stderr = '';
let bin = '';

beforeEach(async () => {
  keychain.value = null;
  keychain.broken = false;
  rawModes = [];
  stdout = '';
  stderr = '';
  stdin = Object.assign(new PassThrough(), { setRawMode: (on: boolean) => rawModes.push(on) });
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
    stdout += String(s);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    stderr += String(s);
    return true;
  });
  // No GitHub CLI and no token but the ones a test sets.
  bin = await mkdtemp(join(tmpdir(), 'so-cli-test-'));
  vi.stubEnv('PATH', bin);
  vi.stubEnv('GITHUB_TOKEN', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('This test calls no network.'))),
  );
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (realStdin !== undefined) {
    Object.defineProperty(process, 'stdin', realStdin);
  }
  process.argv = realArgv;
  process.exitCode = undefined;
  await rm(bin, { recursive: true, force: true });
});

/** Runs `showoffer <args>` in this process. */
async function showoffer(...args: string[]): Promise<void> {
  process.argv = ['node', 'showoffer', ...args];
  vi.resetModules();
  await import('./cli.ts');
}

async function said(text: string): Promise<void> {
  await vi.waitFor(() => {
    expect(stderr).toContain(text);
  });
}

function github(status: number, body: unknown, headers: Record<string, string> = {}): void {
  vi.mocked(fetch).mockImplementation(async () =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers })),
  );
}

describe('showoffer login', () => {
  it('checks a piped token with GitHub and keeps it in the keychain, unseen', async () => {
    github(200, { login: 'octo' }, { 'x-oauth-scopes': 'repo, read:org' });
    stdin.end(`${TOKEN}\n`);
    await showoffer('login');
    await said('GitHub account: @octo.');
    expect(keychain.entry).toEqual(['showoffer', 'github-token']);
    expect(JSON.parse(keychain.value ?? '')).toEqual({ token: TOKEN, expiresAt: null });
    expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).toEqual(['https://api.github.com/user']);
    expect(stdout + stderr).not.toContain(TOKEN);
    expect(process.exitCode).toBeUndefined();
  });

  it('reads a typed token without showing it, with backspace, and names missing scopes', async () => {
    github(200, { login: 'octo' }, { 'x-oauth-scopes': 'repo' });
    stdin.isTTY = true;
    await showoffer('login');
    await said('Token (hidden): ');
    expect(stderr).toContain('https://github.com/settings/tokens/new');
    expect(rawModes).toEqual([true]);
    stdin.write(`${TOKEN}xy`);
    stdin.write('\u007f\b\r');
    await said('GitHub account: @octo.');
    expect(JSON.parse(keychain.value ?? '')).toMatchObject({ token: TOKEN });
    expect(rawModes).toEqual([true, false]);
    expect(stderr).toContain('no "read:org" scope');
    expect(stdout + stderr).not.toContain('SECRET');
  });

  it('stops on Ctrl-C, gives the terminal back and saves nothing', async () => {
    stdin.isTTY = true;
    await showoffer('login');
    await said('Token (hidden): ');
    stdin.write(`${TOKEN}\u0003`);
    await said('Cancelled.');
    expect(rawModes).toEqual([true, false]);
    expect(keychain.value).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(stderr).not.toContain(TOKEN);
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(1);
    });
  });

  it('does not save a token GitHub refuses', async () => {
    github(401, { message: 'Bad credentials' });
    stdin.end(TOKEN);
    await showoffer('login');
    await said('GitHub does not accept this token');
    expect(keychain.value).toBeNull();
    expect(stdout + stderr).not.toContain(TOKEN);
    expect(process.exitCode).toBe(1);
  });

  it('says what to do instead when the machine has no keychain', async () => {
    github(200, { login: 'octo' });
    keychain.broken = true;
    stdin.end(TOKEN);
    await showoffer('login');
    await said('No OS keychain found');
    expect(stderr).not.toContain('Signed in');
    expect(stdout + stderr).not.toContain(TOKEN);
    expect(process.exitCode).toBe(1);
  });

  it('--app shows the code, waits for GitHub and keeps the token with its expiry', async () => {
    const answers = [
      {
        device_code: 'dc',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      },
      { access_token: TOKEN, expires_in: 28_800 },
    ];
    vi.mocked(fetch).mockImplementation(async () =>
      Promise.resolve(new Response(JSON.stringify(answers.shift()))),
    );
    vi.useFakeTimers({ now: new Date('2026-12-02T12:00:00Z') });
    await showoffer('login', '--app');
    await vi.advanceTimersByTimeAsync(0);
    expect(stderr).toContain('Open https://github.com/login/device and enter the code: ABCD-1234');
    expect(keychain.value).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(JSON.parse(keychain.value ?? '')).toEqual({
      token: TOKEN,
      expiresAt: '2026-12-02T20:00:05.000Z',
    });
    expect(stderr).toContain('Signed in.');
    expect(stdout + stderr).not.toContain(TOKEN);
  });
});

describe('showoffer logout', () => {
  it('removes the token, and says when there is none', async () => {
    keychain.value = JSON.stringify({ token: TOKEN, expiresAt: null });
    await showoffer('logout');
    await said('Signed out: token removed');
    expect(keychain.value).toBeNull();
    await showoffer('logout');
    await said('No stored token.');
  });
});

describe('showoffer status', () => {
  it('names the source and the kind of the token, never the token', async () => {
    keychain.value = JSON.stringify({ token: TOKEN, expiresAt: null });
    await showoffer('status');
    await said('Token found: keychain (personal access token).');
    expect(stdout + stderr).not.toContain(TOKEN);
  });

  it('says how to sign in when there is no token', async () => {
    await showoffer('status');
    await said('No GitHub token. Run `npx showoffer login`');
  });

  it.skipIf(process.platform === 'win32')('finds the sign-in of the GitHub CLI', async () => {
    await writeFile(join(bin, 'gh'), `#!/bin/sh\necho gho_${TOKEN}\n`);
    await chmod(join(bin, 'gh'), 0o755);
    await showoffer('status');
    await said('Token found: gh (OAuth token).');
    expect(stdout + stderr).not.toContain(TOKEN);
  });
});

describe('showoffer', () => {
  it('prints its version', async () => {
    await showoffer('--version');
    await said(VERSION);
  });

  it('refuses an unknown command with the usage and a failing exit code', async () => {
    await showoffer('sign-in');
    await said('Usage: showoffer');
    expect(process.exitCode).toBe(1);
  });

  it('serves MCP on stdio, with nothing but protocol messages on stdout', async () => {
    await showoffer();
    const send = (msg: object): void => {
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    };
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'scan_github', arguments: {} } });
    await vi.waitFor(() => {
      expect(stdout.trim().split('\n')).toHaveLength(2);
    });
    const [hello, call] = stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
    expect(hello).toMatchObject({
      id: 1,
      result: { serverInfo: { name: 'showoffer', version: VERSION } },
    });
    expect(call).toMatchObject({ id: 2, result: { isError: true } });
    expect(JSON.stringify(call)).toContain('npx showoffer login');
  });
});
