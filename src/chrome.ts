/**
 * A local headless Chrome (or Chromium, Edge, Brave) driven over the DevTools Protocol, to
 * draw the site's real report. It runs on this machine with a throwaway profile, takes
 * DevTools commands over a private pipe, loads the renderer from a server bound to 127.0.0.1,
 * and is closed after each report.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { envValue } from './env.ts';

import type { Readable, Writable } from 'node:stream';

/** Where browsers live on macOS, Windows and Linux; `SHOWOFFER_CHROME` wins. */
export function chromeCandidates(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): readonly string[] {
  const own = envValue(env, 'SHOWOFFER_CHROME');
  const list: string[] = own === undefined ? [] : [own];
  if (platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    );
  } else if (platform === 'win32') {
    for (const base of [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']]) {
      if (base !== undefined) {
        list.push(
          join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        );
      }
    }
  } else {
    list.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
    );
  }
  return list;
}

export function findChrome(): string | null {
  return chromeCandidates(process.env, process.platform).find((p) => existsSync(p)) ?? null;
}

type Json = Record<string, unknown>;

export interface Cdp {
  readonly send: (method: string, params?: Json) => Promise<Json>;
  readonly close: () => Promise<void>;
}

/** The environment for Chrome: it draws a local page and has no use for a token. */
export function withoutSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !/TOKEN|SECRET|PASSWORD|_KEY$|^ACTIONS_/i.test(key)),
  );
}

/**
 * Starts headless Chrome and opens a DevTools session on a new page. DevTools runs over a
 * pipe to this process only (`--remote-debugging-pipe`), never a network port: no other
 * process or user on the machine can attach to it while it holds the scan.
 */
export async function launchChrome(binary: string): Promise<Cdp> {
  const profile = await mkdtemp(join(tmpdir(), 'showoffer-chrome-'));
  const child: ChildProcess = spawn(
    binary,
    [
      '--headless=new',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--remote-debugging-pipe',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    // fd 3: our commands to Chrome; fd 4: Chrome's answers. Messages end with a NUL byte.
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: withoutSecrets(process.env) },
  );
  const stop = async (): Promise<void> => {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  };
  const input = child.stdio[3] as Writable | null;
  const output = child.stdio[4] as Readable | null;
  if (input === null || output === null) {
    await stop();
    throw new Error('Chrome did not open its DevTools pipe.');
  }
  let id = 0;
  const pending = new Map<number, { ok: (v: Json) => void; fail: (e: Error) => void }>();
  const failAll = (e: Error): void => {
    for (const p of pending.values()) {
      p.fail(e);
    }
    pending.clear();
  };
  /** Why Chrome is gone, once it is: a command sent after that fails at once, not never. */
  let gone: Error | null = null;
  const lost = (e: Error): void => {
    gone ??= e;
    failAll(gone);
  };
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', (chunk: string) => {
    buffer += chunk;
    let end = buffer.indexOf('\0');
    while (end !== -1) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf('\0');
      const msg = JSON.parse(raw) as { id?: number; result?: Json; error?: { message: string } };
      if (msg.id === undefined) {
        continue;
      }
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error === undefined) {
        p?.ok(msg.result ?? {});
      } else {
        p?.fail(new Error(msg.error.message));
      }
    }
  });
  child.on('error', (e) => {
    lost(new Error(`Chrome could not be started (${e.message}).`));
  });
  child.on('exit', () => {
    lost(new Error('Chrome closed while drawing the report.'));
  });
  input.on('error', () => undefined);
  const raw = async (method: string, params: Json, sessionId?: string): Promise<Json> =>
    new Promise((ok, fail) => {
      if (gone !== null) {
        fail(gone);
        return;
      }
      id += 1;
      pending.set(id, { ok, fail });
      input.write(
        `${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`,
      );
    });
  const timeout = setTimeout(() => {
    failAll(new Error('Chrome did not start in time.'));
  }, 15_000);
  try {
    const { targetId } = (await raw('Target.createTarget', { url: 'about:blank' })) as {
      targetId: string;
    };
    const { sessionId } = (await raw('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };
    clearTimeout(timeout);
    return {
      send: async (method, params = {}) => raw(method, params, sessionId),
      close: async () => {
        await raw('Browser.close', {}).catch(() => undefined);
        await stop();
      },
    };
  } catch (err) {
    clearTimeout(timeout);
    await stop();
    throw err;
  }
}
