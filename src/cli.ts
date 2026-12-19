/**
 * `showoffer` (no command): the MCP server on stdio, for Claude, Cursor, VS Code.
 * `showoffer login`: paste a personal access token; checked with GitHub, kept in the OS keychain.
 * `showoffer login --app`: GitHub sign-in with the ShowOffer Tech GitHub App (device flow).
 * `showoffer logout`: removes it. `showoffer status`: says which token source is in use.
 * `showoffer render`: a scan drawn as one image per widget, for a GitHub README (`action.yml`).
 *
 * stdout belongs to the MCP protocol when serving, so every message for people goes to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  checkPat,
  defaultTokenDeps,
  deviceLogin,
  keychainStore,
  PAT_URL,
  resolveToken,
  tokenKind,
} from './auth.ts';
import { runRender } from './readme.ts';
import { createServer } from './server.ts';
import { VERSION } from './version.ts';

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

const SAVED =
  'Signed in. The token is in your OS keychain (service "showoffer"). It never leaves this machine except to GitHub.';

/** Reads one line from the terminal without showing it, or all of stdin when it is piped. */
async function readSecret(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of input) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.resume();
  input.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const done = (): void => {
      input.setRawMode(false);
      input.pause();
      input.off('data', onData);
      process.stderr.write('\n');
    };
    const onData = (data: string): void => {
      for (const ch of data) {
        if (ch === '\r' || ch === '\n') {
          done();
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          done();
          reject(new Error('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    input.on('data', onData);
  });
}

async function loginPat(): Promise<void> {
  if (process.stdin.isTTY) {
    say('Paste a GitHub personal access token. It sees every repository the token can read.');
    say(`Make one here (classic, scopes repo, read:org, read:user): ${PAT_URL}`);
    say('Or make a fine-grained token with read-only access to the repositories you choose.');
  }
  const token = await readSecret('Token (hidden): ');
  const check = await checkPat(fetch, token);
  keychainStore().set({ token, expiresAt: null });
  for (const w of check.warnings) {
    say(w);
  }
  say(`${SAVED} GitHub account: @${check.login}.`);
}

async function loginApp(): Promise<void> {
  const stored = await deviceLogin({
    fetch,
    sleep: async (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
    show: (code, url) => {
      say(`Open ${url} and enter the code: ${code}`);
      say('Waiting for GitHub...');
    },
  });
  keychainStore().set(stored);
  say(`${SAVED} It sees only the accounts where the ShowOffer Tech GitHub App is installed.`);
}

async function status(): Promise<void> {
  const t = await resolveToken(defaultTokenDeps());
  say(t.ok ? `Token found: ${t.source} (${tokenKind(t.token)}).` : t.message);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  switch (cmd) {
    case undefined:
    case 'serve':
      await createServer().connect(new StdioServerTransport());
      return;
    case 'login':
      await (process.argv.includes('--app') ? loginApp() : loginPat());
      return;
    case 'logout':
      say(
        keychainStore().clear()
          ? 'Signed out: token removed from the keychain.'
          : 'No stored token.',
      );
      return;
    case 'status':
      await status();
      return;
    case 'render':
      await runRender(process.argv.slice(3), say, {
        token: async () => {
          const t = await resolveToken(defaultTokenDeps());
          if (!t.ok) {
            throw new Error(t.message);
          }
          return t.token;
        },
      });
      return;
    case '--version':
    case '-v':
      say(VERSION);
      return;
    default:
      say('Usage: showoffer [serve|login [--app]|logout|status|render|--version]');
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  say(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
