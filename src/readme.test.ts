import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { FIXTURE_SCAN } from './fixture.ts';
import { GitHubRequestError } from './github/client.ts';
import { renderWidgets, type WidgetImage } from './pages.ts';
import { ACTION_LINK, README_LINK, readmeSnippet, runRender } from './readme.ts';
import { runScan } from './scan.ts';

import type * as Catalog from './catalog.ts';

vi.mock('./scan.ts', () => ({ runScan: vi.fn() }));
vi.mock('./pages.ts', () => ({ renderWidgets: vi.fn() }));
vi.mock('./catalog.ts', async (original) => ({
  ...(await original<typeof Catalog>()),
  loadCatalog: vi.fn(),
}));

const CATALOG = {
  formats: [],
  presets: [{ id: 'paper', name: 'standard', hint: '' }],
  widgets: [
    { id: 'kpi-prs', title: 'PRs merged' },
    { id: 'calendar', title: 'Contribution calendar' },
  ],
  defaults: {},
} as unknown as ReturnType<typeof loadCatalog>;

const tokens =
  (token: string): (() => Promise<string>) =>
  async () =>
    Promise.resolve(token);

const image = (theme: 'light' | 'dark'): WidgetImage => ({
  id: 'kpi-prs',
  size: 'S',
  theme,
  width: 369,
  height: 115,
  png: Buffer.from(theme),
});

let out = '';
const said: string[] = [];
const say = (l: string): void => {
  said.push(l);
};

beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), 'highr-'));
  said.length = 0;
  vi.mocked(loadCatalog).mockReturnValue(CATALOG);
  vi.mocked(runScan).mockReset().mockResolvedValue(FIXTURE_SCAN);
  vi.mocked(renderWidgets)
    .mockReset()
    .mockResolvedValue({
      images: [image('light'), image('dark')],
      notes: ['a note'],
    });
});
afterEach(async () => {
  await rm(out, { recursive: true, force: true });
});

describe('runRender', () => {
  const base = (): string[] => ['--widgets', 'kpi-prs:S', '--out', join(out, 'deep/er')];

  it('writes one image per widget and the README lines', async () => {
    await runRender([...base(), '--user', 'octocat', '--base-url', 'https://x.test/b/'], say, {
      token: tokens('ghs_bot'),
    });
    expect(await readFile(join(out, 'deep/er/kpi-prs.png'), 'utf8')).toBe('light');
    expect(await readFile(join(out, 'deep/er/kpi-prs-dark.png'), 'utf8')).toBe('dark');
    expect(await readFile(join(out, 'deep/er/README.md'), 'utf8')).toContain(
      '<img src="https://x.test/b/kpi-prs.png" width="49%" alt="PRs merged">',
    );
    expect(said.join('\n')).toContain('Note: a note');
    expect(said.join('\n')).not.toContain('ghs_bot');
    expect(vi.mocked(runScan).mock.calls[0]?.[2]).toBeTypeOf('function');
  });

  it('draws both themes unless one is asked for, or the preset has its own colours', async () => {
    const themes = async (...extra: string[]): Promise<unknown> => {
      await runRender([...base(), ...extra], say, { token: tokens('t') });
      return vi.mocked(renderWidgets).mock.lastCall?.[1].themes;
    };
    expect(await themes()).toEqual(['light', 'dark']);
    expect(await themes('--theme', 'dark')).toEqual(['dark']);
    expect(await themes('--preset', 'shipper')).toEqual(['light']);
  });

  it('hides names unless asked', async () => {
    await runRender(base(), say, { token: tokens('t') });
    expect(vi.mocked(renderWidgets).mock.calls[0]?.[0]).not.toBe(FIXTURE_SCAN);
    await runRender([...base(), '--show-names'], say, {
      token: tokens('t'),
    });
    expect(vi.mocked(renderWidgets).mock.calls[1]?.[0]).toBe(FIXTURE_SCAN);
  });

  it.each([
    [['--widgets', 'nope'], 'No such widget: nope'],
    [['--period', '9m'], '--period must be one of'],
    [['--theme', 'blue'], '--theme must be one of'],
    [['--preset', 'x'], '--preset must be one of'],
    [['--user', 'a b'], 'GitHub login'],
  ])('refuses %j before it scans', async (extra, message) => {
    await expect(runRender([...base(), ...extra], say, { token: tokens('t') })).rejects.toThrow(
      message,
    );
    expect(runScan).not.toHaveBeenCalled();
  });

  it('stops without a token, without a renderer and when nothing was drawn', async () => {
    await expect(
      runRender(base(), say, { token: async () => Promise.reject(new Error('no token')) }),
    ).rejects.toThrow();
    vi.mocked(renderWidgets).mockResolvedValue({ images: [], notes: [] });
    await expect(runRender(base(), say, { token: tokens('t') })).rejects.toThrow('No widget');
    vi.mocked(loadCatalog).mockReturnValue(null);
    await expect(runRender(base(), say, { token: tokens('t') })).rejects.toThrow('renderer');
    expect(existsSync(join(out, 'deep'))).toBe(false);
  });

  describe('in a public log', () => {
    const open = { token: tokens('t'), publicLog: true };

    it('says that data is missing, without the words of GitHub', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.mocked(runScan).mockImplementation(async () => {
        console.warn('GitHub returned partial data:', 'the SECRET-ORG organization has SAML');
        return Promise.resolve(FIXTURE_SCAN);
      });
      await runRender(base(), say, open);
      expect(warn).not.toHaveBeenCalled();
      expect(said.join('\n')).toContain('left out data');
      expect(said.join('\n')).not.toContain('SECRET-ORG');
      console.warn('back');
      expect(warn).toHaveBeenCalledWith('back');
    });

    it('fails with the status, without the words of GitHub', async () => {
      vi.mocked(runScan).mockRejectedValue(
        new GitHubRequestError('SECRET-ORG/secret-repo not found', 401, ['FORBIDDEN']),
      );
      const failed = await runRender(base(), say, open).catch((e: unknown) => String(e));
      expect(failed).toContain('(HTTP 401, FORBIDDEN)');
      expect(failed).not.toContain('SECRET');
      vi.mocked(runScan).mockRejectedValue(new Error('SECRET-ORG'));
      const other = await runRender(base(), say, open).catch((e: unknown) => String(e));
      expect(other).toContain('The GitHub scan failed.');
      expect(other).not.toContain('SECRET');
    });
  });

  it('prints its options', async () => {
    await runRender(['--help'], say, { token: tokens('t') });
    expect(said[0]).toContain('highr render');
  });
});

it('lets the theme of the reader pick the image', () => {
  expect(readmeSnippet([{ id: 'a', width: 369 }], new Map(), 'b', ['light', 'dark'])).toContain(
    '<picture><source media="(prefers-color-scheme: dark)" srcset="b/a-dark.png"><img src="b/a.png"',
  );
});

it('says where the widgets come from and how to get them', () => {
  const text = readmeSnippet([{ id: 'a', width: 369 }], new Map(), 'b');
  expect(text).toContain(`<a href="${README_LINK}">Highr</a>`);
  expect(text).toContain(`<a href="${ACTION_LINK}">`);
});

it('gives a wide widget the whole row', () => {
  expect(readmeSnippet([{ id: 'calendar', width: 754 }], new Map(), '.')).toContain('width="98%"');
});
