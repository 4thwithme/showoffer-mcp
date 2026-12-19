import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { launchChrome, withoutSecrets } from './chrome.ts';
import { FIXTURE_SCAN } from './fixture.ts';
import { NoChromeError, renderPages, renderWidgets } from './pages.ts';
import { serveFolder } from './static.ts';

import type * as StaticModule from './static.ts';

vi.mock('./static.ts', async (original) => {
  const real = await original<typeof StaticModule>();
  return { ...real, serveFolder: vi.fn(real.serveFolder) };
});

/** What the stand-in does with a command: answer, fail it, say nothing, or crash. */
type Reply = { result: unknown } | { error: string } | 'silent' | 'crash';

interface Command {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId?: string;
}

const PAGE = { x: 0, y: 0, width: 960, height: 480 };
const ANSWER = {
  pages: [PAGE],
  dropped: [],
  widgets: [{ id: 'profile', size: 'M' }],
};

/** A browser that loads the renderer and draws one page. */
const DRAWS: Record<string, Reply> = {
  'Target.createTarget': { result: { targetId: 't1' } },
  'Target.attachToTarget': { result: { sessionId: 's1' } },
  'ready?': { result: { result: { value: true } } },
  'render!': { result: { result: { value: ANSWER } } },
  'Page.captureScreenshot': {
    result: { data: Buffer.from('a png').toString('base64') },
  },
  'Page.printToPDF': {
    result: { data: Buffer.from('a pdf').toString('base64') },
  },
};

let dir = '';
const savedChrome = process.env['SHOWOFFER_CHROME'];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'so-chrome-test-'));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (savedChrome === undefined) {
    delete process.env['SHOWOFFER_CHROME'];
  } else {
    process.env['SHOWOFFER_CHROME'] = savedChrome;
  }
  await rm(dir, { recursive: true, force: true });
});

/**
 * A small program that speaks DevTools over the same pipe as Chrome (commands on fd 3, answers on
 * fd 4, each ended by a NUL byte). It writes down its arguments and every command it gets.
 */
async function standIn(replies: Record<string, Reply>): Promise<string> {
  const path = join(dir, 'chrome');
  const source = `#!${process.execPath}
const fs = require('node:fs');
const replies = ${JSON.stringify(replies)};
fs.writeFileSync(${JSON.stringify(join(dir, 'args.json'))}, JSON.stringify(process.argv.slice(2)));
let buffer = '';
fs.createReadStream(null, { fd: 3 }).setEncoding('utf8').on('data', (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf('\\0'); end !== -1; end = buffer.indexOf('\\0')) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    fs.appendFileSync(${JSON.stringify(join(dir, 'commands.jsonl'))}, JSON.stringify(msg) + '\\n');
    let key = msg.method;
    if (key === 'Runtime.evaluate') {
      key = msg.params.expression.startsWith('typeof') ? 'ready?' : 'render!';
      if (msg.params.expression.startsWith('(()')) key = 'box?';
    }
    const reply = replies[key] ?? { result: {} };
    if (reply === 'crash') process.exit(1);
    if (reply === 'silent') continue;
    const answer = reply.error === undefined
      ? { id: msg.id, result: reply.result }
      : { id: msg.id, error: { message: reply.error } };
    // An event first, then the answer in two pieces, as a busy pipe delivers them.
    const text = JSON.stringify({ method: 'Some.event', params: {} }) + '\\0' + JSON.stringify(answer) + '\\0';
    fs.writeSync(4, text.slice(0, -5));
    fs.writeSync(4, text.slice(-5));
    if (msg.method === 'Browser.close') process.exit(0);
  }
}).on('end', () => process.exit(0));
`;
  await writeFile(path, source);
  await chmod(path, 0o755);
  return path;
}

async function commands(): Promise<readonly Command[]> {
  const text = await readFile(join(dir, 'commands.jsonl'), 'utf8');
  return text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Command);
}

async function browserArgs(): Promise<readonly string[]> {
  return JSON.parse(await readFile(join(dir, 'args.json'), 'utf8')) as string[];
}

describe.skipIf(process.platform === 'win32')('launchChrome', () => {
  it('takes DevTools over a pipe, never a network port, and removes the profile at the end', async () => {
    const chrome = await launchChrome(await standIn(DRAWS));
    const args = await browserArgs();
    expect(args).toContain('--headless=new');
    expect(args).toContain('--remote-debugging-pipe');
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false);
    const profile = args.find((a) => a.startsWith('--user-data-dir='))?.split('=')[1] ?? '';
    expect(profile).toContain('showoffer-chrome-');
    expect(existsSync(profile)).toBe(true);
    await chrome.close();
    expect(existsSync(profile)).toBe(false);
  });

  it('sends a command to the page it opened and returns the answer', async () => {
    const chrome = await launchChrome(await standIn(DRAWS));
    try {
      expect(await chrome.send('Page.captureScreenshot', { format: 'png' })).toEqual({
        data: Buffer.from('a png').toString('base64'),
      });
      expect((await commands()).at(-1)).toMatchObject({
        method: 'Page.captureScreenshot',
        params: { format: 'png' },
        sessionId: 's1',
      });
    } finally {
      await chrome.close();
    }
  });

  it('passes on the reason when Chrome refuses a command', async () => {
    const chrome = await launchChrome(
      await standIn({
        ...DRAWS,
        'Page.navigate': { error: 'Cannot navigate to invalid URL' },
      }),
    );
    await expect(chrome.send('Page.navigate', { url: 'x' })).rejects.toThrow(
      'Cannot navigate to invalid URL',
    );
    await chrome.close();
  });

  it('says so when the program cannot be started, at once', async () => {
    const file = join(dir, 'not-a-program');
    await writeFile(file, 'text', { mode: 0o644 });
    await expect(launchChrome(file)).rejects.toThrow(/could not be started.*EACCES/);
  });

  it('fails, and can still be closed, when Chrome crashes', async () => {
    const chrome = await launchChrome(await standIn({ ...DRAWS, 'Page.navigate': 'crash' }));
    await expect(chrome.send('Page.navigate')).rejects.toThrow('Chrome closed while drawing');
    await expect(chrome.send('Page.enable')).rejects.toThrow('Chrome closed while drawing');
    await chrome.close();
  });

  it('gives up after 15 seconds when Chrome never answers', async () => {
    const binary = await standIn({ 'Target.createTarget': 'silent' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const launched = launchChrome(binary).then(
      () => 'started',
      (e: unknown) => String(e),
    );
    await vi.waitFor(() => {
      expect(existsSync(join(dir, 'commands.jsonl'))).toBe(true);
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await launched).toContain('did not start in time');
  });
});

describe.skipIf(process.platform === 'win32')('renderPages', () => {
  it('opens the local page, hands the scan and the job to it and takes every page', async () => {
    const second = { x: 0, y: 500, width: 960, height: 480 };
    process.env['SHOWOFFER_CHROME'] = await standIn({
      ...DRAWS,
      'render!': {
        result: {
          result: {
            value: { ...ANSWER, pages: [PAGE, second], dropped: ['kpi: full'] },
          },
        },
      },
    });
    const job = { format: 'report', style: 'paper', legends: true };
    const r = await renderPages(FIXTURE_SCAN, job);
    expect(r.pngs.map((p) => p.toString())).toEqual(['a png', 'a png']);
    expect(r.pdf).toBeNull();
    expect(r.dropped).toEqual(['kpi: full']);
    expect(r.widgets).toEqual([{ id: 'profile', size: 'M' }]);

    const sent = await commands();
    const url = sent.find((c) => c.method === 'Page.navigate')?.params['url'];
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/render\.html$/);
    const render = sent.find((c) => String(c.params['expression']).startsWith('window.'));
    expect(render?.params['expression']).toBe(
      `window.__showofferRender(${JSON.stringify(FIXTURE_SCAN)}, ${JSON.stringify(job)})`,
    );
    expect(
      sent.filter((c) => c.method === 'Page.captureScreenshot').map((c) => c.params['clip']),
    ).toEqual([
      { ...PAGE, scale: 1 },
      { ...second, scale: 1 },
    ]);
    expect(
      sent.find((c) => c.method === 'Emulation.setDeviceMetricsOverride')?.params,
    ).toMatchObject({ deviceScaleFactor: 2 });
  });

  it('prints the PDF at the size of the report page, in inches', async () => {
    process.env['SHOWOFFER_CHROME'] = await standIn(DRAWS);
    const r = await renderPages(FIXTURE_SCAN, { format: 'card', style: 'paper' }, { pdf: true });
    expect(r.pdf?.toString()).toBe('a pdf');
    const print = (await commands()).find((c) => c.method === 'Page.printToPDF');
    expect(print?.params).toMatchObject({
      paperWidth: 10,
      paperHeight: 5,
      printBackground: true,
    });
  });

  it.each<[string, Reply]>([
    ['an empty report', { result: { result: { value: { ...ANSWER, pages: [] } } } }],
    ['an exception in the page', { result: { exceptionDetails: {} } }],
  ])('fails on %s instead of returning no pages', async (_, reply) => {
    process.env['SHOWOFFER_CHROME'] = await standIn({
      ...DRAWS,
      'render!': reply,
    });
    await expect(renderPages(FIXTURE_SCAN, { format: 'card', style: 'paper' })).rejects.toThrow(
      'drew no pages',
    );
  });

  it('fails when the renderer page never loads', async () => {
    process.env['SHOWOFFER_CHROME'] = await standIn({
      ...DRAWS,
      'ready?': { result: { result: { value: false } } },
    });
    const start = Date.now();
    let reads = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => start + 5000 * reads++);
    await expect(renderPages(FIXTURE_SCAN, { format: 'card', style: 'paper' })).rejects.toThrow(
      'did not load',
    );
    expect((await commands()).some((c) => c.method === 'Browser.close')).toBe(true);
  });

  it.each<[string, Record<string, Reply>]>([
    ['Chrome does not start', { 'Target.createTarget': 'crash' }],
    ['Chrome crashes while drawing', { ...DRAWS, 'render!': 'crash' }],
  ])('stops the local page server when %s', async (_, replies) => {
    process.env['SHOWOFFER_CHROME'] = await standIn(replies);
    vi.mocked(serveFolder).mockClear();
    await expect(renderPages(FIXTURE_SCAN, { format: 'card', style: 'paper' })).rejects.toThrow(
      'Chrome closed while drawing',
    );
    const served = await (vi.mocked(serveFolder).mock.results[0]?.value as ReturnType<
      typeof serveFolder
    >);
    await expect(fetch(served.url)).rejects.toThrow();
  });
});

describe('renderPages without a browser', () => {
  it('says which browsers it looked for and how to name one', async () => {
    for (const name of ['SHOWOFFER_CHROME', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']) {
      vi.stubEnv(name, undefined);
    }
    // Windows without its program folders: nowhere to look, whatever this machine has.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const err: unknown = await renderPages(FIXTURE_SCAN, {
      format: 'card',
      style: 'paper',
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NoChromeError);
    expect(String(err)).toContain('SHOWOFFER_CHROME');
  });
});

describe.skipIf(process.platform === 'win32')('renderWidgets', () => {
  it('cuts each widget out of a page of its own, and says what it left out', async () => {
    const box = { x: 28, y: 72, width: 369.4, height: 115 };
    process.env['SHOWOFFER_CHROME'] = await standIn({
      ...DRAWS,
      'render!': {
        result: { result: { value: { ...ANSWER, dropped: ['a note'] } } },
      },
      'box?': { result: { result: { value: box } } },
    });
    const r = await renderWidgets(FIXTURE_SCAN, {
      style: 'paper',
      themes: ['light', 'dark'],
      widgets: [{ id: 'profile', size: 'M' }, { id: 'nope' }],
    });
    const png = Buffer.from('a png');
    expect(r.images).toEqual([
      { id: 'profile', size: 'M', theme: 'light', width: 369, height: 115, png },
      { id: 'profile', size: 'M', theme: 'dark', width: 369, height: 115, png },
    ]);
    expect(r.notes).toEqual(['a note', 'a note']);
    expect(
      (await commands())
        .filter((c) => c.method === 'Page.captureScreenshot')
        .map((c) => c.params['clip']),
    ).toEqual([
      { ...box, scale: 1 },
      { ...box, scale: 1 },
    ]);
  });
});

it('gives Chrome no token', () => {
  const env = {
    PATH: '/bin',
    HOME: '/home/x',
    GITHUB_TOKEN: 'a',
    gh_token: 'b',
    ACTIONS_RUNTIME_URL: 'c',
    AWS_SECRET_ACCESS_KEY: 'd',
    MY_API_KEY: 'e',
  };
  expect(withoutSecrets(env)).toEqual({ PATH: '/bin', HOME: '/home/x' });
});
