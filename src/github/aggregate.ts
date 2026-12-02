import { addDays, monthsIn } from './period.ts';

import type {
  CalendarDay,
  LanguageShare,
  MonthBucket,
  People,
  PersonCount,
  Period,
  PeriodStats,
  PullRequestSummary,
  RepoStats,
  ReviewOutcomes,
  Totals,
} from './types.ts';

/** Repository metadata seen on any fetched node. */
export interface RawRepoMeta {
  readonly nameWithOwner: string;
  readonly primaryLanguage: string | null;
  readonly isPrivate: boolean;
}

/** Commits on one day in one repository (from commitContributionsByRepository). */
export interface RawCommitDay {
  readonly repo: string;
  /** YYYY-MM-DD */
  readonly date: string;
  readonly count: number;
}

/** Search `issueCount`s for one month (one repository chunk; chunks are summed). */
export interface RawMonthCounts {
  /** YYYY-MM */
  readonly month: string;
  readonly prsMerged: number;
  readonly prsOpened: number;
  readonly reviews: number;
  readonly issuesClosed: number;
  /** The viewer's PRs closed without merging. */
  readonly prsClosedUnmerged: number;
}

/**
 * One review submitted by the viewer (from contributionsCollection
 * .pullRequestReviewContributions). One entry per review event, so a PR the
 * viewer reviewed three times appears three times.
 */
export interface RawReviewEvent {
  /** URL of the reviewed PR, used to find the viewer's first review per PR. */
  readonly prUrl: string;
  readonly repo: string;
  /** PullRequestReviewState: APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING. */
  readonly state: string;
  /** ISO timestamp. */
  readonly submittedAt: string;
  /** ISO timestamp the reviewed PR was opened. */
  readonly prCreatedAt: string;
  /** Login of the PR author, null for deleted accounts. */
  readonly prAuthor: string | null;
  /** The PR author's avatar URL, when fetched. */
  readonly prAuthorAvatar?: string | null;
  /** Inline comments in this review, when fetched (reviewed-PR search only). */
  readonly comments?: number;
}

/** A review on one of the viewer's PRs, as fetched with the PR node. */
export interface RawPrReview {
  /** ISO timestamp, null for pending reviews. */
  readonly submittedAt: string | null;
  /** Reviewer login, null for deleted accounts. */
  readonly author: string | null;
}

/** Who reviewed one of the viewer's merged PRs (from the same PR node). */
export interface RawPrReviewers {
  readonly prUrl: string;
  /** Reviewer logins, one per review (repeats and the viewer included; aggregation filters). */
  readonly reviewers: readonly (string | null)[];
  /** Reviewer avatar URLs, when fetched. */
  readonly avatars?: readonly { readonly login: string; readonly url: string }[];
}

/** Everything fetched for one period, before aggregation. */
export interface RawPeriodData {
  readonly period: Period;
  /** The scanned user's login, to exclude self-reviews. */
  readonly viewerLogin: string;
  /** nameWithOwner of every repository in scope. */
  readonly scopeRepos: readonly string[];
  readonly calendar: readonly CalendarDay[];
  readonly commitDays: readonly RawCommitDay[];
  readonly mergedPRs: readonly PullRequestSummary[];
  readonly monthCounts: readonly RawMonthCounts[];
  /** One entry per reviewed PR, the repository it belongs to. */
  readonly reviewedRepos: readonly string[];
  /** One entry per closed issue, the repository it belongs to. */
  readonly closedIssueRepos: readonly string[];
  readonly reviewEvents: readonly RawReviewEvent[];
  readonly repoMeta: readonly RawRepoMeta[];
  /** Reviewers per merged PR, keyed by PR URL. */
  readonly prReviewers: readonly RawPrReviewers[];
  /** Time zone for hour-of-day stats, minutes east of UTC. */
  readonly utcOffsetMinutes: number;
}

const BIGGEST_PR_LIMIT = 10;

function increment(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

function inPeriod(date: string, period: Period): boolean {
  return date >= period.from && date <= period.to;
}

/** Calendar days inside the period, deduplicated by date and sorted. */
export function normalizeCalendar(days: readonly CalendarDay[], period: Period): CalendarDay[] {
  const byDate = new Map<string, number>();
  for (const day of days) {
    if (inPeriod(day.date, period)) {
      byDate.set(day.date, Math.max(byDate.get(day.date) ?? 0, day.count));
    }
  }
  return [...byDate.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function countActiveDays(calendar: readonly CalendarDay[]): number {
  return calendar.filter((d) => d.count > 0).length;
}

/** Longest run of consecutive calendar dates with at least one contribution. */
export function longestStreak(calendar: readonly CalendarDay[]): number {
  const active = calendar
    .filter((d) => d.count > 0)
    .map((d) => d.date)
    .sort();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const date of active) {
    if (prev !== null && date === prev) {
      continue;
    }
    run = prev !== null && addDays(prev, 1) === date ? run + 1 : 1;
    best = Math.max(best, run);
    prev = date;
  }
  return best;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) {
    return hi;
  }
  return ((sorted[mid - 1] ?? hi) + hi) / 2;
}

/** Median rounded to one decimal (for hours), null when empty. */
function medianTenths(values: readonly number[]): number | null {
  const m = median(values);
  return m === null ? null : Math.round(m * 10) / 10;
}

/** Median rounded to an integer (for sizes and counts), null when empty. */
function medianWhole(values: readonly number[]): number | null {
  const m = median(values);
  return m === null ? null : Math.round(m);
}

/** Hours from `from` to `to` (ISO timestamps), null when unparseable or negative. */
function hoursBetween(from: string, to: string): number | null {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms / 3_600_000 : null;
}

function sameLogin(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

/** Median hours from creation to merge, rounded to one decimal. */
export function medianHoursToMerge(prs: readonly PullRequestSummary[]): number | null {
  const hours: number[] = [];
  for (const pr of prs) {
    if (pr.mergedAt !== null) {
      const h = hoursBetween(pr.createdAt, pr.mergedAt);
      if (h !== null) {
        hours.push(h);
      }
    }
  }
  return medianTenths(hours);
}

/**
 * Hours from opening a PR to the earliest submitted review by anyone other
 * than its author (case-insensitive login match), rounded to one decimal.
 * Null when nobody else reviewed it.
 */
export function hoursToFirstReview(
  createdAt: string,
  reviews: readonly RawPrReview[],
  authorLogin: string,
): number | null {
  let first: string | null = null;
  for (const review of reviews) {
    if (
      review.submittedAt !== null &&
      !sameLogin(review.author, authorLogin) &&
      (first === null || Date.parse(review.submittedAt) < Date.parse(first))
    ) {
      first = review.submittedAt;
    }
  }
  const h = first === null ? null : hoursBetween(createdAt, first);
  return h === null ? null : Math.round(h * 10) / 10;
}

/** Median of the non-null `hoursToFirstReview` values, one decimal. */
export function medianHoursToFirstReview(prs: readonly PullRequestSummary[]): number | null {
  return medianTenths(
    prs.map((pr) => pr.hoursToFirstReview).filter((h): h is number => h !== null),
  );
}

export interface ReviewStats {
  readonly outcomes: ReviewOutcomes;
  readonly medianResponseHours: number | null;
  /** Counted review events by local hour, 24 buckets. */
  readonly hours: readonly number[];
  /** Authors of the reviewed PRs, distinct PRs each, top first. */
  readonly reviewedFor: readonly PersonCount[];
}

/** People shown per list in `People`. */
export const PEOPLE_LIMIT = 10;

/** GitHub App and bot accounts ("renovate[bot]", "dependabot"). */
export function isBot(login: string): boolean {
  const l = login.toLowerCase();
  return l.endsWith('[bot]') || l === 'dependabot' || l.endsWith('-bot');
}

/** Hour of day (0–23) of an ISO timestamp, `offsetMinutes` east of UTC. */
export function localHour(iso: string, offsetMinutes: number): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return 0;
  }
  return new Date(ms + offsetMinutes * 60_000).getUTCHours();
}

/** Distinct PRs per person, bots and the viewer left out, top `limit` by count then login. */
function topPeople(
  pairs: Iterable<readonly [string, string | null]>,
  viewerLogin: string,
  avatars: ReadonlyMap<string, string> = new Map(),
  limit = PEOPLE_LIMIT,
): PersonCount[] {
  const prsBy = new Map<string, { login: string; prs: Set<string> }>();
  for (const [pr, login] of pairs) {
    if (login === null || login === '' || sameLogin(login, viewerLogin) || isBot(login)) {
      continue;
    }
    const key = login.toLowerCase();
    const entry = prsBy.get(key) ?? { login, prs: new Set<string>() };
    entry.prs.add(pr);
    prsBy.set(key, entry);
  }
  return [...prsBy.values()]
    .map((e) => ({
      login: e.login,
      count: e.prs.size,
      avatarUrl: avatars.get(e.login.toLowerCase()) ?? '',
    }))
    .sort((a, b) => (b.count === a.count ? a.login.localeCompare(b.login) : b.count - a.count))
    .slice(0, limit);
}

/**
 * Review outcomes and response time from the viewer's review events. Keeps
 * events in scope, submitted inside the period (UTC date) and on someone
 * else's PR. Outcomes count every APPROVED / CHANGES_REQUESTED / COMMENTED
 * event; DISMISSED and PENDING are ignored. Response time takes, per distinct
 * PR, the viewer's first counted review and measures hours since the PR was
 * opened; the median is rounded to one decimal.
 */
export function reviewStats(
  events: readonly RawReviewEvent[],
  scope: ReadonlySet<string>,
  period: Period,
  viewerLogin: string,
  utcOffsetMinutes = 0,
): ReviewStats {
  const outcomes = { approved: 0, changesRequested: 0, commented: 0 };
  const hours = Array.from({ length: 24 }, () => 0);
  const authors: (readonly [string, string | null])[] = [];
  const avatars = new Map<string, string>();
  const firstByPr = new Map<string, RawReviewEvent>();
  const seen = new Set<string>();
  for (const event of events) {
    const key = `${event.prUrl}@${event.submittedAt}`;
    if (
      seen.has(key) ||
      !scope.has(event.repo) ||
      sameLogin(event.prAuthor, viewerLogin) ||
      !inPeriod(event.submittedAt.slice(0, 10), period)
    ) {
      continue;
    }
    seen.add(key);
    switch (event.state) {
      case 'APPROVED':
        outcomes.approved += 1;
        break;
      case 'CHANGES_REQUESTED':
        outcomes.changesRequested += 1;
        break;
      case 'COMMENTED':
        outcomes.commented += 1;
        break;
      default:
        continue;
    }
    const hour = localHour(event.submittedAt, utcOffsetMinutes);
    hours[hour] = (hours[hour] ?? 0) + 1;
    authors.push([event.prUrl, event.prAuthor]);
    if (event.prAuthor !== null && typeof event.prAuthorAvatar === 'string') {
      avatars.set(event.prAuthor.toLowerCase(), event.prAuthorAvatar);
    }
    const prev = firstByPr.get(event.prUrl);
    if (prev === undefined || Date.parse(event.submittedAt) < Date.parse(prev.submittedAt)) {
      firstByPr.set(event.prUrl, event);
    }
  }
  const responses: number[] = [];
  for (const event of firstByPr.values()) {
    const h = hoursBetween(event.prCreatedAt, event.submittedAt);
    if (h !== null) {
      responses.push(h);
    }
  }
  return {
    outcomes,
    medianResponseHours: medianTenths(responses),
    hours,
    reviewedFor: topPeople(authors, viewerLogin, avatars),
  };
}

export function biggestPRs(
  prs: readonly PullRequestSummary[],
  limit = BIGGEST_PR_LIMIT,
): PullRequestSummary[] {
  return prs
    .filter((pr) => pr.mergedAt !== null)
    .sort((a, b) => {
      const diff = b.additions + b.deletions - (a.additions + a.deletions);
      if (diff !== 0) {
        return diff;
      }
      return (b.mergedAt ?? '').localeCompare(a.mergedAt ?? '');
    })
    .slice(0, limit);
}

/**
 * Primary-language shares weighted by merged PRs per repository. When nothing
 * was merged, commits are used as the weight so the chart is not empty.
 */
export function languageShares(repos: readonly RepoStats[]): LanguageShare[] {
  const byPrs = new Map<string, number>();
  const byCommits = new Map<string, number>();
  for (const repo of repos) {
    if (repo.primaryLanguage !== null) {
      if (repo.prsMerged > 0) {
        increment(byPrs, repo.primaryLanguage, repo.prsMerged);
      }
      if (repo.commits > 0) {
        increment(byCommits, repo.primaryLanguage, repo.commits);
      }
    }
  }
  const source = byPrs.size > 0 ? byPrs : byCommits;
  return [...source.entries()]
    .map(([name, weight]) => ({ name, weight }))
    .sort((a, b) => (b.weight === a.weight ? a.name.localeCompare(b.name) : b.weight - a.weight));
}

/** Dedupe merged PRs by URL, keep only those in scope and merged inside the period. */
const COUNTED_REVIEWS = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']);

/**
 * The viewer's counted reviews: in scope, in the period, on other people's PRs, approved,
 * changes requested or commented, one per review event (the same as `reviewOutcomes`).
 */
export function countedReviews(
  events: readonly RawReviewEvent[],
  scope: ReadonlySet<string>,
  period: Period,
  viewerLogin: string,
): RawReviewEvent[] {
  const out: RawReviewEvent[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    const key = `${event.prUrl}@${event.submittedAt}`;
    if (
      seen.has(key) ||
      !scope.has(event.repo) ||
      sameLogin(event.prAuthor, viewerLogin) ||
      !inPeriod(event.submittedAt.slice(0, 10), period) ||
      !COUNTED_REVIEWS.has(event.state)
    ) {
      continue;
    }
    seen.add(key);
    out.push(event);
  }
  return out;
}

/**
 * Inline comments across the viewer's counted reviews, and approvals with none. Events without a
 * comment count (from the contribution collection) take the count of the same review from the
 * reviewed-PR search; still unknown counts as 0.
 */
export function reviewDepth(
  events: readonly RawReviewEvent[],
  scope: ReadonlySet<string>,
  period: Period,
  viewerLogin: string,
): { readonly reviewComments: number; readonly bareApprovals: number } {
  const comments = new Map<string, number>();
  for (const event of events) {
    if (event.comments !== undefined) {
      const key = `${event.prUrl}@${event.submittedAt}`;
      comments.set(key, Math.max(comments.get(key) ?? 0, event.comments));
    }
  }
  let reviewComments = 0;
  let bareApprovals = 0;
  for (const event of countedReviews(events, scope, period, viewerLogin)) {
    const n = comments.get(`${event.prUrl}@${event.submittedAt}`) ?? 0;
    reviewComments += n;
    if (event.state === 'APPROVED' && n === 0) {
      bareApprovals += 1;
    }
  }
  return { reviewComments, bareApprovals };
}

/** The viewer's merged PRs inside the scope. */
export function scopedMergedPRs(
  raw: RawPeriodData,
  scope: ReadonlySet<string>,
): PullRequestSummary[] {
  const byUrl = new Map<string, PullRequestSummary>();
  for (const pr of raw.mergedPRs) {
    if (
      scope.has(pr.repo) &&
      pr.mergedAt !== null &&
      inPeriod(pr.mergedAt.slice(0, 10), raw.period)
    ) {
      byUrl.set(pr.url, pr);
    }
  }
  return [...byUrl.values()];
}

function buildMonths(raw: RawPeriodData, scope: ReadonlySet<string>): MonthBucket[] {
  const months = monthsIn(raw.period);
  const counts = new Map<string, { -readonly [K in keyof RawMonthCounts]: RawMonthCounts[K] }>();
  for (const month of months) {
    counts.set(month, {
      month,
      prsMerged: 0,
      prsOpened: 0,
      reviews: 0,
      issuesClosed: 0,
      prsClosedUnmerged: 0,
    });
  }
  for (const c of raw.monthCounts) {
    const bucket = counts.get(c.month);
    if (bucket !== undefined) {
      bucket.prsMerged += c.prsMerged;
      bucket.prsOpened += c.prsOpened;
      bucket.reviews += c.reviews;
      bucket.issuesClosed += c.issuesClosed;
      bucket.prsClosedUnmerged += c.prsClosedUnmerged;
    }
  }
  const commits = new Map<string, number>();
  for (const day of raw.commitDays) {
    if (scope.has(day.repo) && inPeriod(day.date, raw.period)) {
      increment(commits, day.date.slice(0, 7), day.count);
    }
  }
  return months.map((month) => {
    const c = counts.get(month);
    return {
      month,
      prsMerged: c?.prsMerged ?? 0,
      prsOpened: c?.prsOpened ?? 0,
      reviews: c?.reviews ?? 0,
      issuesClosed: c?.issuesClosed ?? 0,
      commits: commits.get(month) ?? 0,
    };
  });
}

function buildRepos(
  raw: RawPeriodData,
  scope: ReadonlySet<string>,
  merged: readonly PullRequestSummary[],
): RepoStats[] {
  const meta = new Map<string, RawRepoMeta>();
  for (const m of raw.repoMeta) {
    const prev = meta.get(m.nameWithOwner);
    meta.set(m.nameWithOwner, {
      nameWithOwner: m.nameWithOwner,
      primaryLanguage: m.primaryLanguage ?? prev?.primaryLanguage ?? null,
      isPrivate: m.isPrivate || (prev?.isPrivate ?? false),
    });
  }

  const prs = new Map<string, number>();
  const additions = new Map<string, number>();
  const deletions = new Map<string, number>();
  for (const pr of merged) {
    increment(prs, pr.repo);
    increment(additions, pr.repo, pr.additions);
    increment(deletions, pr.repo, pr.deletions);
  }
  const commits = new Map<string, number>();
  for (const day of raw.commitDays) {
    if (scope.has(day.repo) && inPeriod(day.date, raw.period)) {
      increment(commits, day.repo, day.count);
    }
  }
  const reviews = new Map<string, number>();
  for (const repo of raw.reviewedRepos) {
    if (scope.has(repo)) {
      increment(reviews, repo);
    }
  }
  const issues = new Map<string, number>();
  for (const repo of raw.closedIssueRepos) {
    if (scope.has(repo)) {
      increment(issues, repo);
    }
  }

  const out: RepoStats[] = [];
  for (const name of scope) {
    const stats: RepoStats = {
      nameWithOwner: name,
      primaryLanguage: meta.get(name)?.primaryLanguage ?? null,
      isPrivate: meta.get(name)?.isPrivate ?? false,
      prsMerged: prs.get(name) ?? 0,
      reviews: reviews.get(name) ?? 0,
      issuesClosed: issues.get(name) ?? 0,
      commits: commits.get(name) ?? 0,
      additions: additions.get(name) ?? 0,
      deletions: deletions.get(name) ?? 0,
    };
    if (stats.prsMerged + stats.reviews + stats.issuesClosed + stats.commits > 0) {
      out.push(stats);
    }
  }
  return out.sort((a, b) => {
    const keys: readonly (keyof RepoStats & ('prsMerged' | 'commits' | 'reviews'))[] = [
      'prsMerged',
      'commits',
      'reviews',
    ];
    for (const key of keys) {
      if (a[key] !== b[key]) {
        return b[key] - a[key];
      }
    }
    return a.nameWithOwner.localeCompare(b.nameWithOwner);
  });
}

/** People who reviewed the viewer's merged PRs in scope, distinct PRs each. */
export function reviewedBy(
  merged: readonly PullRequestSummary[],
  reviewers: readonly RawPrReviewers[],
  viewerLogin: string,
): PersonCount[] {
  const urls = new Set(merged.map((pr) => pr.url));
  const pairs: (readonly [string, string | null])[] = [];
  const avatars = new Map<string, string>();
  for (const r of reviewers) {
    for (const a of r.avatars ?? []) {
      avatars.set(a.login.toLowerCase(), a.url);
    }
    if (urls.has(r.prUrl)) {
      for (const login of r.reviewers) {
        pairs.push([r.prUrl, login]);
      }
    }
  }
  return topPeople(pairs, viewerLogin, avatars);
}

/** Closed-unmerged PR counts summed over the months of the period. */
function closedUnmerged(raw: RawPeriodData): number {
  const months = new Set(monthsIn(raw.period));
  return sum(
    raw.monthCounts.filter((c) => months.has(c.month)),
    (c) => c.prsClosedUnmerged,
  );
}

function sum<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((acc, item) => acc + pick(item), 0);
}

/**
 * Turns raw fetched data into the report contract. Month buckets use search
 * `issueCount`s (exact, uncapped); per-repo counts and diff stats come from the
 * fetched nodes (capped at 1000 per search by GitHub). Totals for PRs, reviews
 * and issues follow the month buckets (closed-unmerged PRs too, though they
 * have no bucket field); commits (scoped commit days, so months
 * and repositories agree), additions and deletions follow the repositories.
 */
export function aggregatePeriod(raw: RawPeriodData): PeriodStats {
  const scope = new Set(raw.scopeRepos);
  const calendar = normalizeCalendar(raw.calendar, raw.period);
  const merged = scopedMergedPRs(raw, scope);
  const months = buildMonths(raw, scope);
  const repos = buildRepos(raw, scope, merged);
  const review = reviewStats(
    raw.reviewEvents,
    scope,
    raw.period,
    raw.viewerLogin,
    raw.utcOffsetMinutes,
  );
  const people: People = {
    reviewedFor: review.reviewedFor,
    reviewedBy: reviewedBy(merged, raw.prReviewers, raw.viewerLogin),
  };

  const totals: Totals = {
    prsMerged: sum(months, (m) => m.prsMerged),
    prsOpened: sum(months, (m) => m.prsOpened),
    reviews: sum(months, (m) => m.reviews),
    issuesClosed: sum(months, (m) => m.issuesClosed),
    commits: sum(repos, (r) => r.commits),
    additions: sum(repos, (r) => r.additions),
    deletions: sum(repos, (r) => r.deletions),
    activeDays: countActiveDays(calendar),
    longestStreak: longestStreak(calendar),
    reposTouched: repos.length,
    prsClosedUnmerged: closedUnmerged(raw),
  };

  return {
    period: raw.period,
    totals,
    months,
    repos,
    calendar,
    biggestPRs: biggestPRs(merged),
    medianHoursToMerge: medianHoursToMerge(merged),
    medianHoursToFirstReview: medianHoursToFirstReview(merged),
    medianReviewResponseHours: review.medianResponseHours,
    medianPrSize: medianWhole(merged.map((pr) => pr.additions + pr.deletions)),
    medianPrFiles: medianWhole(merged.map((pr) => pr.changedFiles)),
    medianCommitsPerPr: medianWhole(merged.map((pr) => pr.commits)),
    reviewOutcomes: review.outcomes,
    languages: languageShares(repos),
    reviewHours: review.hours,
    utcOffsetMinutes: raw.utcOffsetMinutes,
    people,
    // The extended scan (docs/PAID.md steps 2–3) is not fetched yet.
    extended: null,
  };
}
