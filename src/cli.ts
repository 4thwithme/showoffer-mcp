/**
 * `showoffer` (no command): the MCP server on stdio, for Claude, ChatGPT desktop, Cursor.
 * `showoffer login`: GitHub sign-in (device flow), token into the OS keychain.
 * `showoffer logout`: removes it. `showoffer status`: says which token source is in use.
 *
 * stdout belongs to the MCP protocol when serving, so every message for people goes to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { defaultTokenDeps, deviceLogin, keychainStore, resolveToken } from './auth.ts';
import { createServer } from './server.ts';
import { VERSION } from './version.ts';

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function login(): Promise<void> {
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
  say(
    'Signed in. The token is in your OS keychain (service "showoffer"). It never leaves this machine except to GitHub.',
  );
}

async function status(): Promise<void> {
  const t = await resolveToken(defaultTokenDeps());
  say(t.ok ? `Token found: ${t.source}.` : t.message);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  switch (cmd) {
    case undefined:
    case 'serve':
      await createServer().connect(new StdioServerTransport());
      return;
    case 'login':
      await login();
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
    case '--version':
    case '-v':
      say(VERSION);
      return;
    default:
      say('Usage: showoffer [serve|login|logout|status|--version]');
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  say(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
