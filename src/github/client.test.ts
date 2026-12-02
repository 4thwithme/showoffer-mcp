import {
  chunkRepos,
  createGitHubClient,
  GitHubRequestError,
  type GraphqlFn,
  monthRange,
  searchQueries,
  validateToken,
} from './client.ts';

import type { ScanProgress, ScanScope } from './types.ts';

const TOKEN = 'ghp_SECRET_TOKEN_123';

type Params = Record<string, unknown>;

const VIEWER = {
  login: 'octo',
  name: 'Octo Cat',
  avatarUrl: 'https://avatars.example/octo',
  createdAt: '2015-01-01T00:00:00Z',
  bio: null,
  company: null,
  location: null,
  websiteUrl: null,
  followers: { totalCount: 0 },
  following: { totalCount: 0 },
  socialAccounts: { nodes: [] },
};

function meta(nameWithOwner: string, language: string | null = 'TypeScript'): object {
  return {
    nameWithOwner,
    isPrivate: false,
    primaryLanguage: language === null ? null : { name: language },
  };
}

function prNode(n: number, repo: string, month: string, size: number): object {
  return {
    number: n,
    title: `PR ${String(n)}`,
    url: `https://github.com/${repo}/pull/${String(n)}`,
    createdAt: `${month}-10T00:00:00Z`,
    mergedAt: `${month}-10T04:00:00Z`,
    additions: size,
    deletions: 0,
    changedFiles: 1,
    commits: { totalCount: 2 },
    reviews: {
      nodes: [
        // The author's own reply does not count as a first review.
        { submittedAt: `${month}-10T01:30:00Z`, author: { login: 'OCTO' } },
        { submittedAt: `${month}-10T02:00:00Z`, author: { login: 'alice' } },
        null,
      ],
    },
    repository: meta(repo),
  };
}

function reviewNode(
  state: string,
  repo: string,
  author: string | null,
  submittedAt: string | null,
  n = 50,
): object {
  return {
    pullRequestReview: {
      state,
      submittedAt,
      pullRequest: {
        url: `https://github.com/${repo}/pull/${String(n)}`,
        createdAt: '2026-01-05T00:00:00Z',
        author: author === null ? null : { login: author },
        repository: { nameWithOwner: repo },
      },
    },
  };
}

/** The viewer's review contributions in the default canned window. */
const REVIEW_NODES: readonly object[] = [
  reviewNode('APPROVED', 'acme/api', 'teammate', '2026-01-05T06:00:00Z'),
  reviewNode('COMMENTED', 'acme/api', 'teammate', '2026-01-05T03:00:00Z'),
  reviewNode('CHANGES_REQUESTED', 'acme/web', 'other-dev', '2026-02-01T00:00:00Z', 51),
  // Self-review on the viewer's own PR: excluded.
  reviewNode('COMMENTED', 'acme/api', 'Octo', '2026-01-05T01:00:00Z', 52),
  // Out of scope: excluded.
  reviewNode('APPROVED', 'other/out', 'teammate', '2026-01-06T00:00:00Z', 53),
  // Pending (never submitted) and missing reviews are skipped.
  reviewNode('PENDING', 'acme/api', 'teammate', null, 54),
  { pullRequestReview: null },
];

function reviewConn(nodes: readonly object[], endCursor: string | null = null): object {
  return { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes };
}

function conn(
  nodes: readonly object[],
  issueCount: number,
  endCursor: string | null = null,
): object {
  return {
    issueCount,
    pageInfo: { hasNextPage: endCursor !== null, endCursor },
    nodes,
  };
}

function operation(query: string): string {
  return /query\s+(\w+)/.exec(query)?.[1] ?? 'unknown';
}

function monthOf(q: unknown): string {
  return typeof q === 'string' ? (/:(\d{4}-\d{2})-\d{2}\.\./.exec(q)?.[1] ?? '') : '';
}

/** Canned GitHub: two in-scope repos plus one out-of-scope repo that must be ignored. */
function respond(query: string, params: Params): unknown {
  switch (operation(query)) {
    case 'Viewer':
      return { viewer: VIEWER };
    case 'RateLimit':
      return { rateLimit: { limit: 5000, remaining: 4990, resetAt: '2026-10-31T01:00:00Z' } };
    case 'Organizations':
      return params['after'] === null
        ? {
            viewer: {
              organizations: {
                pageInfo: { hasNextPage: true, endCursor: 'o1' },
                nodes: [{ login: 'acme', name: 'Acme', avatarUrl: 'a' }],
              },
            },
          }
        : {
            viewer: {
              organizations: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ login: 'globex', name: null, avatarUrl: 'g' }, null],
              },
            },
          };
    case 'Contributions':
      return {
        viewer: {
          contributionsCollection: {
            totalCommitContributions: 99,
            contributionCalendar: {
              weeks: [
                {
                  contributionDays: [
                    { date: '2026-01-01', contributionCount: 1 },
                    { date: '2026-01-02', contributionCount: 2 },
                    { date: '2026-01-03', contributionCount: 0 },
                    { date: '2026-02-10', contributionCount: 1 },
                  ],
                },
              ],
            },
            ...(params['withReviews'] === true
              ? { pullRequestReviewContributions: reviewConn(REVIEW_NODES) }
              : {}),
          },
        },
      };
    case 'MonthSearch': {
      const month = monthOf(params['merged']);
      const merged =
        month === '2026-01'
          ? conn([prNode(1, 'acme/api', month, 100)], 2, 'cursor-1')
          : conn([prNode(month === '2026-02' ? 3 : 4, 'acme/web', month, 10)], 1);
      return {
        merged,
        opened: { issueCount: 2 },
        abandoned: { issueCount: 1 },
        ...(params['withReviews'] === true
          ? {
              reviewed: conn(
                [{ repository: meta('acme/api') }, { repository: meta('other/out') }, {}],
                3,
              ),
            }
          : {}),
        ...(params['withIssues'] === true
          ? { issues: conn([{ repository: meta('acme/web') }], 1) }
          : {}),
        ...(params['withCommits'] === true
          ? {
              viewer: {
                contributionsCollection: {
                  commitContributionsByRepository: [
                    {
                      repository: meta('acme/api'),
                      contributions: {
                        nodes: [{ occurredAt: `${month}-05T08:00:00Z`, commitCount: 3 }],
                      },
                    },
                    {
                      repository: meta('other/out', 'COBOL'),
                      contributions: {
                        nodes: [{ occurredAt: `${month}-05T08:00:00Z`, commitCount: 40 }],
                      },
                    },
                  ],
                },
              },
            }
          : {}),
      };
    }
    case 'MergedPage':
      return { search: conn([prNode(2, 'acme/api', '2026-01', 500)], 2) };
    case 'Reverts':
      return {
        search: conn(
          [
            { bodyText: 'Reverts #2', repository: { nameWithOwner: 'acme/api' } },
            { bodyText: 'Reverts acme/web#99', repository: { nameWithOwner: 'acme/api' } },
          ],
          2,
        ),
      };
    case 'CommentsGiven':
      return {
        viewer: {
          issueComments: {
            pageInfo: { hasPreviousPage: false, startCursor: null },
            nodes: [
              {
                createdAt: '2026-02-01T10:00:00Z',
                pullRequest: {
                  author: { login: 'alice' },
                  repository: { nameWithOwner: 'acme/api' },
                },
              },
              // The viewer's own PR, another repository, an issue: not counted.
              {
                createdAt: '2026-02-01T11:00:00Z',
                pullRequest: {
                  author: { login: 'octo' },
                  repository: { nameWithOwner: 'acme/api' },
                },
              },
              {
                createdAt: '2026-02-01T12:00:00Z',
                pullRequest: {
                  author: { login: 'alice' },
                  repository: { nameWithOwner: 'other/out' },
                },
              },
              { createdAt: '2026-02-02T10:00:00Z', pullRequest: null },
            ],
          },
        },
      };
    default:
      throw new Error(`Unexpected query ${operation(query)}`);
  }
}

function mockGraphql(
  impl: (query: string, params: Params) => unknown = respond,
): ReturnType<typeof vi.fn> & GraphqlFn {
  const fn = vi.fn(async (query: string, params: Params = {}) => {
    await Promise.resolve();
    return impl(query, params);
  });
  return fn as unknown as ReturnType<typeof vi.fn> & GraphqlFn;
}

const SCOPE: ScanScope = {
  repos: ['acme/api', 'acme/web'],
  includeReviews: true,
  includeIssues: true,
  comparePrevious: false,
};

const PERIOD = { from: '2026-01-01', to: '2026-03-31' };

function paramsOf(fn: ReturnType<typeof vi.fn>, op: string): Params[] {
  return fn.mock.calls
    .filter((c) => operation(String(c[0])) === op)
    .map((c) => (c[1] ?? {}) as Params);
}

describe('search helpers', () => {
  it('clips month ranges to the period', () => {
    expect(monthRange('2026-01', { from: '2026-01-15', to: '2026-03-10' })).toBe(
      '2026-01-15..2026-01-31',
    );
    expect(monthRange('2026-02', PERIOD)).toBe('2026-02-01..2026-02-28');
    expect(monthRange('2026-03', { from: '2026-01-15', to: '2026-03-10' })).toBe(
      '2026-03-01..2026-03-10',
    );
  });

  it('builds qualifier strings', () => {
    expect(searchQueries('octo', '2026-01-01..2026-01-31', ['a/b', 'c/d'])).toEqual({
      merged: 'is:pr author:octo merged:2026-01-01..2026-01-31 repo:a/b repo:c/d',
      opened: 'is:pr author:octo created:2026-01-01..2026-01-31 repo:a/b repo:c/d',
      abandoned:
        'is:pr is:closed is:unmerged author:octo closed:2026-01-01..2026-01-31 repo:a/b repo:c/d',
      reviewed:
        'is:pr reviewed-by:octo -author:octo updated:2026-01-01..2026-01-31 repo:a/b repo:c/d',
      issues: 'is:issue author:octo closed:2026-01-01..2026-01-31 repo:a/b repo:c/d',
    });
  });

  it('chunks repo qualifiers so every search stays under the limit', () => {
    const repos = Array.from({ length: 10 }, (_, i) => `customink/service-name-${String(i)}`);
    const base = searchQueries('a-typical-login', '2026-01-01..2026-01-31', []);
    const baseLength = Math.max(...Object.values(base).map((q: string) => q.length));
    const chunks = chunkRepos(repos, baseLength);
    expect(chunks.flat()).toEqual(repos);
    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) {
      for (const q of Object.values(
        searchQueries('a-typical-login', '2026-01-01..2026-01-31', chunk),
      )) {
        expect((q as string).length).toBeLessThanOrEqual(250);
      }
    }
  });
});

describe('createGitHubClient', () => {
  it('sends the token only in the Authorization header', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    await client.scan(SCOPE, PERIOD);
    for (const [query, params] of fn.mock.calls as [string, Params][]) {
      expect(query).not.toContain(TOKEN);
      const { headers, ...rest } = params;
      expect(headers).toEqual({ authorization: `bearer ${TOKEN}` });
      expect(JSON.stringify(rest)).not.toContain(TOKEN);
    }
  });

  it('lists organisations across pages and reads the rate limit', async () => {
    const onRequest = vi.fn();
    const client = createGitHubClient(TOKEN, { graphqlFn: mockGraphql(), onRequest });
    const orgs = await client.listOrganizations();
    expect(orgs.map((o) => o.login)).toEqual(['acme', 'globex']);
    expect((await client.rateLimit()).remaining).toBe(4990);
    expect(onRequest).toHaveBeenCalledTimes(3);
  });

  it('caches the viewer', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    await client.viewer();
    expect((await client.viewer()).login).toBe('octo');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('merges contributed repos from the list and every contribution window', async () => {
    const repoNode = (nameWithOwner: string, owner: string, pushedAt: string): object => ({
      nameWithOwner,
      name: nameWithOwner.split('/')[1],
      owner: { __typename: owner, login: nameWithOwner.split('/')[0] },
      isPrivate: false,
      isFork: false,
      isArchived: false,
      primaryLanguage: null,
      stargazerCount: 1,
      url: `https://github.com/${nameWithOwner}`,
      pushedAt,
    });
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'ContributedRepos') {
        return {
          viewer: {
            repositoriesContributedTo: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [repoNode('acme/api', 'Organization', '2026-05-01T00:00:00Z')],
            },
          },
        };
      }
      const old = String(params['from']).startsWith('2024');
      const extra = repoNode(
        old ? 'octo/old' : 'acme/api',
        old ? 'User' : 'Organization',
        '2024-01-01T00:00:00Z',
      );
      return {
        viewer: {
          contributionsCollection: {
            commitContributionsByRepository: [{ repository: extra }],
            pullRequestContributionsByRepository: [],
            pullRequestReviewContributionsByRepository: [
              { repository: repoNode('acme/web', 'Organization', '2026-06-01T00:00:00Z') },
            ],
            issueContributionsByRepository: [],
          },
        },
      };
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const repos = await client.listContributedRepos({ from: '2024-06-01', to: '2026-05-31' });
    expect(repos.map((r) => [r.nameWithOwner, r.ownerType])).toEqual([
      ['acme/web', 'org'],
      ['acme/api', 'org'],
      ['octo/old', 'user'],
    ]);
    expect(paramsOf(fn, 'WindowRepos')).toHaveLength(2);
  });
});

describe('scan', () => {
  it('aggregates months, totals, repos and progress', async () => {
    const fn = mockGraphql();
    const progress: ScanProgress[] = [];
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(SCOPE, PERIOD, (p) => progress.push(p));

    expect(result.viewer.login).toBe('octo');
    expect(result.previous).toBeNull();
    expect(result.current.months).toEqual([
      { month: '2026-01', prsMerged: 2, prsOpened: 2, reviews: 3, issuesClosed: 1, commits: 3 },
      { month: '2026-02', prsMerged: 1, prsOpened: 2, reviews: 3, issuesClosed: 1, commits: 3 },
      { month: '2026-03', prsMerged: 1, prsOpened: 2, reviews: 3, issuesClosed: 1, commits: 3 },
    ]);
    expect(result.current.totals).toEqual({
      prsMerged: 4,
      prsOpened: 6,
      reviews: 9,
      issuesClosed: 3,
      commits: 9,
      additions: 620,
      deletions: 0,
      activeDays: 3,
      longestStreak: 2,
      reposTouched: 2,
      prsClosedUnmerged: 3,
    });
    expect(result.current.repos.map((r) => r.nameWithOwner)).toEqual(['acme/api', 'acme/web']);
    expect(result.current.repos.find((r) => r.nameWithOwner === 'acme/api')?.reviews).toBe(3);
    expect(result.current.biggestPRs.map((p) => p.number)).toEqual([2, 1, 4, 3]);
    expect(result.current.medianHoursToMerge).toBe(4);
    expect(result.current.languages).toEqual([{ name: 'TypeScript', weight: 4 }]);

    // 1 viewer + 1 contributions window + 3 months + 1 extra merged page + 1 revert search
    // + 1 page of comments (the PRs carry no node ids here, so no details pass)
    expect(fn).toHaveBeenCalledTimes(8);
    expect(result.requestCount).toBe(8);
    expect(result.current.extended?.reverted).toBe(1);
    expect(result.current.extended?.commentsGiven).toBe(1);
    expect(paramsOf(fn, 'MergedPage')).toEqual([
      expect.objectContaining({ after: 'cursor-1', q: expect.stringContaining('merged:2026-01') }),
    ]);

    const last = progress.at(-1);
    expect(last?.done).toBe(last?.total);
    expect(last?.total).toBe(6);
    const steps = progress.map((p) => p.step);
    expect(steps).toContain('Pull requests · 2026-02');
    expect(steps).toContain('Contributions and reviews · 2026-01-01 – 2026-03-31');
    const dones = progress.filter((p) => p.total === 6).map((p) => p.done);
    expect(dones).toEqual([...dones].sort((a, b) => a - b));
  });

  it("fetches the merged PRs' details in batches and fills the extended numbers", async () => {
    const withIds = (data: unknown): unknown =>
      JSON.parse(JSON.stringify(data), (key, value: unknown) =>
        key === '' || typeof value !== 'object' || value === null || !('number' in value)
          ? value
          : { ...value, id: `PR_${String((value as { number: number }).number)}` },
      ) as unknown;
    const detailNode = (id: string): object => {
      const n = Number(id.slice(3));
      const repo = n === 1 || n === 2 ? 'acme/api' : 'acme/web';
      return {
        url: `https://github.com/${repo}/pull/${String(n)}`,
        bodyText: 'Why\n\nWhat changed',
        closingIssuesReferences: { totalCount: n === 1 ? 1 : 0 },
        comments: { totalCount: 1 },
        reviewThreads: { totalCount: 2, nodes: [{ isResolved: true }, { isResolved: false }] },
        reviews: {
          nodes: [
            {
              state: 'APPROVED',
              submittedAt: '2026-01-10T02:00:00Z',
              author: { __typename: 'User', login: 'alice' },
            },
          ],
        },
        commits: { nodes: [{ commit: { authoredDate: '2026-01-10T01:00:00Z' } }] },
        mergeCommit: {
          authoredDate: '2026-01-10T04:00:00Z',
          parents: { totalCount: n === 4 ? 2 : 1 },
        },
        lastCommit: {
          nodes: [
            {
              commit: {
                authoredDate: '2026-01-10T01:00:00Z',
                statusCheckRollup: { state: n === 3 ? 'FAILURE' : 'SUCCESS' },
                checkSuites: {
                  nodes: [
                    {
                      checkRuns: {
                        nodes: [
                          { name: 'test', conclusion: 'FAILURE' },
                          { name: 'test', conclusion: n === 1 ? 'SUCCESS' : 'FAILURE' },
                          { name: 'lint', conclusion: 'SUCCESS' },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          ],
        },
        timelineItems: { nodes: [] },
      };
    };
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'PrDetails' || operation(query) === 'PrChecks') {
        return { nodes: (params['ids'] as string[]).map(detailNode) };
      }
      return withIds(respond(query, params));
    });
    const progress: ScanProgress[] = [];
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(SCOPE, PERIOD, (p) => progress.push(p));

    // Four merged PRs in scope: one batch of 25.
    expect(paramsOf(fn, 'PrDetails')).toEqual([
      expect.objectContaining({
        ids: expect.arrayContaining(['PR_1', 'PR_2', 'PR_3', 'PR_4']) as unknown,
      }),
    ]);
    const e = result.current.extended;
    expect(e?.missing).not.toContain('prs');
    expect(e?.missing).not.toContain('reviews');
    expect(e?.missing).not.toContain('commitTimes');
    expect(e?.punchCard.flat().some((v) => v > 0)).toBe(true);
    expect(e?.checks).toEqual({ passed: 3, failed: 1, none: 0 });
    expect(e?.threads).toBe(8);
    expect(e?.threadsResolved).toBe(4);
    expect(e?.health.linkedIssue).toBe(1);
    expect(e?.health.described).toBe(4);
    expect(e?.mergeMethods).toEqual({ squash: 3, merge: 1, rebase: 0 });
    expect(e?.checkRuns).toBe(12);
    expect(e?.flakyRuns).toBe(1);
    expect(e?.missing).toEqual([]);
    const last = progress.at(-1);
    expect(last?.done).toBe(last?.total);
  });

  it('marks the checks as not fetched when GitHub answers them with errors (no permission)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'PrChecks') {
        // A GitHub App token without Checks: read gets the nodes with null fields plus errors.
        throw graphqlResponseError({
          nodes: (params['ids'] as string[]).map((id) => ({
            url: id,
            lastCommit: { nodes: [{ commit: { statusCheckRollup: null, checkSuites: null } }] },
          })),
        });
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, {
      graphqlFn: mockGraphql((query, params) =>
        operation(query) === 'MonthSearch' || operation(query) === 'MergedPage'
          ? JSON.parse(JSON.stringify(respond(query, params)), (key, value: unknown) =>
              key === '' || typeof value !== 'object' || value === null || !('number' in value)
                ? value
                : { ...value, id: 'PR_X' },
            )
          : (fn as unknown as (q: string, p: Record<string, unknown>) => unknown)(query, params),
      ),
      retry: { delaysMs: [] },
    });
    const result = await client.scan(SCOPE, PERIOD);
    expect(result.current.extended?.missing).toContain('checks');
    expect(result.current.extended?.missing).toContain('flaky');
    // A permission error fails the same at any size: no retry in halves.
    expect(paramsOf(fn, 'PrChecks')).toHaveLength(1);
    warn.mockRestore();
  });

  it('retries a batch that GitHub answers with 502 in halves', async () => {
    const withIds = (data: unknown): unknown =>
      JSON.parse(JSON.stringify(data), (key, value: unknown) =>
        key === '' || typeof value !== 'object' || value === null || !('number' in value)
          ? value
          : { ...value, id: `PR_${String((value as { number: number }).number)}` },
      ) as unknown;
    const node = (id: string): object => {
      const n = Number(id.slice(3));
      const repo = n === 1 || n === 2 ? 'acme/api' : 'acme/web';
      return {
        url: `https://github.com/${repo}/pull/${String(n)}`,
        bodyText: '',
        closingIssuesReferences: { totalCount: 0 },
        comments: { totalCount: 0 },
        reviewThreads: { totalCount: 0, nodes: [] },
        reviews: { nodes: [] },
        commits: { nodes: [] },
        mergeCommit: null,
        lastCommit: { nodes: [] },
        timelineItems: { nodes: [] },
      };
    };
    const fn = mockGraphql((query, params) => {
      const ids = params['ids'] as string[] | undefined;
      if (operation(query) === 'PrDetails' || operation(query) === 'PrChecks') {
        if ((ids?.length ?? 0) > 2) {
          throw Object.assign(new Error('Bad gateway'), { status: 502 });
        }
        return { nodes: (ids ?? []).map(node) };
      }
      return withIds(respond(query, params));
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn, retry: { delaysMs: [] } });
    const result = await client.scan(SCOPE, PERIOD);
    expect(result.current.extended?.missing).toEqual([]);
    // One batch of 4, then two halves of 2.
    expect(paramsOf(fn, 'PrDetails').map((p) => (p['ids'] as string[]).length)).toEqual([4, 2, 2]);
  });

  it('finishes the scan when the details pass fails, without the PR details', async () => {
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'PrDetails') {
        throw new Error('Bad gateway');
      }
      const data = respond(query, params);
      return JSON.parse(JSON.stringify(data), (key, value: unknown) =>
        key === '' || typeof value !== 'object' || value === null || !('number' in value)
          ? value
          : { ...value, id: 'PR_X' },
      ) as unknown;
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn, retry: { delaysMs: [] } });
    const result = await client.scan(SCOPE, PERIOD);
    expect(result.current.totals.prsMerged).toBe(4);
    expect(result.current.extended?.missing).toContain('prs');
    expect(result.current.extended?.missing).not.toContain('reviews');
  });

  it('derives commits, first reviews, abandoned PRs and review outcomes', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(SCOPE, PERIOD);
    const c = result.current;

    for (const p of paramsOf(fn, 'MonthSearch')) {
      expect(p['abandoned']).toMatch(/^is:pr is:closed is:unmerged author:octo closed:2026-0\d/);
      expect(p['abandoned']).toContain('repo:acme/api repo:acme/web');
    }
    expect(paramsOf(fn, 'Contributions')).toEqual([
      expect.objectContaining({ withReviews: true, from: '2026-01-01T00:00:00Z' }),
    ]);
    expect(c.biggestPRs.every((p) => p.commits === 2 && p.hoursToFirstReview === 2)).toBe(true);
    expect(c.medianCommitsPerPr).toBe(2);
    expect(c.medianHoursToFirstReview).toBe(2);
    expect(c.medianPrSize).toBe(55);
    expect(c.medianPrFiles).toBe(1);
    expect(c.totals.prsClosedUnmerged).toBe(3);
    expect(c.reviewOutcomes).toEqual({ approved: 1, changesRequested: 1, commented: 1 });
    // pull/50 first reviewed after 3h, pull/51 after 27 days (648h): median 325.5.
    expect(c.medianReviewResponseHours).toBe(325.5);
  });

  it('paginates review contributions within each window', async () => {
    const fn = mockGraphql((query, params) => {
      const op = operation(query);
      if (op === 'Contributions') {
        const base = respond(query, params) as {
          viewer: { contributionsCollection: object };
        };
        return {
          viewer: {
            contributionsCollection: {
              ...base.viewer.contributionsCollection,
              pullRequestReviewContributions: reviewConn(
                [reviewNode('APPROVED', 'acme/api', 'teammate', '2026-01-05T02:00:00Z', 60)],
                'r1',
              ),
            },
          },
        };
      }
      if (op === 'ReviewContributionsPage') {
        return {
          viewer: {
            contributionsCollection: {
              pullRequestReviewContributions:
                params['after'] === 'r1'
                  ? reviewConn(
                      [reviewNode('COMMENTED', 'acme/web', 'teammate', '2026-01-06T00:00:00Z', 61)],
                      'r2',
                    )
                  : reviewConn([
                      reviewNode('CHANGES_REQUESTED', 'acme/web', 'x', '2026-01-07T00:00:00Z', 62),
                    ]),
            },
          },
        };
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(SCOPE, PERIOD);
    expect(paramsOf(fn, 'ReviewContributionsPage')).toEqual([
      expect.objectContaining({
        after: 'r1',
        from: '2026-01-01T00:00:00Z',
        to: '2026-03-31T23:59:59Z',
      }),
      expect.objectContaining({ after: 'r2' }),
    ]);
    expect(result.current.reviewOutcomes).toEqual({
      approved: 1,
      changesRequested: 1,
      commented: 1,
    });
    // 6 base requests + 2 review pages.
    expect(result.requestCount).toBe(10);
  });

  it('counts every review round, not only the latest one per PR', async () => {
    const pr = 'https://github.com/acme/api/pull/77';
    const approvedAt = '2026-01-12T10:00:00Z';
    const fn = mockGraphql((query, params) => {
      const op = operation(query);
      if (op === 'Contributions') {
        // The contribution collection keeps only the latest review per PR: the approval.
        const base = respond(query, params) as {
          viewer: { contributionsCollection: Record<string, unknown> };
        };
        base.viewer.contributionsCollection['pullRequestReviewContributions'] = {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              pullRequestReview: {
                state: 'APPROVED',
                submittedAt: approvedAt,
                pullRequest: {
                  url: pr,
                  createdAt: '2026-01-10T08:00:00Z',
                  author: { login: 'teammate' },
                  repository: { nameWithOwner: 'acme/api' },
                },
              },
            },
          ],
        };
        return base;
      }
      if (op === 'MonthSearch' && monthOf(params['merged']) === '2026-01') {
        expect(params['login']).toBe('octo');
        const base = respond(query, params) as Record<string, unknown>;
        return {
          ...base,
          reviewed: conn(
            [
              {
                url: pr,
                createdAt: '2026-01-10T08:00:00Z',
                author: { login: 'teammate' },
                repository: meta('acme/api'),
                reviews: {
                  nodes: [
                    { state: 'CHANGES_REQUESTED', submittedAt: '2026-01-10T12:00:00Z' },
                    { state: 'COMMENTED', submittedAt: '2026-01-11T09:00:00Z' },
                    { state: 'APPROVED', submittedAt: approvedAt },
                  ],
                },
              },
            ],
            1,
          ),
        };
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(SCOPE, PERIOD);
    // The approval appears in both sources and counts once.
    expect(result.current.reviewOutcomes).toEqual({
      approved: 1,
      changesRequested: 1,
      commented: 1,
    });
    // Response time runs to the first round (4 h), not to the approval.
    expect(result.current.medianReviewResponseHours).toBe(4);
  });

  it('honours includeReviews / includeIssues', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan(
      { ...SCOPE, includeReviews: false, includeIssues: false },
      PERIOD,
    );
    for (const p of paramsOf(fn, 'MonthSearch')) {
      expect(p['withReviews']).toBe(false);
      expect(p['withIssues']).toBe(false);
    }
    expect(result.current.totals.reviews).toBe(0);
    expect(result.current.totals.issuesClosed).toBe(0);
    expect(paramsOf(fn, 'Contributions')[0]?.['withReviews']).toBe(false);
    expect(paramsOf(fn, 'ReviewContributionsPage')).toHaveLength(0);
    expect(result.current.reviewOutcomes).toEqual({
      approved: 0,
      changesRequested: 0,
      commented: 0,
    });
    expect(result.current.medianReviewResponseHours).toBeNull();
  });

  it('skips searches entirely for an empty scope', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan({ ...SCOPE, repos: [] }, PERIOD);
    expect(paramsOf(fn, 'MonthSearch')).toHaveLength(0);
    expect(result.current.totals.commits).toBe(0);
    expect(result.current.totals.activeDays).toBe(3);
  });

  it('fetches the previous period when comparing', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const result = await client.scan({ ...SCOPE, comparePrevious: true }, PERIOD);
    expect(result.previous?.period).toEqual({ from: '2025-10-03', to: '2025-12-31' });
    const ranges = paramsOf(fn, 'MonthSearch').map((p) => String(p['merged']));
    expect(ranges.some((q) => q.includes('merged:2025-10-03..2025-10-31'))).toBe(true);
    expect(result.previous?.months.map((m) => m.month)).toEqual(['2025-10', '2025-11', '2025-12']);
  });

  it('asks for commits only in the first repo chunk of each month', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const repos = Array.from(
      { length: 12 },
      (_, i) => `acme/a-fairly-long-repository-${String(i)}`,
    );
    await client.scan({ ...SCOPE, repos }, { from: '2026-01-01', to: '2026-01-31' });
    const calls = paramsOf(fn, 'MonthSearch');
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.filter((p) => p['withCommits'] === true)).toHaveLength(1);
    expect(calls[0]).toMatchObject({ from: '2026-01-01T00:00:00Z', to: '2026-01-31T23:59:59Z' });
  });

  it('aborts between requests with an AbortError', async () => {
    const fn = mockGraphql();
    const controller = new AbortController();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const promise = client.scan(
      SCOPE,
      PERIOD,
      (p) => {
        if (p.step === 'Starting scan') {
          controller.abort();
        }
      },
      controller.signal,
    );
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn.mock.calls.length).toBeLessThan(6);
  });

  it('stops taking new requests when aborted mid-scan', async () => {
    const fn = mockGraphql();
    const controller = new AbortController();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    const promise = client.scan(
      SCOPE,
      { from: '2026-01-01', to: '2026-06-30' },
      (p) => {
        if (p.step.startsWith('Pull requests')) {
          controller.abort();
        }
      },
      controller.signal,
    );
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    // A full run is 1 viewer + 1 window + 6 months + 1 merged page = 9.
    expect(fn.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('counts only its own requests', async () => {
    const fn = mockGraphql();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    await client.viewer();
    const [result] = await Promise.all([client.scan(SCOPE, PERIOD), client.rateLimit()]);
    expect(result.requestCount).toBe(7);
  });

  it('rejects immediately when already aborted', async () => {
    const fn = mockGraphql();
    const controller = new AbortController();
    controller.abort();
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    await expect(client.scan(SCOPE, PERIOD, undefined, controller.signal)).rejects.toBeInstanceOf(
      DOMException,
    );
    expect(fn).not.toHaveBeenCalled();
  });
});

function graphqlResponseError(data: unknown): Error {
  const err = new Error('Request failed due to following response errors:\n - Forbidden');
  err.name = 'GraphqlResponseError';
  Object.assign(err, {
    request: { headers: { authorization: `bearer ${TOKEN}` } },
    errors: [{ type: 'FORBIDDEN', message: 'Resource protected by SAML' }],
    data,
  });
  return err;
}

describe('error handling', () => {
  it('never leaks the token through thrown errors', async () => {
    const client = createGitHubClient(TOKEN, {
      graphqlFn: mockGraphql(() => {
        throw graphqlResponseError(null);
      }),
    });
    const err: unknown = await client.viewer().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubRequestError);
    expect((err as GitHubRequestError).errorTypes).toEqual(['FORBIDDEN']);
    expect(JSON.stringify(err)).not.toContain(TOKEN);
    expect(String(err)).not.toContain(TOKEN);
    expect(Object.values(err as object).join(' ')).not.toContain(TOKEN);
  });

  it('keeps partial data and warns with messages only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = createGitHubClient(TOKEN, {
      graphqlFn: mockGraphql(() => {
        throw graphqlResponseError({ viewer: VIEWER });
      }),
    });
    expect((await client.viewer()).login).toBe('octo');
    expect(warn).toHaveBeenCalledWith(
      'GitHub returned partial data:',
      'Resource protected by SAML',
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
    warn.mockRestore();
  });
});

describe('passing failures during a scan', () => {
  const instant = {
    delaysMs: [1, 1, 1],
    sleep: async (): Promise<void> => {
      await Promise.resolve();
    },
    ready: async (): Promise<void> => {
      await Promise.resolve();
    },
  };

  it('retries a dropped connection and finishes the scan', async () => {
    let failures = 2;
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'MonthSearch' && failures > 0) {
        failures -= 1;
        // What @octokit/request throws when fetch fails, e.g. in a frozen background tab.
        throw Object.assign(new Error('Failed to fetch'), { status: 500 });
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn, retry: instant });
    const result = await client.scan(SCOPE, PERIOD);
    expect(result.current.totals.prsMerged).toBeGreaterThanOrEqual(0);
    expect(failures).toBe(0);
  });

  it('still fails on a bad token', async () => {
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'MonthSearch') {
        throw Object.assign(new Error('Bad credentials'), { status: 401 });
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn, retry: instant });
    await expect(client.scan(SCOPE, PERIOD)).rejects.toMatchObject({ status: 401 });
  });
});

describe('partial data with null fields', () => {
  it('rejects with a sanitized error', async () => {
    const fn = mockGraphql((query, params) => {
      if (operation(query) === 'MonthSearch') {
        throw graphqlResponseError({ merged: null, opened: { issueCount: 0 } });
      }
      return respond(query, params);
    });
    const client = createGitHubClient(TOKEN, { graphqlFn: fn });
    await expect(client.scan(SCOPE, PERIOD)).rejects.toBeInstanceOf(GitHubRequestError);
  });
});

describe('validateToken', () => {
  it('returns the viewer for a good token', async () => {
    const result = await validateToken(TOKEN, mockGraphql());
    expect(result).toEqual({
      ok: true,
      viewer: {
        login: 'octo',
        name: 'Octo Cat',
        avatarUrl: 'https://avatars.example/octo',
        createdAt: '2015-01-01T00:00:00Z',
        bio: null,
        company: null,
        location: null,
        websiteUrl: null,
        followers: 0,
        following: 0,
        linkedin: null,
      },
    });
  });

  it('classifies failures', async () => {
    const unauthorized = await validateToken(
      TOKEN,
      mockGraphql(() => {
        throw Object.assign(new Error('Bad credentials'), { status: 401 });
      }),
    );
    expect(unauthorized).toEqual({ ok: false, reason: 'unauthorized', message: 'Bad credentials' });

    const network = await validateToken(
      TOKEN,
      mockGraphql(() => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect(network).toMatchObject({ ok: false, reason: 'network' });

    const unknown = await validateToken(
      TOKEN,
      mockGraphql(() => {
        throw new Error('weird');
      }),
    );
    expect(unknown).toMatchObject({ ok: false, reason: 'unknown', message: 'weird' });

    expect(await validateToken('  ')).toMatchObject({ ok: false, reason: 'unauthorized' });
  });
});
