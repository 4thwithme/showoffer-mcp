import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NoChromeError, renderPages } from './pages.ts';
import { createServer, REDACT_NOTE } from './server.ts';

import type { Catalog } from './catalog.ts';
import type * as CatalogModule from './catalog.ts';
import type * as PagesModule from './pages.ts';

const TOKEN = 'ghp_SECRET_TOKEN_123';

const CATALOG: Catalog = {
  formats: [
    { id: 'card', label: 'Card', description: 'a small card', width: 960, height: 480, pages: 1 },
    { id: 'report', label: 'Report', description: 'all of it', width: 794, height: 1123, pages: 6 },
  ],
  presets: [
    { id: 'paper', name: 'standard', hint: 'light' },
    { id: 'newyear', name: 'year', hint: 'dark' },
  ],
  widgets: [
    {
      id: 'profile',
      title: 'Profile',
      description: 'who you are',
      group: 'you',
      paid: false,
      sizes: { card: ['S', 'M'], report: ['L'] },
      kept: [],
    },
    {
      id: 'heatmap',
      title: 'Heatmap',
      description: 'your days',
      group: 'time',
      paid: false,
      sizes: { report: ['XL'] },
      kept: [],
    },
  ],
  defaults: {},
};

const state = vi.hoisted((): { catalog: unknown } => ({ catalog: null }));

vi.mock('./catalog.ts', async (original) => ({
  ...(await original<typeof CatalogModule>()),
  loadCatalog: () => state.catalog,
}));

// The browser is the edge of these tests; chrome.test.ts covers it.
vi.mock('./pages.ts', async (original) => ({
  ...(await original<typeof PagesModule>()),
  renderPages: vi.fn(),
}));

const page = (n: number): Buffer => Buffer.from(`page ${String(n)}`);

function drawn(pages: number, pdf = false): PagesModule.RenderedPages {
  return {
    pngs: Array.from({ length: pages }, (_, i) => page(i + 1)),
    pdf: pdf ? Buffer.from('a pdf') : null,
    dropped: [],
    widgets: [],
  };
}

interface GraphqlBody {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

const PRIVATE_REPO = {
  nameWithOwner: 'secretcorp/billing-engine',
  name: 'billing-engine',
  owner: { __typename: 'Organization', login: 'secretcorp' },
  isPrivate: true,
  isFork: false,
  isArchived: false,
  primaryLanguage: { name: 'Go' },
  stargazerCount: 0,
  url: 'https://github.com/secretcorp/billing-engine',
  pushedAt: '2026-01-01T00:00:00Z',
};

const LAST_PAGE = { hasNextPage: false, endCursor: null };

/** GitHub with one private repository and one merged pull request a month. */
function answer({ query, variables }: GraphqlBody): unknown {
  const op = /query\s+(\w+)/.exec(query)?.[1];
  switch (op) {
    case 'Viewer':
      return {
        viewer: {
          login: 'octo',
          name: 'Octo Cat',
          avatarUrl: '',
          createdAt: '2015-01-01T00:00:00Z',
          bio: null,
          company: 'Secret Corp',
          location: null,
          websiteUrl: null,
          followers: { totalCount: 0 },
          following: { totalCount: 0 },
          socialAccounts: { nodes: [] },
        },
      };
    case 'ContributedRepos':
      return {
        viewer: { repositoriesContributedTo: { pageInfo: LAST_PAGE, nodes: [PRIVATE_REPO] } },
      };
    case 'WindowRepos':
      return {
        viewer: {
          contributionsCollection: {
            commitContributionsByRepository: [],
            pullRequestContributionsByRepository: [],
            pullRequestReviewContributionsByRepository: [],
            issueContributionsByRepository: [],
          },
        },
      };
    case 'Contributions':
      return {
        viewer: {
          contributionsCollection: {
            totalCommitContributions: 0,
            contributionCalendar: { weeks: [] },
            pullRequestReviewContributions: { pageInfo: LAST_PAGE, nodes: [] },
          },
        },
      };
    case 'MonthSearch': {
      const month = /:(\d{4}-\d{2})/.exec(String(variables['merged']))?.[1] ?? '';
      const none = { issueCount: 0, pageInfo: LAST_PAGE, nodes: [] };
      const pr = {
        number: 7,
        title: 'Fix the invoice leak',
        url: `https://github.com/secretcorp/billing-engine/pull/${month}`,
        createdAt: `${month}-10T00:00:00Z`,
        mergedAt: `${month}-10T04:00:00Z`,
        additions: 10,
        deletions: 0,
        changedFiles: 1,
        commits: { totalCount: 1 },
        reviews: { nodes: [] },
        repository: PRIVATE_REPO,
      };
      return {
        merged: { issueCount: 1, pageInfo: LAST_PAGE, nodes: [pr] },
        opened: { issueCount: 1 },
        abandoned: { issueCount: 0 },
        reviewed: none,
        issues: none,
        viewer: { contributionsCollection: { commitContributionsByRepository: [] } },
      };
    }
    case 'Reverts':
      return { search: { issueCount: 0, pageInfo: LAST_PAGE, nodes: [] } };
    case 'CommentsGiven':
      return {
        viewer: {
          issueComments: { pageInfo: { hasPreviousPage: false, startCursor: null }, nodes: [] },
        },
      };
    default:
      throw new Error(`Unexpected query ${String(op)}`);
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** Replaces the network, so the real GitHub transport runs up to the request itself. */
function github(reply: (body: GraphqlBody) => Response): void {
  vi.mocked(fetch).mockImplementation(async (_, init) =>
    Promise.resolve(reply(JSON.parse(init?.body as string) as GraphqlBody)),
  );
}

async function connect(env: Record<string, string> = { GITHUB_TOKEN: TOKEN }): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({
    tokenDeps: {
      store: { get: () => null, set: vi.fn(), clear: () => false },
      gh: async () => Promise.resolve(null),
      env,
      now: Date.now,
    },
  }).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

interface Answer {
  readonly isError: boolean;
  readonly text: string;
  readonly images: readonly string[];
  /** Everything the client gets, to look for what must not be there. */
  readonly raw: string;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Answer> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text?: string; data?: string }[];
  return {
    isError: res.isError === true,
    text: content.map((c) => c.text ?? '').join('\n'),
    images: content
      .filter((c) => c.type === 'image')
      .map((c) => Buffer.from(c.data ?? '', 'base64').toString()),
    raw: JSON.stringify(res),
  };
}

let out = '';
let logged = '';

beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), 'so-tools-test-'));
  vi.stubEnv('SHOWOFFER_OUT', out);
  vi.stubGlobal('fetch', vi.fn());
  github((body) => json(200, { data: answer(body) }));
  state.catalog = CATALOG;
  vi.mocked(renderPages).mockReset().mockResolvedValue(drawn(1));
  logged = '';
  const log = (...parts: unknown[]): boolean => {
    logged += parts.map(String).join(' ');
    return true;
  };
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation(log);
  }
  vi.spyOn(process.stdout, 'write').mockImplementation(log);
  vi.spyOn(process.stderr, 'write').mockImplementation(log);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(out, { recursive: true, force: true });
});

const ONE_MONTH = { from: '2026-01-01', to: '2026-01-31' };

describe('scan_github', () => {
  it('returns the numbers and the report, and sends the token only to the GitHub API', async () => {
    const res = await call(await connect(), 'scan_github', ONE_MONTH);
    expect(res.isError).toBe(false);
    expect(res.text).toContain('GitHub report for @octo by ShowOffer (Jan 2026');
    expect(res.text).toContain('| PRs merged | 1 | 1 | 0% vs before | neutral |');
    expect(res.text).toContain('Report drawn by ShowOffer: 1 page(s), page format');
    expect(res.images).toEqual(['page 1']);

    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const [url, init] of calls) {
      expect(url).toBe('https://api.github.com/graphql');
      expect(init?.headers).toMatchObject({ authorization: `bearer ${TOKEN}` });
      expect(init?.body).not.toContain(TOKEN);
    }
    expect(res.raw + logged).not.toContain(TOKEN);
    expect(JSON.stringify(vi.mocked(renderPages).mock.calls)).not.toContain(TOKEN);
  });

  it('scans every repository of the period by default, or only the ones named', async () => {
    const searched = (): string =>
      vi
        .mocked(fetch)
        .mock.calls.map((c) => c[1]?.body as string)
        .filter((b) => b.includes('merged:'))
        .join('\n');
    const client = await connect();
    await call(client, 'scan_github', ONE_MONTH);
    expect(searched()).toContain('repo:secretcorp/billing-engine');
    vi.mocked(fetch).mockClear();
    await call(client, 'scan_github', { ...ONE_MONTH, repos: ['acme/web'] });
    expect(searched()).toContain('repo:acme/web');
    expect(searched()).not.toContain('billing-engine');
  });

  it('redacts the numbers it draws when asked, and says what is hidden', async () => {
    const res = await call(await connect(), 'scan_github', { ...ONE_MONTH, redact: true });
    expect(res.text).toContain(REDACT_NOTE);
    const scan = JSON.stringify(vi.mocked(renderPages).mock.calls[0]?.[0]);
    expect(scan).toContain('private-repo-1');
    for (const secret of ['secretcorp', 'billing-engine', 'Secret Corp', 'invoice leak']) {
      expect(scan).not.toContain(secret);
      expect(res.raw).not.toContain(secret);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ['a period it does not know', { period: '4m' }],
    ['a day that is not YYYY-MM-DD', { from: '1 Jan 2026', to: '2026-01-31' }],
    ['a repository without its owner', { repos: ['web'] }],
    ['a search qualifier in a repository name', { repos: ['acme/web author:someone'] }],
    ['more than 200 repositories', { repos: Array.from({ length: 201 }, () => 'acme/web') }],
    ['a preset it does not know', { preset: 'neon' }],
    ['a widget without an id', { widgets: [{ id: '' }] }],
    ['a widget size it does not know', { widgets: [{ id: 'profile', size: 'huge' }] }],
    ['more than 60 widgets', { widgets: Array.from({ length: 61 }, () => ({ id: 'profile' })) }],
    ['a flag that is not a boolean', { redact: 'yes' }],
  ])('refuses %s and names the argument, before any call to GitHub', async (_, args) => {
    const res = await call(await connect(), 'scan_github', args);
    expect(res.isError).toBe(true);
    expect(res.text).toContain(Object.keys(args)[0]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('scan_github when GitHub fails', () => {
  const html = '<!DOCTYPE html><html><body>Unicorn!</body></html>';

  it.each<[string, () => Response, string]>([
    ['a refused token (401)', () => json(401, { message: 'Bad credentials' }), 'Bad credentials'],
    ['a missing resource (404)', () => json(404, { message: 'Not Found' }), 'Not Found'],
    [
      'the hourly limit (403)',
      () => json(403, { message: 'API rate limit exceeded for user ID 1.' }),
      'rate limit exceeded',
    ],
    [
      'the limit of GraphQL points (200 with errors)',
      () => json(200, { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded.' }] }),
      'rate limit exceeded',
    ],
    [
      'a long secondary limit (429)',
      () =>
        json(
          429,
          { message: 'You have exceeded a secondary rate limit.' },
          { 'retry-after': '3600' },
        ),
      'secondary rate limit',
    ],
  ])('tells the client about %s at once, without the token', async (_, reply, text) => {
    github(reply);
    const client = await connect();
    const res = await call(client, 'scan_github', ONE_MONTH);
    expect(res.isError).toBe(true);
    expect(res.text).toContain(text);
    expect(res.images).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(res.raw + logged).not.toContain(TOKEN);
    // A failed scan leaves nothing to redraw.
    expect((await call(client, 'render_report', {})).text).toContain('Run scan_github first');
  });

  it.each<[string, () => Response, string]>([
    [
      'a gateway time-out (504)',
      () => new Response(html, { status: 504, headers: { 'content-type': 'text/html' } }),
      'GitHub answered with an error page (504)',
    ],
    [
      'a dropped connection',
      () => {
        throw new TypeError('fetch failed');
      },
      'fetch failed',
    ],
  ])('tries %s four times, then tells the client', async (_, reply, text) => {
    github(reply);
    const client = await connect();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answered = call(client, 'scan_github', ONE_MONTH);
    await vi.advanceTimersByTimeAsync(15_000);
    const res = await answered;
    expect(res.isError).toBe(true);
    expect(res.text).toContain(text);
    expect(res.text).not.toContain('Unicorn');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(res.raw + logged).not.toContain(TOKEN);
  });

  it('goes on after a passing failure', async () => {
    let first = true;
    github((body) => {
      if (first) {
        first = false;
        return json(502, { message: 'Bad gateway' });
      }
      return json(200, { data: answer(body) });
    });
    const client = await connect();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answered = call(client, 'scan_github', ONE_MONTH);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await answered).isError).toBe(false);
  });

  it('keeps a broken token out of the answer', async () => {
    const client = await connect({ GITHUB_TOKEN: `${TOKEN}\nsecond line` });
    // What Node's fetch does with a header it cannot send: the error quotes the whole header.
    vi.mocked(fetch).mockImplementation(async (_, init) => {
      new Headers(init?.headers);
      return Promise.reject(new Error('The header was sent.'));
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answered = call(client, 'scan_github', ONE_MONTH);
    await vi.advanceTimersByTimeAsync(15_000);
    const res = await answered;
    expect(res.isError).toBe(true);
    expect(res.raw + logged).not.toContain('SECRET');
    expect(res.text).toContain('GITHUB_TOKEN');
  });
});

describe('render_report', () => {
  it('redraws the last scan with other options, without GitHub', async () => {
    const client = await connect();
    await call(client, 'scan_github', ONE_MONTH);
    vi.mocked(fetch).mockClear();
    vi.mocked(renderPages).mockResolvedValue({
      ...drawn(5, true),
      dropped: ['heatmap: does not fit'],
      widgets: [{ id: 'profile', size: 'L' }],
    });
    const res = await call(client, 'render_report', {
      format: 'report',
      preset: 'year',
      widgets: [{ id: 'profile', size: 'L' }, { id: 'heatmap' }],
      legends: true,
      pdf: true,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(renderPages).mock.lastCall?.slice(1)).toEqual([
      {
        format: 'report',
        style: 'newyear',
        widgets: [{ id: 'profile', size: 'L' }, { id: 'heatmap' }],
        legends: true,
      },
      { scale: 2, pdf: true },
    ]);
    expect(res.text).toContain('Report for @octo');
    expect(res.text).toContain('5 page(s), report format, year preset');
    expect(res.text).toContain('Note: heatmap: does not fit');
    expect(res.text).toContain('Widgets: profile L');
    // Three pages in the answer, all five and the PDF in the folder.
    expect(res.images).toEqual(['page 1', 'page 2', 'page 3']);
    expect(res.text).toContain('Showing the first 3 pages here');
    const base = 'showoffer-octo-2026-01-31-report-year';
    const files = [...[1, 2, 3, 4, 5].map((n) => `${base}-${String(n)}.png`), `${base}.pdf`];
    expect(await readdir(out)).toEqual(expect.arrayContaining(files));
    expect(await readFile(join(out, `${base}-5.png`), 'utf8')).toBe('page 5');
    expect(await readFile(join(out, `${base}.pdf`), 'utf8')).toBe('a pdf');
    for (const f of files) {
      expect(res.text).toContain(join(out, f));
    }
  });

  it('keeps the scan when drawing fails, so the next try needs no GitHub', async () => {
    const client = await connect();
    vi.mocked(renderPages).mockRejectedValueOnce(new Error('Chrome closed while drawing.'));
    const failed = await call(client, 'scan_github', ONE_MONTH);
    expect(failed).toMatchObject({ isError: true, text: 'Chrome closed while drawing.' });
    vi.mocked(renderPages).mockRejectedValueOnce(new Error('Chrome closed again.'));
    expect(await call(client, 'render_report', {})).toMatchObject({
      isError: true,
      text: 'Chrome closed again.',
    });
    vi.mocked(fetch).mockClear();
    const again = await call(client, 'render_report', {});
    expect(again).toMatchObject({ isError: false, images: ['page 1'] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, string]>([
    [
      'no browser',
      () => vi.mocked(renderPages).mockRejectedValue(new NoChromeError('No Chrome found.')),
      'Note: No Chrome found. Drew the basic report image instead.',
    ],
    [
      'no renderer in the package',
      () => {
        state.catalog = null;
      },
      'Note: The site renderer is not in this package.',
    ],
  ])('draws the basic image when there is %s, and says why', async (_, arrange, note) => {
    arrange();
    const res = await call(await connect(), 'scan_github', ONE_MONTH);
    expect(res.isError).toBe(false);
    expect(res.text).toContain('Basic report image');
    expect(res.text).toContain(note);
    const file = join(out, 'showoffer-octo-2026-01-31-page-standard-basic.png');
    expect(res.text).toContain(file);
    expect((await readFile(file)).subarray(1, 4).toString()).toBe('PNG');
    expect(res.images[0]?.slice(1, 4)).toBe('PNG');
  });
});

describe('list_widgets', () => {
  it('lists every widget with its sizes per format', async () => {
    const res = await call(await connect(), 'list_widgets', {});
    expect(res.text).toContain('| profile | Profile | you | card: S M; report: L | who you are |');
    expect(res.text).toContain('- year: dark');
  });

  it('lists only what one format offers', async () => {
    const res = await call(await connect(), 'list_widgets', { format: 'card' });
    expect(res.text).toContain('| profile | Profile | you | S M | who you are |');
    expect(res.text).not.toContain('| heatmap |');
  });

  it('says so when the package has no widget list, and refuses an unknown format', async () => {
    const client = await connect();
    expect((await call(client, 'list_widgets', { format: 'poster' })).isError).toBe(true);
    state.catalog = null;
    expect(await call(client, 'list_widgets', {})).toMatchObject({
      isError: true,
      text: 'The widget list is not in this package build.',
    });
  });
});

describe('explain_metric', () => {
  it('names the known metrics when it does not know one, and refuses an empty name', async () => {
    const client = await connect();
    const res = await call(client, 'explain_metric', { name: 'velocity' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('Unknown metric "velocity". Known: PRs merged, PRs reviewed');
    expect((await call(client, 'explain_metric', { name: '' })).isError).toBe(true);
  });
});
