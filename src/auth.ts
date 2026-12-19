/**
 * Where the GitHub token comes from, in this order:
 *
 * 1. The OS keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service), filled
 *    by `highr login`: a personal access token (sees every repository it can read), or with
 *    `--app` a ShowOffer Tech GitHub App token (device flow; sees only the accounts where the app
 *    is installed). The token is never in a file, a config or a command line.
 * 2. `GITHUB_TOKEN` in the environment, for CI and for people who choose it. It sits in plain
 *    text in the MCP client's config file.
 * 3. `gh auth token`: the GitHub CLI, which keeps its token in the OS keychain.
 *
 * The token goes only to api.github.com (and github.com for the login). It is never logged,
 * printed or sent to a Highr server.
 */
import { execFile } from 'node:child_process';

import { Entry } from '@napi-rs/keyring';

import { envValue } from './env.ts';

/** The ShowOffer Tech GitHub App (prod). Public: a client id is not a secret. */
export const GITHUB_APP_CLIENT_ID = 'Iv23liVscE7POuNPRu8z';

const KEYCHAIN_SERVICE = 'highr';
/** The entry of the package `showoffer` (until 0.1.9): still read, and removed by `logout`. */
const OLD_KEYCHAIN_SERVICE = 'showoffer';
const KEYCHAIN_ACCOUNT = 'github-token';

export type TokenSource = 'keychain' | 'env' | 'gh';

export interface StoredToken {
  readonly token: string;
  /** ISO time the token expires, null when it does not (a GitHub App may opt out). */
  readonly expiresAt: string | null;
}

export interface TokenStore {
  readonly get: () => StoredToken | null;
  readonly set: (t: StoredToken) => void;
  readonly clear: () => boolean;
}

/** What `login` and `logout` say when the machine has no OS keychain to keep the token in. */
export const NO_KEYCHAIN_MESSAGE =
  'No OS keychain found to keep the token in (on Linux: Secret Service, from GNOME Keyring or KWallet). Set GITHUB_TOKEN to your token in the MCP client config instead, or sign in with the GitHub CLI (gh auth login): the server uses either.';

type KeychainEntry = Pick<Entry, 'getPassword' | 'setPassword' | 'deleteCredential'>;

/** The OS keychain entry `highr` / `github-token`, as JSON `{ token, expiresAt }`. */
export function keychainStore(
  entry: () => KeychainEntry = () => new Entry(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
  oldEntry: () => KeychainEntry = () => new Entry(OLD_KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT),
): TokenStore {
  return {
    get: () => {
      const raw = entry().getPassword() ?? oldEntry().getPassword();
      if (raw === null) {
        return null;
      }
      try {
        const v = JSON.parse(raw) as Partial<StoredToken>;
        return typeof v.token === 'string'
          ? { token: v.token, expiresAt: typeof v.expiresAt === 'string' ? v.expiresAt : null }
          : null;
      } catch {
        return null;
      }
    },
    set: (t) => {
      try {
        entry().setPassword(JSON.stringify(t));
      } catch {
        throw new Error(NO_KEYCHAIN_MESSAGE);
      }
    },
    clear: () => {
      try {
        const removed = entry().deleteCredential();
        // Both, or the old token would come back after a sign-out.
        return oldEntry().deleteCredential() || removed;
      } catch {
        throw new Error(NO_KEYCHAIN_MESSAGE);
      }
    },
  };
}

/** `gh auth token`, or null when gh is missing or signed out. Never throws. */
export async function ghToken(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('gh', ['auth', 'token'], { timeout: 5000 }, (err, stdout) => {
      const t = stdout.trim();
      resolve(err === null && t !== '' ? t : null);
    });
  });
}

export interface TokenDeps {
  readonly store: TokenStore;
  readonly gh: () => Promise<string | null>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
}

export type TokenResult =
  | { readonly ok: true; readonly token: string; readonly source: TokenSource }
  | { readonly ok: false; readonly message: string };

export const NO_TOKEN =
  'No GitHub token. Run `npx highr login` in a terminal and paste a personal access token (stored in your OS keychain), or sign in with the GitHub CLI (`gh auth login`).';

const SOURCE_LABEL: Readonly<Record<TokenSource, string>> = {
  keychain: 'in the OS keychain',
  env: 'in GITHUB_TOKEN',
  gh: 'from `gh auth token`',
};

/**
 * One run of visible ASCII. Anything else (a line break, a curly quote) cannot be sent in a
 * header, and the error Node makes of it quotes the header, token included.
 */
function isOneToken(token: string): boolean {
  return /^[!-~]+$/.test(token);
}

function found(token: string, source: TokenSource): TokenResult {
  return isOneToken(token)
    ? { ok: true, token, source }
    : {
        ok: false,
        message: `The GitHub token ${SOURCE_LABEL[source]} holds a space, a line break or another character that no token has. Copy the token again.`,
      };
}

/** The first token found in the keychain, the environment, then gh. */
export async function resolveToken(deps: TokenDeps): Promise<TokenResult> {
  let expired = false;
  let stored: StoredToken | null = null;
  try {
    stored = deps.store.get();
  } catch {
    // No keychain on this machine (a Linux box without Secret Service): try the next source.
  }
  if (stored !== null) {
    if (stored.expiresAt === null || Date.parse(stored.expiresAt) > deps.now()) {
      return found(stored.token, 'keychain');
    }
    expired = true;
  }
  const env = envValue(deps.env, 'GITHUB_TOKEN');
  if (env !== undefined) {
    return found(env, 'env');
  }
  const gh = await deps.gh();
  if (gh !== null) {
    return found(gh, 'gh');
  }
  return {
    ok: false,
    message: expired
      ? 'Your Highr sign-in expired. Run `npx highr login` in a terminal again.'
      : NO_TOKEN,
  };
}

/** What kind of token it is, from GitHub's prefixes; for `highr status` only. */
export function tokenKind(token: string): string {
  if (token.startsWith('ghp_') || token.startsWith('github_pat_')) {
    return 'personal access token';
  }
  if (token.startsWith('ghu_')) {
    return 'ShowOffer Tech GitHub App';
  }
  if (token.startsWith('gho_')) {
    return 'OAuth token';
  }
  return 'token';
}

export const defaultTokenDeps = (): TokenDeps => ({
  store: keychainStore(),
  gh: ghToken,
  env: process.env,
  now: Date.now,
});

// ---------------------------------------------------------------------------
// Device flow login (https://docs.github.com/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token)
// ---------------------------------------------------------------------------

interface DeviceCode {
  readonly device_code: string;
  readonly user_code: string;
  readonly verification_uri: string;
  readonly expires_in: number;
  readonly interval: number;
}

interface TokenReply {
  readonly access_token?: string;
  readonly expires_in?: number;
  readonly error?: string;
  readonly error_description?: string;
  readonly interval?: number;
}

export interface LoginDeps {
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Shows the code and the address to the person; never the token. */
  readonly show: (userCode: string, url: string) => void;
}

async function postForm<T>(f: typeof fetch, url: string, body: Record<string, string>): Promise<T> {
  const res = await f(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  // GitHub puts the reason (`device_flow_disabled`, ...) in a JSON body, on a 400 too.
  const reply: unknown = await res.json().catch(() => null);
  if (reply === null || typeof reply !== 'object') {
    throw new Error(`GitHub answered ${String(res.status)} to the sign-in request.`);
  }
  return reply as T;
}

/** GitHub's codes as next steps for the person. */
function loginError(code: string, description: string | undefined): string {
  if (code === 'device_flow_disabled') {
    return 'Sign-in with the Highr GitHub App is off. Run `npx highr login` and paste a personal access token.';
  }
  return description ?? code;
}

/** Runs the device flow to the end and returns the token. Throws a readable message. */
export async function deviceLogin(
  deps: LoginDeps,
  clientId = GITHUB_APP_CLIENT_ID,
): Promise<StoredToken> {
  const code = await postForm<DeviceCode & { error?: string; error_description?: string }>(
    deps.fetch,
    'https://github.com/login/device/code',
    { client_id: clientId },
  );
  if (code.error !== undefined) {
    throw new Error(loginError(code.error, code.error_description));
  }
  deps.show(code.user_code, code.verification_uri);
  let interval = Math.max(5, code.interval) * 1000;
  const deadline = deps.now() + code.expires_in * 1000;
  while (deps.now() < deadline) {
    await deps.sleep(interval);
    const reply = await postForm<TokenReply>(
      deps.fetch,
      'https://github.com/login/oauth/access_token',
      {
        client_id: clientId,
        device_code: code.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      },
    );
    if (reply.access_token !== undefined) {
      return {
        token: reply.access_token,
        expiresAt:
          reply.expires_in === undefined
            ? null
            : new Date(deps.now() + reply.expires_in * 1000).toISOString(),
      };
    }
    switch (reply.error) {
      case 'authorization_pending':
        break;
      case 'slow_down':
        interval = (reply.interval ?? interval / 1000 + 5) * 1000;
        break;
      case 'access_denied':
        throw new Error('Sign-in was cancelled on GitHub.');
      case 'expired_token':
        throw new Error('The code expired. Run `npx highr login --app` again.');
      default:
        throw new Error(
          reply.error === undefined
            ? 'GitHub sign-in failed.'
            : loginError(reply.error, reply.error_description),
        );
    }
  }
  throw new Error('The code expired. Run `npx highr login --app` again.');
}

// ---------------------------------------------------------------------------
// Personal access token login
// ---------------------------------------------------------------------------

/** A classic token with the scopes the scan reads; the same link as the site's Connect step. */
export const PAT_URL =
  'https://github.com/settings/tokens/new?scopes=repo,read:org,read:user&description=Highr%20MCP';

/** Classic scopes the scan needs, and what is missing without each. */
const PAT_SCOPES: readonly (readonly [string, string])[] = [
  ['repo', 'private repositories'],
  ['read:org', 'organisation repositories'],
];

export interface PatCheck {
  readonly login: string;
  /** Lines for the person: scopes a classic token misses. Fine-grained tokens get none. */
  readonly warnings: readonly string[];
}

/** Checks a pasted token with GitHub (`GET /user`). Throws a readable message. */
export async function checkPat(f: typeof fetch, raw: string): Promise<PatCheck> {
  const token = raw.trim();
  if (!isOneToken(token)) {
    throw new Error('No token pasted. Run `npx highr login` again and paste one token.');
  }
  const res = await f('https://api.github.com/user', {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'highr-mcp',
    },
  });
  if (res.status === 401) {
    throw new Error(
      'GitHub does not accept this token. Check that you copied all of it and that it has not expired.',
    );
  }
  if (!res.ok) {
    throw new Error(`GitHub answered ${String(res.status)} when the token was checked. Try again.`);
  }
  const user = (await res.json().catch(() => null)) as { login?: unknown } | null;
  const login = typeof user?.login === 'string' ? user.login : 'unknown';
  // Classic tokens list their scopes in this header; fine-grained tokens send none.
  const header = res.headers.get('x-oauth-scopes');
  const scopes = new Set((header ?? '').split(',').map((x) => x.trim()));
  const warnings =
    header === null
      ? []
      : PAT_SCOPES.filter(
          ([scope]) => !scopes.has(scope) && !(scope === 'read:org' && scopes.has('admin:org')),
        ).map(
          ([scope, what]) =>
            `The token has no "${scope}" scope, so the scan does not see your ${what}.`,
        );
  return { login, warnings };
}
