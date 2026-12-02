/**
 * The extended scan's numbers (`ExtendedStats`, `docs/PAID.md`) from the PR details the client
 * fetched. Pure: no fetch, no storage. Groups the scan did not fetch go into `missing`, and
 * their fields hold placeholders that no widget shows.
 */
import { isBot, median } from './aggregate.ts';

import type {
  CalendarDay,
  ExtendedGroup,
  ExtendedStats,
  Period,
  PrHealth,
  PrTimeline,
  PullRequestSummary,
} from './types.ts';

/** One review on one of the viewer's merged PRs, with its state. */
export interface RawDetailReview {
  /** PullRequestReviewState: APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING. */
  readonly state: string;
  /** ISO timestamp, null for pending reviews. */
  readonly submittedAt: string | null;
  /** Reviewer login, null for deleted accounts. */
  readonly author: string | null;
  /** A GitHub App or `[bot]` account. */
  readonly bot: boolean;
}

/** What `PR_DETAILS_QUERY` returns for one merged PR, flattened. */
export interface RawPrDetail {
  readonly prUrl: string;
  /** Non-empty lines of the description. */
  readonly descriptionLines: number;
  /** Issues the PR closes. */
  readonly linkedIssues: number;
  /** Conversation comments (bots included: GitHub gives a total only). */
  readonly comments: number;
  /** Review threads, and those resolved among the first 50. */
  readonly threads: number;
  readonly threadsResolved: number;
  readonly reviews: readonly RawDetailReview[];
  /** First "ready for review" event, ISO timestamp; null when the PR never was a draft. */
  readonly readyAt: string | null;
  /** The PR was a draft at some point (ready-for-review or convert-to-draft event). */
  readonly wasDraft: boolean;
  readonly forcePushes: number;
  /** `authoredDate` of the PR's first 100 commits (counted as the viewer's: it is their PR). */
  readonly commitTimes: readonly string[];
  /**
   * How it was merged, read from the merge commit: two parents is a merge commit; one parent
   * with the last commit's author date kept is a rebase; anything else a squash. Null when
   * GitHub gives no merge commit.
   */
  readonly mergeMethod: 'merge' | 'squash' | 'rebase' | null;
}

/** What `PR_CHECKS_QUERY` returns for one merged PR's last commit, flattened. */
export interface RawPrChecks {
  readonly prUrl: string;
  /** `StatusState` of the last commit's checks (SUCCESS, FAILURE, ...), null with no checks. */
  readonly checkState: string | null;
  /** Check run attempts on the last commit, and checks that failed and then passed there. */
  readonly checkRuns: number;
  readonly flakyRuns: number;
}

/** A merged "Revert" PR's target: the PR its description says it reverts. */
export interface RevertTarget {
  readonly repo: string;
  readonly number: number;
}

/** "Reverts owner/repo#12" or "Reverts #12" (GitHub's revert button), in a revert PR's body. */
const REVERTS = /\bReverts\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)/gi;

/** The PRs a revert PR's description names, resolved against the revert PR's repository. */
export function revertTargets(body: string, repo: string): RevertTarget[] {
  return [...body.matchAll(REVERTS)].map((m) => ({
    repo: m[1] ?? repo,
    number: Number(m[2]),
  }));
}

/** Inline comments across the viewer's counted reviews, and approvals with none. */
export interface ReviewDepth {
  readonly reviewComments: number;
  readonly bareApprovals: number;
}

export interface ExtendedInput {
  readonly period: Period;
  /** The period's contribution calendar: `afterHoursByDay` uses the same dates. */
  readonly calendar: readonly CalendarDay[];
  /** Time zone of the hour-of-day numbers, minutes east of UTC. */
  readonly utcOffsetMinutes: number;
  /** `submittedAt` of the viewer's counted reviews (`countedReviews`). */
  readonly reviewTimes: readonly string[];
  /** The viewer's merged PRs in scope (the same list as the rest of the period's stats). */
  readonly merged: readonly PullRequestSummary[];
  /** Details per merged PR; undefined when the scan did not fetch them. */
  readonly details: readonly RawPrDetail[] | undefined;
  /** Check results per merged PR; undefined when not fetched (or the token may not read them). */
  readonly checks: readonly RawPrChecks[] | undefined;
  /** Undefined when the scan did not fetch review comments (reviews out of scope). */
  readonly reviewDepth: ReviewDepth | undefined;
  /** PRs that merged "Revert" PRs point at; undefined when the search did not run. */
  readonly reverts: readonly RevertTarget[] | undefined;
  /** Comments the viewer wrote on other people's PRs in the period; undefined when not fetched. */
  readonly commentsGiven: number | undefined;
  readonly viewerLogin: string;
}

/** The groups that come with the PR details pass. */
export const FROM_DETAILS: readonly ExtendedGroup[] = [
  'prs',
  'commitTimes',
  'reviewRounds',
  'mergeMethods',
];

/** The groups that come with the checks pass. */
export const FROM_CHECKS: readonly ExtendedGroup[] = ['checks', 'flaky'];

/** Under this many changed lines a PR counts as small (PR health). */
const SMALL_PR_LINES = 400;
/** A description of at least this many non-empty lines counts as described. */
const DESCRIBED_LINES = 2;

const PASSED = new Set(['SUCCESS']);
const FAILED = new Set(['FAILURE', 'ERROR']);

function hours(from: string, to: string): number | null {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms / 3_600_000 : null;
}

function medianTenths(values: readonly number[]): number | null {
  const m = median(values);
  return m === null ? null : Math.round(m * 10) / 10;
}

function same(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

/** Submitted reviews by people other than the author, oldest first, bots left out. */
function humanReviews(detail: RawPrDetail, login: string): (RawDetailReview & { at: string })[] {
  return detail.reviews
    .flatMap((r) =>
      r.submittedAt === null ||
      r.bot ||
      r.author === null ||
      isBot(r.author) ||
      same(r.author, login)
        ? []
        : [{ ...r, at: r.submittedAt }],
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

interface PrFacts {
  readonly pr: PullRequestSummary;
  readonly detail: RawPrDetail;
  /** `StatusState` of the last commit's checks, '' with none or not fetched. */
  readonly checkState: string;
  readonly reviews: readonly (RawDetailReview & { at: string })[];
  /** The last approval by someone else before the merge, ISO timestamp. */
  readonly lastApproval: string | null;
}

function factsOf(
  pr: PullRequestSummary,
  detail: RawPrDetail,
  checks: RawPrChecks | undefined,
  login: string,
): PrFacts {
  const reviews = humanReviews(detail, login);
  const mergedAt = pr.mergedAt === null ? Number.POSITIVE_INFINITY : Date.parse(pr.mergedAt);
  const approvals = reviews.filter((r) => r.state === 'APPROVED' && Date.parse(r.at) <= mergedAt);
  return {
    pr,
    detail,
    checkState: checks?.checkState ?? '',
    reviews,
    lastApproval: approvals.at(-1)?.at ?? null,
  };
}

function timeline(facts: readonly PrFacts[]): PrTimeline {
  const wait: number[] = [];
  const review: number[] = [];
  const merge: number[] = [];
  for (const f of facts) {
    const first = f.reviews[0]?.at ?? null;
    const start = f.detail.readyAt ?? f.pr.createdAt;
    if (first !== null) {
      const h = hours(start, first);
      if (h !== null) {
        wait.push(h);
      }
    }
    if (first !== null && f.lastApproval !== null) {
      const h = hours(first, f.lastApproval);
      if (h !== null) {
        review.push(h);
      }
    }
    if (f.lastApproval !== null && f.pr.mergedAt !== null) {
      const h = hours(f.lastApproval, f.pr.mergedAt);
      if (h !== null) {
        merge.push(h);
      }
    }
  }
  return {
    waitHours: medianTenths(wait),
    reviewHours: medianTenths(review),
    mergeHours: medianTenths(merge),
  };
}

/**
 * Team repositories: owned by someone else, or where someone else reviewed one of the
 * viewer's PRs. In a solo repository every merge has no approval, so those stay out.
 */
function teamRepos(facts: readonly PrFacts[], login: string): ReadonlySet<string> {
  const team = new Set<string>();
  for (const f of facts) {
    const owner = f.pr.repo.split('/')[0] ?? '';
    if (!same(owner, login) || f.reviews.length > 0) {
      team.add(f.pr.repo);
    }
  }
  return team;
}

function health(facts: readonly PrFacts[]): PrHealth {
  const countOf = (test: (f: PrFacts) => boolean): number => facts.filter(test).length;
  return {
    small: countOf((f) => f.pr.additions + f.pr.deletions < SMALL_PR_LINES),
    linkedIssue: countOf((f) => f.detail.linkedIssues > 0),
    described: countOf((f) => f.detail.descriptionLines >= DESCRIBED_LINES),
    reviewed: countOf((f) => f.reviews.length > 0),
    checksPassed: countOf((f) => PASSED.has(f.checkState)),
    noForcePush: countOf((f) => f.detail.forcePushes === 0),
  };
}

const EMPTY_HEALTH: PrHealth = {
  small: 0,
  linkedIssue: 0,
  described: 0,
  reviewed: 0,
  checksPassed: 0,
  noForcePush: 0,
};

/**
 * Review rounds of one reviewed PR: 1, plus 1 for every "changes requested" that someone
 * reviewed again later (changes requested, push, re-review).
 */
function rounds(reviews: readonly (RawDetailReview & { at: string })[]): number {
  let n = 1;
  reviews.forEach((r, i) => {
    if (r.state === 'CHANGES_REQUESTED' && i < reviews.length - 1) {
      n += 1;
    }
  });
  return n;
}

/** Working hours for "after hours": 09:00 to 18:00 local, Monday to Friday. */
const WORK_START = 9;
const WORK_END = 18;

interface LocalTime {
  /** YYYY-MM-DD in the local time zone. */
  readonly date: string;
  /** 0 = Monday. */
  readonly weekday: number;
  readonly hour: number;
  readonly ms: number;
}

function localTime(iso: string, offsetMinutes: number): LocalTime | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return null;
  }
  const local = new Date(ms + offsetMinutes * 60_000);
  return {
    date: local.toISOString().slice(0, 10),
    weekday: (local.getUTCDay() + 6) % 7,
    hour: local.getUTCHours(),
    ms,
  };
}

function afterHours(t: LocalTime): boolean {
  return t.weekday >= 5 || t.hour < WORK_START || t.hour >= WORK_END;
}

/**
 * Punch card, after hours per day and the daily span, from every timed event of the period:
 * the viewer's commits on their merged PRs, their counted reviews, and their PR opens and
 * merges. Commits pushed straight to a branch, outside any PR, are not seen.
 */
function timeStats(
  input: ExtendedInput,
  details: readonly RawPrDetail[],
): Pick<ExtendedStats, 'punchCard' | 'afterHoursByDay' | 'medianActiveSpanHours'> {
  const offset = input.utcOffsetMinutes;
  const inUrls = new Set(input.merged.map((pr) => pr.url));
  const stamps = [
    ...details.filter((d) => inUrls.has(d.prUrl)).flatMap((d) => d.commitTimes),
    ...input.reviewTimes,
    ...input.merged.flatMap((pr) =>
      pr.mergedAt === null ? [pr.createdAt] : [pr.createdAt, pr.mergedAt],
    ),
  ];
  const punch = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  const after = new Map<string, number>();
  const days = new Map<string, { first: number; last: number; n: number }>();
  for (const iso of stamps) {
    const t = localTime(iso, offset);
    if (t === null || t.date < input.period.from || t.date > input.period.to) {
      continue;
    }
    const row = punch[t.weekday];
    if (row !== undefined) {
      row[t.hour] = (row[t.hour] ?? 0) + 1;
    }
    if (afterHours(t)) {
      after.set(t.date, (after.get(t.date) ?? 0) + 1);
    }
    const day = days.get(t.date);
    days.set(
      t.date,
      day === undefined
        ? { first: t.ms, last: t.ms, n: 1 }
        : { first: Math.min(day.first, t.ms), last: Math.max(day.last, t.ms), n: day.n + 1 },
    );
  }
  // A day with one event has no span; it would only pull the median to zero.
  const spans = [...days.values()]
    .filter((d) => d.n > 1)
    .map((d) => (d.last - d.first) / 3_600_000);
  return {
    punchCard: punch,
    afterHoursByDay: input.calendar.map((d) => ({ date: d.date, count: after.get(d.date) ?? 0 })),
    medianActiveSpanHours: medianTenths(spans),
  };
}

/** The viewer's merged PRs that a revert points at, each counted once. */
function reverted(merged: readonly PullRequestSummary[], targets: readonly RevertTarget[]): number {
  const hit = new Set(targets.map((t) => `${t.repo.toLowerCase()}#${String(t.number)}`));
  return merged.filter((pr) => hit.has(`${pr.repo.toLowerCase()}#${String(pr.number)}`)).length;
}

/** The extended numbers, or null when the scan fetched none of them. */
export function extendedStats(input: ExtendedInput): ExtendedStats | null {
  const { details, checks, reviewDepth, viewerLogin } = input;
  if (
    details === undefined &&
    checks === undefined &&
    reviewDepth === undefined &&
    input.reverts === undefined &&
    input.commentsGiven === undefined
  ) {
    return null;
  }
  const missing: ExtendedGroup[] = [];
  if (details === undefined) {
    missing.push(...FROM_DETAILS);
  }
  if (checks === undefined) {
    missing.push(...FROM_CHECKS);
  }
  if (input.reverts === undefined) {
    missing.push('reverts');
  }
  if (input.commentsGiven === undefined) {
    missing.push('commentsGiven');
  }
  if (reviewDepth === undefined) {
    missing.push('reviews');
  }
  const byUrl = new Map((details ?? []).map((d) => [d.prUrl, d]));
  const checksByUrl = new Map((checks ?? []).map((c) => [c.prUrl, c]));
  const facts = input.merged.flatMap((pr) => {
    const detail = byUrl.get(pr.url);
    return detail === undefined ? [] : [factsOf(pr, detail, checksByUrl.get(pr.url), viewerLogin)];
  });
  const checked = [...checksByUrl.values()].filter((c) =>
    input.merged.some((pr) => pr.url === c.prUrl),
  );
  const team = teamRepos(facts, viewerLogin);
  const teamFacts = facts.filter((f) => team.has(f.pr.repo));
  const drafts = facts.filter((f) => f.detail.wasDraft);
  const draftHours = drafts.flatMap((f) => {
    const h = f.detail.readyAt === null ? null : hours(f.pr.createdAt, f.detail.readyAt);
    return h === null ? [] : [h];
  });
  const states = checked.map((c) => c.checkState ?? '');
  return {
    missing,
    ...(details === undefined
      ? {
          // Placeholders for the groups in `missing`: widgets never read them.
          punchCard: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)),
          afterHoursByDay: [],
          medianActiveSpanHours: null,
        }
      : timeStats(input, details)),
    medianReviewRounds: median(
      facts.filter((f) => f.reviews.length > 0).map((f) => rounds(f.reviews)),
    ),
    mergeMethods: {
      squash: facts.filter((f) => f.detail.mergeMethod === 'squash').length,
      merge: facts.filter((f) => f.detail.mergeMethod === 'merge').length,
      rebase: facts.filter((f) => f.detail.mergeMethod === 'rebase').length,
    },
    reverted: reverted(input.merged, input.reverts ?? []),
    checkRuns: checked.reduce((sum, c) => sum + c.checkRuns, 0),
    flakyRuns: checked.reduce((sum, c) => sum + c.flakyRuns, 0),
    commentsGiven: input.commentsGiven ?? 0,
    // Fetched groups.
    prTimeline: timeline(facts),
    draftsMerged: drafts.length,
    medianDraftHours: medianTenths(draftHours),
    teamMerged: teamFacts.length,
    approvedMerged: teamFacts.filter((f) => f.lastApproval !== null).length,
    checks: {
      passed: states.filter((s) => PASSED.has(s)).length,
      failed: states.filter((s) => FAILED.has(s)).length,
      none: states.filter((s) => !PASSED.has(s) && !FAILED.has(s)).length,
    },
    commentsReceived: facts.reduce((sum, f) => sum + f.detail.comments + f.detail.threads, 0),
    reviewComments: reviewDepth?.reviewComments ?? 0,
    bareApprovals: reviewDepth?.bareApprovals ?? 0,
    threads: facts.reduce((sum, f) => sum + f.detail.threads, 0),
    threadsResolved: facts.reduce((sum, f) => sum + f.detail.threadsResolved, 0),
    health: details === undefined ? EMPTY_HEALTH : health(facts),
  };
}
