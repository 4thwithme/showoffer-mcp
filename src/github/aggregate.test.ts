import {
  aggregatePeriod,
  biggestPRs,
  countActiveDays,
  hoursToFirstReview,
  isBot,
  languageShares,
  localHour,
  longestStreak,
  median,
  medianHoursToFirstReview,
  medianHoursToMerge,
  normalizeCalendar,
  type RawPeriodData,
  type RawReviewEvent,
  reviewDepth,
  reviewStats,
} from './aggregate.ts';

import type { PullRequestSummary, RepoStats } from './types.ts';

function pr(overrides: Partial<PullRequestSummary> & { number: number }): PullRequestSummary {
  return {
    title: `PR ${String(overrides.number)}`,
    url: `https://github.com/acme/api/pull/${String(overrides.number)}`,
    repo: 'acme/api',
    createdAt: '2026-01-10T00:00:00Z',
    mergedAt: '2026-01-11T00:00:00Z',
    additions: 10,
    deletions: 5,
    changedFiles: 2,
    commits: 1,
    hoursToFirstReview: null,
    ...overrides,
  };
}

function review(overrides: Partial<RawReviewEvent> = {}): RawReviewEvent {
  return {
    prUrl: 'https://github.com/acme/web/pull/7',
    repo: 'acme/api',
    state: 'APPROVED',
    submittedAt: '2026-02-02T10:00:00Z',
    prCreatedAt: '2026-02-01T10:00:00Z',
    prAuthor: 'teammate',
    ...overrides,
  };
}

function repo(overrides: Partial<RepoStats> & { nameWithOwner: string }): RepoStats {
  return {
    primaryLanguage: null,
    isPrivate: false,
    prsMerged: 0,
    reviews: 0,
    issuesClosed: 0,
    commits: 0,
    additions: 0,
    deletions: 0,
    ...overrides,
  };
}

describe('calendar helpers', () => {
  it('clips to the period, dedupes dates and sorts', () => {
    const cal = normalizeCalendar(
      [
        { date: '2026-01-03', count: 1 },
        { date: '2025-12-31', count: 9 },
        { date: '2026-01-01', count: 2 },
        { date: '2026-01-01', count: 4 },
        { date: '2026-02-01', count: 1 },
      ],
      { from: '2026-01-01', to: '2026-01-31' },
    );
    expect(cal).toEqual([
      { date: '2026-01-01', count: 4 },
      { date: '2026-01-03', count: 1 },
    ]);
  });

  it('counts active days', () => {
    expect(
      countActiveDays([
        { date: '2026-01-01', count: 0 },
        { date: '2026-01-02', count: 3 },
        { date: '2026-01-03', count: 1 },
      ]),
    ).toBe(2);
  });

  it('finds the longest streak across month and year boundaries', () => {
    expect(
      longestStreak([
        { date: '2025-12-30', count: 1 },
        { date: '2025-12-31', count: 1 },
        { date: '2026-01-01', count: 2 },
        { date: '2026-01-02', count: 0 },
        { date: '2026-01-03', count: 1 },
        { date: '2026-01-31', count: 1 },
        { date: '2026-02-01', count: 1 },
      ]),
    ).toBe(3);
  });

  it('handles empty, all-zero and unsorted calendars', () => {
    expect(longestStreak([])).toBe(0);
    expect(longestStreak([{ date: '2026-01-01', count: 0 }])).toBe(0);
    expect(
      longestStreak([
        { date: '2026-03-03', count: 1 },
        { date: '2026-03-01', count: 1 },
        { date: '2026-03-02', count: 1 },
        { date: '2026-03-02', count: 1 },
      ]),
    ).toBe(3);
  });
});

describe('median helpers', () => {
  it('computes odd and even medians', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('computes median hours to merge, ignoring unmerged PRs', () => {
    expect(medianHoursToMerge([])).toBeNull();
    expect(
      medianHoursToMerge([
        pr({ number: 1, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-01T02:00:00Z' }),
        pr({ number: 2, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-02T00:00:00Z' }),
        pr({ number: 3, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-01T05:30:00Z' }),
        pr({ number: 4, mergedAt: null }),
      ]),
    ).toBe(5.5);
  });
});

describe('first review helpers', () => {
  const created = '2026-01-10T00:00:00Z';

  it('takes the earliest review by someone other than the author', () => {
    expect(
      hoursToFirstReview(
        created,
        [
          { submittedAt: '2026-01-10T09:00:00Z', author: 'bob' },
          { submittedAt: '2026-01-10T01:00:00Z', author: 'OCTO' },
          { submittedAt: '2026-01-10T03:20:00Z', author: 'alice' },
          { submittedAt: null, author: 'carol' },
        ],
        'octo',
      ),
    ).toBe(3.3);
  });

  it('is null without reviews from others', () => {
    expect(hoursToFirstReview(created, [], 'octo')).toBeNull();
    expect(
      hoursToFirstReview(
        created,
        [
          { submittedAt: '2026-01-10T01:00:00Z', author: 'octo' },
          { submittedAt: null, author: 'bob' },
        ],
        'octo',
      ),
    ).toBeNull();
  });

  it('counts deleted reviewers (null author) as someone else', () => {
    expect(
      hoursToFirstReview(created, [{ submittedAt: '2026-01-10T06:00:00Z', author: null }], 'o'),
    ).toBe(6);
  });

  it('takes the median of non-null values only', () => {
    expect(medianHoursToFirstReview([])).toBeNull();
    expect(
      medianHoursToFirstReview([
        pr({ number: 1, hoursToFirstReview: 1 }),
        pr({ number: 2, hoursToFirstReview: null }),
        pr({ number: 3, hoursToFirstReview: 4.25 }),
      ]),
    ).toBe(2.6);
  });
});

describe('reviewDepth', () => {
  const period = { from: '2026-01-01', to: '2026-12-31' };
  const scope = new Set(['acme/api']);

  it('sums inline comments per counted review and counts bare approvals', () => {
    const events = [
      // The contribution collection has no count; the reviewed-PR search gives 3.
      review({ prUrl: 'p1' }),
      review({ prUrl: 'p1', comments: 3 }),
      review({ prUrl: 'p2', submittedAt: '2026-03-01T10:00:00Z', comments: 0 }),
      review({ prUrl: 'p3', state: 'COMMENTED', submittedAt: '2026-04-01T10:00:00Z', comments: 2 }),
      // Out of scope, the viewer's own PR, dismissed: ignored.
      review({ prUrl: 'p4', repo: 'other/x', comments: 9 }),
      review({ prUrl: 'p5', prAuthor: 'octo', comments: 9 }),
      review({ prUrl: 'p6', state: 'DISMISSED', comments: 9 }),
    ];
    expect(reviewDepth(events, scope, period, 'octo')).toEqual({
      reviewComments: 5,
      bareApprovals: 1,
    });
  });
});

describe('reviewStats', () => {
  const scope = new Set(['acme/api', 'acme/web']);
  const period = { from: '2026-02-01', to: '2026-02-28' };

  it('counts outcomes per event and ignores dismissed and pending', () => {
    const result = reviewStats(
      [
        review({ state: 'APPROVED' }),
        review({ state: 'CHANGES_REQUESTED', submittedAt: '2026-02-01T20:00:00Z' }),
        review({ state: 'COMMENTED', submittedAt: '2026-02-01T12:00:00Z' }),
        review({ state: 'COMMENTED', submittedAt: '2026-02-03T12:00:00Z' }),
        review({ state: 'DISMISSED', submittedAt: '2026-02-01T11:00:00Z' }),
        review({ state: 'PENDING', submittedAt: '2026-02-01T10:30:00Z' }),
      ],
      scope,
      period,
      'octo',
    );
    expect(result.outcomes).toEqual({ approved: 1, changesRequested: 1, commented: 2 });
    // One PR; the first counted review (the dismissed one is ignored) came after 2h.
    expect(result.medianResponseHours).toBe(2);
  });

  it('excludes self-reviews, out-of-scope repos, out-of-period events and duplicates', () => {
    const result = reviewStats(
      [
        review({ prAuthor: 'Octo', state: 'COMMENTED' }),
        review({ repo: 'other/secret' }),
        review({ submittedAt: '2026-03-01T00:00:00Z' }),
        review({ submittedAt: '2026-01-31T23:59:59Z' }),
        review({ prUrl: 'https://github.com/acme/api/pull/1' }),
        review({ prUrl: 'https://github.com/acme/api/pull/1' }),
        review({ prAuthor: null, prUrl: 'https://github.com/acme/api/pull/2' }),
      ],
      scope,
      period,
      'octo',
    );
    expect(result.outcomes).toEqual({ approved: 2, changesRequested: 0, commented: 0 });
  });

  it('takes the median over distinct PRs of the first review', () => {
    const result = reviewStats(
      [
        review({
          prUrl: 'a',
          prCreatedAt: '2026-02-01T00:00:00Z',
          submittedAt: '2026-02-01T01:00:00Z',
        }),
        review({
          prUrl: 'a',
          prCreatedAt: '2026-02-01T00:00:00Z',
          submittedAt: '2026-02-09T00:00:00Z',
        }),
        review({
          prUrl: 'b',
          prCreatedAt: '2026-02-01T00:00:00Z',
          submittedAt: '2026-02-01T05:00:00Z',
        }),
        review({
          prUrl: 'c',
          prCreatedAt: '2026-01-20T00:00:00Z',
          submittedAt: '2026-02-01T00:00:00Z',
        }),
        review({
          prUrl: 'd',
          prCreatedAt: '2026-02-02T00:00:00Z',
          submittedAt: '2026-02-02T08:30:00Z',
        }),
      ],
      scope,
      period,
      'octo',
    );
    // Per PR: a=1, b=5, c=288, d=8.5 -> median (5 + 8.5) / 2.
    expect(result.medianResponseHours).toBe(6.8);
    expect(result.outcomes.approved).toBe(5);
  });

  it('is empty without events', () => {
    expect(reviewStats([], scope, period, 'octo')).toEqual({
      outcomes: { approved: 0, changesRequested: 0, commented: 0 },
      medianResponseHours: null,
      hours: Array.from({ length: 24 }, () => 0),
      reviewedFor: [],
    });
  });
});

describe('biggestPRs', () => {
  it('ranks by additions + deletions, ties by most recent merge, top 10', () => {
    const prs = Array.from({ length: 12 }, (_, i) =>
      pr({ number: i + 1, additions: i * 10, deletions: 0 }),
    );
    const tieOld = pr({ number: 100, additions: 500, mergedAt: '2026-01-01T00:00:00Z' });
    const tieNew = pr({ number: 101, additions: 500, mergedAt: '2026-01-05T00:00:00Z' });
    const unmerged = pr({ number: 102, additions: 9999, mergedAt: null });
    const result = biggestPRs([...prs, tieOld, tieNew, unmerged]);
    expect(result).toHaveLength(10);
    expect(result.map((p) => p.number).slice(0, 4)).toEqual([101, 100, 12, 11]);
    expect(result.some((p) => p.number === 102)).toBe(false);
  });
});

describe('languageShares', () => {
  it('weights primary languages by merged PRs', () => {
    expect(
      languageShares([
        repo({ nameWithOwner: 'a/1', primaryLanguage: 'TypeScript', prsMerged: 3, commits: 1 }),
        repo({ nameWithOwner: 'a/2', primaryLanguage: 'Go', prsMerged: 5 }),
        repo({ nameWithOwner: 'a/3', primaryLanguage: 'TypeScript', prsMerged: 4 }),
        repo({ nameWithOwner: 'a/4', primaryLanguage: null, prsMerged: 10 }),
        repo({ nameWithOwner: 'a/5', primaryLanguage: 'Rust', commits: 50 }),
      ]),
    ).toEqual([
      { name: 'TypeScript', weight: 7 },
      { name: 'Go', weight: 5 },
    ]);
  });

  it('falls back to commits when nothing was merged', () => {
    expect(
      languageShares([
        repo({ nameWithOwner: 'a/1', primaryLanguage: 'Rust', commits: 2 }),
        repo({ nameWithOwner: 'a/2', primaryLanguage: 'Go', commits: 2 }),
        repo({ nameWithOwner: 'a/3', primaryLanguage: 'Ruby', commits: 7 }),
      ]),
    ).toEqual([
      { name: 'Ruby', weight: 7 },
      { name: 'Go', weight: 2 },
      { name: 'Rust', weight: 2 },
    ]);
  });

  it('is empty without any weight', () => {
    expect(languageShares([])).toEqual([]);
  });
});

describe('localHour and isBot', () => {
  it('shifts by the offset, including half hours', () => {
    expect(localHour('2026-02-02T23:30:00Z', 0)).toBe(23);
    expect(localHour('2026-02-02T23:30:00Z', 60)).toBe(0);
    expect(localHour('2026-02-02T20:00:00Z', 330)).toBe(1);
    expect(localHour('2026-02-02T03:00:00Z', -300)).toBe(22);
  });

  it('spots bot accounts', () => {
    expect(isBot('renovate[bot]')).toBe(true);
    expect(isBot('dependabot')).toBe(true);
    expect(isBot('mira')).toBe(false);
  });
});

describe('aggregatePeriod', () => {
  const raw: RawPeriodData = {
    period: { from: '2026-01-15', to: '2026-03-10' },
    viewerLogin: 'octo',
    scopeRepos: ['acme/api', 'acme/web', 'acme/idle'],
    calendar: [
      { date: '2026-01-14', count: 5 },
      { date: '2026-01-15', count: 1 },
      { date: '2026-01-16', count: 2 },
      { date: '2026-02-20', count: 1 },
      { date: '2026-03-11', count: 4 },
    ],
    commitDays: [
      { repo: 'acme/api', date: '2026-01-15', count: 3 },
      { repo: 'acme/api', date: '2026-02-20', count: 2 },
      { repo: 'acme/web', date: '2026-03-01', count: 4 },
      { repo: 'other/secret', date: '2026-02-02', count: 50 },
      { repo: 'acme/api', date: '2026-01-10', count: 9 },
    ],
    mergedPRs: [
      pr({
        number: 1,
        additions: 100,
        deletions: 20,
        changedFiles: 6,
        commits: 4,
        hoursToFirstReview: 2.5,
        createdAt: '2026-01-20T00:00:00Z',
        mergedAt: '2026-01-20T10:00:00Z',
      }),
      pr({
        number: 2,
        repo: 'acme/web',
        url: 'https://github.com/acme/web/pull/2',
        additions: 5,
        deletions: 5,
        changedFiles: 1,
        commits: 1,
        createdAt: '2026-02-01T00:00:00Z',
        mergedAt: '2026-02-02T00:00:00Z',
      }),
      // duplicate (seen in two pages)
      pr({
        number: 1,
        additions: 100,
        deletions: 20,
        changedFiles: 6,
        commits: 4,
        hoursToFirstReview: 2.5,
        createdAt: '2026-01-20T00:00:00Z',
        mergedAt: '2026-01-20T10:00:00Z',
      }),
      pr({
        number: 9,
        repo: 'other/secret',
        url: 'https://github.com/other/secret/pull/9',
        additions: 9999,
      }),
    ],
    monthCounts: [
      {
        month: '2026-01',
        prsMerged: 1,
        prsOpened: 2,
        reviews: 3,
        issuesClosed: 0,
        prsClosedUnmerged: 1,
      },
      {
        month: '2026-02',
        prsMerged: 1,
        prsOpened: 0,
        reviews: 1,
        issuesClosed: 1,
        prsClosedUnmerged: 0,
      },
      // second repo chunk for February is summed
      {
        month: '2026-02',
        prsMerged: 0,
        prsOpened: 1,
        reviews: 0,
        issuesClosed: 1,
        prsClosedUnmerged: 2,
      },
      // outside the period: ignored
      {
        month: '2025-12',
        prsMerged: 7,
        prsOpened: 7,
        reviews: 7,
        issuesClosed: 7,
        prsClosedUnmerged: 7,
      },
    ],
    reviewedRepos: ['acme/api', 'acme/api', 'acme/web', 'acme/web', 'other/secret'],
    closedIssueRepos: ['acme/web', 'acme/web'],
    reviewEvents: [
      review({ prUrl: 'https://github.com/acme/api/pull/50', state: 'COMMENTED' }),
      review({
        prUrl: 'https://github.com/acme/api/pull/50',
        state: 'APPROVED',
        submittedAt: '2026-02-03T12:00:00Z',
      }),
      review({
        prUrl: 'https://github.com/other/secret/pull/1',
        repo: 'other/secret',
        state: 'APPROVED',
      }),
    ],
    repoMeta: [
      { nameWithOwner: 'acme/api', primaryLanguage: 'Go', isPrivate: false },
      { nameWithOwner: 'acme/web', primaryLanguage: null, isPrivate: false },
      { nameWithOwner: 'acme/web', primaryLanguage: 'TypeScript', isPrivate: true },
      { nameWithOwner: 'other/secret', primaryLanguage: 'COBOL', isPrivate: true },
    ],
    prReviewers: [
      {
        prUrl: 'https://github.com/acme/api/pull/1',
        reviewers: ['Mira', 'mira', 'octo', 'renovate[bot]', null],
      },
      {
        prUrl: 'https://github.com/acme/web/pull/2',
        reviewers: ['mira', 'tobias'],
        avatars: [{ login: 'tobias', url: 'https://avatars.example/tobias' }],
      },
      // out of scope: ignored
      { prUrl: 'https://github.com/other/secret/pull/9', reviewers: ['tobias'] },
    ],
    utcOffsetMinutes: 120,
  };
  const stats = aggregatePeriod(raw);

  it('buckets every month of the period', () => {
    expect(stats.months).toEqual([
      { month: '2026-01', prsMerged: 1, prsOpened: 2, reviews: 3, issuesClosed: 0, commits: 3 },
      { month: '2026-02', prsMerged: 1, prsOpened: 1, reviews: 1, issuesClosed: 2, commits: 2 },
      { month: '2026-03', prsMerged: 0, prsOpened: 0, reviews: 0, issuesClosed: 0, commits: 4 },
    ]);
  });

  it('computes totals from months, repos and calendar', () => {
    expect(stats.totals).toEqual({
      prsMerged: 2,
      prsOpened: 3,
      reviews: 4,
      issuesClosed: 2,
      commits: 9,
      additions: 105,
      deletions: 25,
      activeDays: 3,
      longestStreak: 2,
      reposTouched: 2,
      prsClosedUnmerged: 3,
    });
  });

  it('builds per-repo stats for touched in-scope repos only', () => {
    expect(stats.repos).toEqual([
      {
        nameWithOwner: 'acme/api',
        primaryLanguage: 'Go',
        isPrivate: false,
        prsMerged: 1,
        reviews: 2,
        issuesClosed: 0,
        commits: 5,
        additions: 100,
        deletions: 20,
      },
      {
        nameWithOwner: 'acme/web',
        primaryLanguage: 'TypeScript',
        isPrivate: true,
        prsMerged: 1,
        reviews: 2,
        issuesClosed: 2,
        commits: 4,
        additions: 5,
        deletions: 5,
      },
    ]);
  });

  it('derives PR highlights, merge time and languages', () => {
    expect(stats.biggestPRs.map((p) => p.number)).toEqual([1, 2]);
    expect(stats.medianHoursToMerge).toBe(17);
    expect(stats.languages).toEqual([
      { name: 'Go', weight: 1 },
      { name: 'TypeScript', weight: 1 },
    ]);
    expect(stats.calendar.map((d) => d.date)).toEqual(['2026-01-15', '2026-01-16', '2026-02-20']);
  });

  it('derives PR shape medians and review metrics', () => {
    // Two merged in-scope PRs (the duplicate and the out-of-scope one are dropped).
    expect(stats.medianPrSize).toBe(65);
    expect(stats.medianPrFiles).toBe(4);
    expect(stats.medianCommitsPerPr).toBe(3);
    expect(stats.medianHoursToFirstReview).toBe(2.5);
    expect(stats.reviewOutcomes).toEqual({ approved: 1, changesRequested: 0, commented: 1 });
    // First review on pull/50: 2026-02-02T10:00 - 2026-02-01T10:00.
    expect(stats.medianReviewResponseHours).toBe(24);
  });

  it('counts counted reviews by local hour', () => {
    // 10:00Z and 12:00Z at UTC+2; the out-of-scope review is dropped.
    expect(stats.reviewHours).toHaveLength(24);
    expect(stats.reviewHours[12]).toBe(1);
    expect(stats.reviewHours[14]).toBe(1);
    expect(stats.reviewHours.reduce((a, b) => a + b, 0)).toBe(2);
    expect(stats.utcOffsetMinutes).toBe(120);
  });

  it('lists who the viewer works with, without bots or the viewer', () => {
    expect(stats.people.reviewedFor).toEqual([{ login: 'teammate', count: 1, avatarUrl: '' }]);
    expect(stats.people.reviewedBy).toEqual([
      { login: 'Mira', count: 2, avatarUrl: '' },
      { login: 'tobias', count: 1, avatarUrl: 'https://avatars.example/tobias' },
    ]);
  });

  it('handles an empty period', () => {
    const empty = aggregatePeriod({
      period: { from: '2026-01-01', to: '2026-01-31' },
      viewerLogin: 'octo',
      scopeRepos: [],
      calendar: [],
      commitDays: [],
      mergedPRs: [],
      monthCounts: [],
      reviewedRepos: [],
      closedIssueRepos: [],
      reviewEvents: [],
      repoMeta: [],
      prReviewers: [],
      utcOffsetMinutes: 0,
    });
    expect(empty.totals.prsMerged).toBe(0);
    expect(empty.totals.prsClosedUnmerged).toBe(0);
    expect(empty.months).toHaveLength(1);
    expect(empty.medianHoursToMerge).toBeNull();
    expect(empty.medianHoursToFirstReview).toBeNull();
    expect(empty.medianReviewResponseHours).toBeNull();
    expect(empty.medianPrSize).toBeNull();
    expect(empty.medianPrFiles).toBeNull();
    expect(empty.medianCommitsPerPr).toBeNull();
    expect(empty.reviewOutcomes).toEqual({ approved: 0, changesRequested: 0, commented: 0 });
    expect(empty.languages).toEqual([]);
    expect(empty.reviewHours).toEqual(Array.from({ length: 24 }, () => 0));
    expect(empty.people).toEqual({ reviewedFor: [], reviewedBy: [] });
  });
});
