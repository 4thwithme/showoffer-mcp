import type { MonthBucket, PeriodStats, ScanResult } from './github/types.ts';

/** A fictional scan for the tests and `showoffer preview`: never real GitHub data. */
function stats(from: string, to: string, scale: number, months: readonly string[]): PeriodStats {
  const buckets: MonthBucket[] = months.map((month, i) => ({
    month,
    prsMerged: Math.round((6 + ((i * 7) % 5)) * scale),
    prsOpened: Math.round((7 + ((i * 3) % 4)) * scale),
    reviews: Math.round((11 + ((i * 5) % 6)) * scale),
    issuesClosed: 2,
    commits: Math.round((30 + ((i * 11) % 17)) * scale),
  }));
  const sum = (k: 'prsMerged' | 'prsOpened' | 'reviews' | 'commits'): number =>
    buckets.reduce((n, b) => n + b[k], 0);
  return {
    period: { from, to },
    totals: {
      prsMerged: sum('prsMerged'),
      prsOpened: sum('prsOpened'),
      reviews: sum('reviews'),
      issuesClosed: 2 * buckets.length,
      commits: sum('commits'),
      additions: Math.round(9_400 * scale),
      deletions: Math.round(4_100 * scale),
      activeDays: Math.round(118 * scale),
      longestStreak: 9,
      reposTouched: 4,
      prsClosedUnmerged: Math.round(5 / scale),
    },
    months: buckets,
    repos: [],
    calendar: [],
    biggestPRs: [],
    medianHoursToMerge: 20 / scale,
    medianHoursToFirstReview: 5.5 / scale,
    medianReviewResponseHours: 7 / scale,
    medianPrSize: Math.round(180 / scale),
    medianPrFiles: 5,
    medianCommitsPerPr: 3,
    reviewOutcomes: { approved: 80, changesRequested: 14, commented: 40 },
    languages: [{ name: 'TypeScript', weight: 30 }],
    reviewHours: Array.from({ length: 24 }, () => 0),
    utcOffsetMinutes: 0,
    people: { reviewedFor: [], reviewedBy: [] },
    extended: null,
  };
}

export const FIXTURE_SCAN: ScanResult = {
  viewer: {
    login: 'octo-dev',
    name: 'Octo Dev',
    avatarUrl: '',
    createdAt: '2019-03-01T00:00:00Z',
    bio: null,
    company: null,
    location: null,
    websiteUrl: null,
    followers: 10,
    following: 5,
    linkedin: null,
  },
  scope: {
    repos: ['acme/web', 'acme/api', 'acme/infra'],
    includeReviews: true,
    includeIssues: true,
    comparePrevious: true,
  },
  current: stats('2026-07-01', '2026-12-01', 1.2, [
    '2026-07',
    '2026-08',
    '2026-09',
    '2026-10',
    '2026-11',
    '2026-12',
  ]),
  previous: stats('2026-01-01', '2026-06-30', 1, [
    '2026-01',
    '2026-02',
    '2026-03',
    '2026-04',
    '2026-05',
    '2026-06',
  ]),
  fetchedAt: '2026-12-02T12:00:00Z',
  requestCount: 42,
};
