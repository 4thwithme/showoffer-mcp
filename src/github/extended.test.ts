import { describe, expect, it } from 'vitest';

import { extendedStats, type RawPrChecks, type RawPrDetail, revertTargets } from './extended.ts';

import type { PullRequestSummary } from './types.ts';

const LOGIN = 'octo';

const BASE = {
  period: { from: '2026-03-01', to: '2026-03-31' },
  calendar: [] as const,
  utcOffsetMinutes: 0,
  reviewTimes: [] as const,
  checks: undefined,
  reverts: undefined,
  commentsGiven: undefined,
};

function check(
  n: number,
  state: string | null,
  runs = 0,
  flaky = 0,
  repo = 'acme/api',
): RawPrChecks {
  return {
    prUrl: `https://github.com/${repo}/pull/${String(n)}`,
    checkState: state,
    checkRuns: runs,
    flakyRuns: flaky,
  };
}

function pr(n: number, repo = 'acme/api', size = 120): PullRequestSummary {
  return {
    number: n,
    title: `PR ${String(n)}`,
    url: `https://github.com/${repo}/pull/${String(n)}`,
    repo,
    createdAt: '2026-03-01T08:00:00Z',
    mergedAt: '2026-03-02T08:00:00Z',
    additions: size,
    deletions: 0,
    changedFiles: 3,
    commits: 2,
    hoursToFirstReview: null,
  };
}

function detail(n: number, patch: Partial<RawPrDetail> = {}, repo = 'acme/api'): RawPrDetail {
  return {
    prUrl: `https://github.com/${repo}/pull/${String(n)}`,
    descriptionLines: 3,
    linkedIssues: 1,
    comments: 2,
    threads: 2,
    threadsResolved: 1,
    reviews: [
      { state: 'COMMENTED', submittedAt: '2026-03-01T10:00:00Z', author: 'alice', bot: false },
      { state: 'APPROVED', submittedAt: '2026-03-01T20:00:00Z', author: 'alice', bot: false },
    ],
    readyAt: null,
    wasDraft: false,
    forcePushes: 0,
    commitTimes: [],
    mergeMethod: 'squash',
    ...patch,
  };
}

describe('extendedStats', () => {
  it('is null when the scan fetched nothing extended', () => {
    expect(
      extendedStats({
        ...BASE,
        merged: [],
        details: undefined,
        reviewDepth: undefined,
        viewerLogin: LOGIN,
      }),
    ).toBeNull();
  });

  it('lists the groups it did not fetch', () => {
    const e = extendedStats({
      ...BASE,
      merged: [pr(1)],
      details: undefined,
      reviewDepth: { reviewComments: 4, bareApprovals: 1 },
      viewerLogin: LOGIN,
    });
    expect(e?.missing).toEqual([
      'prs',
      'commitTimes',
      'reviewRounds',
      'mergeMethods',
      'checks',
      'flaky',
      'reverts',
      'commentsGiven',
    ]);
    expect(e?.reviewComments).toBe(4);
  });

  it('splits PR time into wait, review and merge, from ready-for-review when drafted', () => {
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2)],
      details: [detail(1), detail(2, { readyAt: '2026-03-01T09:00:00Z', wasDraft: true })],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    // PR 1 waits 08:00 → 10:00 (2 h), PR 2 from ready 09:00 (1 h): median 1.5 h.
    expect(e?.prTimeline).toEqual({ waitHours: 1.5, reviewHours: 10, mergeHours: 12 });
    expect(e?.draftsMerged).toBe(1);
    expect(e?.medianDraftHours).toBe(1);
    expect(e?.missing).toContain('reviews');
    expect(e?.missing).not.toContain('prs');
  });

  it('counts approvals in team repos only, and leaves bots and self-reviews out', () => {
    const solo = 'octo/dotfiles';
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2), pr(3, solo)],
      details: [
        detail(1),
        detail(2, {
          reviews: [
            {
              state: 'APPROVED',
              submittedAt: '2026-03-01T09:00:00Z',
              author: 'renovate[bot]',
              bot: true,
            },
            { state: 'APPROVED', submittedAt: '2026-03-01T09:00:00Z', author: 'OCTO', bot: false },
          ],
        }),
        detail(3, { reviews: [] }, solo),
      ],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    expect(e?.teamMerged).toBe(2);
    expect(e?.approvedMerged).toBe(1);
    expect(e?.health.reviewed).toBe(1);
  });

  it('reads checks, threads, comments and the health parts', () => {
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2, 'acme/api', 900), pr(3)],
      details: [
        detail(1),
        detail(2, { forcePushes: 2, linkedIssues: 0, descriptionLines: 1 }),
        detail(3),
      ],
      checks: [check(1, 'SUCCESS'), check(2, 'FAILURE'), check(3, null)],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    expect(e?.checks).toEqual({ passed: 1, failed: 1, none: 1 });
    expect(e?.threads).toBe(6);
    expect(e?.threadsResolved).toBe(3);
    expect(e?.commentsReceived).toBe(12);
    expect(e?.health).toEqual({
      small: 2,
      linkedIssue: 2,
      described: 2,
      reviewed: 3,
      checksPassed: 1,
      noForcePush: 2,
    });
  });

  it('skips merged PRs without details', () => {
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2)],
      details: [detail(1)],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    expect(e?.health.small).toBe(1);
  });

  it('builds the punch card, after hours and daily span from commits, reviews, opens and merges', () => {
    // 2026-03-02 is a Monday, 2026-03-07 a Saturday. UTC+2: 08:00Z is 10:00 local.
    const e = extendedStats({
      ...BASE,
      calendar: [
        { date: '2026-03-02', count: 3 },
        { date: '2026-03-07', count: 1 },
      ],
      utcOffsetMinutes: 120,
      reviewTimes: ['2026-03-07T10:00:00Z'],
      merged: [
        {
          ...pr(1),
          createdAt: '2026-03-02T06:00:00Z',
          mergedAt: '2026-03-02T17:00:00Z',
        },
      ],
      details: [detail(1, { commitTimes: ['2026-03-02T08:00:00Z', '2026-02-01T08:00:00Z'] })],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    expect(e?.missing).not.toContain('commitTimes');
    // Monday 08:00, 10:00, 19:00 local; Saturday 12:00. The February commit is outside.
    expect(e?.punchCard[0]?.[8]).toBe(1);
    expect(e?.punchCard[0]?.[10]).toBe(1);
    expect(e?.punchCard[0]?.[19]).toBe(1);
    expect(e?.punchCard[5]?.[12]).toBe(1);
    expect(e?.punchCard.flat().reduce((a, b) => a + b, 0)).toBe(4);
    expect(e?.afterHoursByDay).toEqual([
      { date: '2026-03-02', count: 2 },
      { date: '2026-03-07', count: 1 },
    ]);
    // Monday 08:00 → 19:00 is 11 h; Saturday has one event and no span.
    expect(e?.medianActiveSpanHours).toBe(11);
  });

  it('counts review rounds: one, plus each change request reviewed again', () => {
    const r = (state: string, h: number): RawPrDetail['reviews'][number] => ({
      state,
      submittedAt: `2026-03-01T${String(h).padStart(2, '0')}:00:00Z`,
      author: 'alice',
      bot: false,
    });
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2), pr(3), pr(4)],
      details: [
        detail(1, { reviews: [r('APPROVED', 9)] }),
        detail(2, { reviews: [r('CHANGES_REQUESTED', 9), r('APPROVED', 11)] }),
        detail(3, {
          reviews: [r('CHANGES_REQUESTED', 9), r('CHANGES_REQUESTED', 10), r('APPROVED', 12)],
        }),
        // Unreviewed: no rounds.
        detail(4, { reviews: [] }),
      ],
      reviewDepth: undefined,
      viewerLogin: LOGIN,
    });
    expect(e?.medianReviewRounds).toBe(2);
  });

  it('reads merge methods, flaky checks, reverts and comments given', () => {
    const e = extendedStats({
      ...BASE,
      merged: [pr(1), pr(2), pr(3), pr(4, 'acme/web')],
      details: [
        detail(1, { mergeMethod: 'merge' }),
        detail(2, { mergeMethod: 'rebase' }),
        detail(3, { mergeMethod: null }),
        detail(4, {}, 'acme/web'),
      ],
      // PR 7 is not one of the merged PRs: its runs do not count.
      checks: [check(1, 'SUCCESS', 6, 1), check(2, 'SUCCESS', 4), check(7, 'SUCCESS', 9)],
      reviewDepth: undefined,
      reverts: [
        { repo: 'acme/api', number: 2 },
        { repo: 'ACME/api', number: 2 },
        { repo: 'acme/web', number: 99 },
      ],
      commentsGiven: 7,
      viewerLogin: LOGIN,
    });
    expect(e?.missing).toEqual(['reviews']);
    expect(e?.mergeMethods).toEqual({ squash: 1, merge: 1, rebase: 1 });
    expect(e?.checkRuns).toBe(10);
    expect(e?.flakyRuns).toBe(1);
    expect(e?.reverted).toBe(1);
    expect(e?.commentsGiven).toBe(7);
  });
});

describe('revertTargets', () => {
  it('reads both forms of the revert button text', () => {
    expect(revertTargets('Reverts acme/api#12\n\nand Reverts #7', 'acme/web')).toEqual([
      { repo: 'acme/api', number: 12 },
      { repo: 'acme/web', number: 7 },
    ]);
    expect(revertTargets('Fixes #3', 'acme/web')).toEqual([]);
  });
});
