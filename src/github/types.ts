/**
 * Data contract between the GitHub data layer and the UI. Everything here is
 * plain JSON so a scan can be cached, exported, or rendered on the home page
 * from a fixture.
 */

/** Inclusive ISO calendar dates, YYYY-MM-DD. */
export interface Period {
  readonly from: string;
  readonly to: string;
}

export interface Viewer {
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string;
  readonly createdAt: string;
  readonly bio: string | null;
  readonly company: string | null;
  readonly location: string | null;
  readonly websiteUrl: string | null;
  readonly followers: number;
  readonly following: number;
  /** LinkedIn handle or URL text, when the profile lists one. */
  readonly linkedin: string | null;
}

export interface OrgRef {
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string;
}

export interface RepoRef {
  readonly nameWithOwner: string;
  readonly name: string;
  readonly owner: string;
  readonly ownerType: 'user' | 'org';
  readonly isPrivate: boolean;
  readonly isFork: boolean;
  readonly isArchived: boolean;
  readonly primaryLanguage: string | null;
  readonly stargazerCount: number;
  readonly url: string;
  readonly pushedAt: string | null;
}

export interface ScanScope {
  /** nameWithOwner of every repository to include. */
  readonly repos: readonly string[];
  readonly includeReviews: boolean;
  readonly includeIssues: boolean;
  /** Fetch the equal-length period before `period` for deltas. */
  readonly comparePrevious: boolean;
}

export interface MonthBucket {
  /** YYYY-MM */
  readonly month: string;
  readonly prsMerged: number;
  readonly prsOpened: number;
  readonly reviews: number;
  readonly issuesClosed: number;
  readonly commits: number;
}

export interface RepoStats {
  readonly nameWithOwner: string;
  readonly primaryLanguage: string | null;
  readonly isPrivate: boolean;
  readonly prsMerged: number;
  readonly reviews: number;
  readonly issuesClosed: number;
  readonly commits: number;
  readonly additions: number;
  readonly deletions: number;
}

export interface PullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly repo: string;
  readonly createdAt: string;
  readonly mergedAt: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  /** Commits on the PR at merge time. */
  readonly commits: number;
  /**
   * Hours from opening the PR to the first review by someone other than the
   * author, null when nobody reviewed it (or the data was not fetched).
   */
  readonly hoursToFirstReview: number | null;
}

/** How the viewer's own reviews were concluded, counted per review event. */
export interface ReviewOutcomes {
  readonly approved: number;
  readonly changesRequested: number;
  readonly commented: number;
}

export interface CalendarDay {
  /** YYYY-MM-DD */
  readonly date: string;
  readonly count: number;
}

export interface LanguageShare {
  readonly name: string;
  /** Repositories (in scope) whose primary language this is, weighted by PRs merged. */
  readonly weight: number;
}

export interface Totals {
  readonly prsMerged: number;
  readonly prsOpened: number;
  readonly reviews: number;
  readonly issuesClosed: number;
  readonly commits: number;
  readonly additions: number;
  readonly deletions: number;
  readonly activeDays: number;
  readonly longestStreak: number;
  readonly reposTouched: number;
  /** PRs by the viewer closed without merging inside the period. */
  readonly prsClosedUnmerged: number;
}

/** Another person and how many PRs connect them to the viewer. */
export interface PersonCount {
  readonly login: string;
  /** Distinct PRs. */
  readonly count: number;
  /** GitHub avatar URL, '' when not fetched (the graph then shows initials). */
  readonly avatarUrl: string;
}

/** Who the viewer works with through reviews, top first, bots and the viewer left out. */
export interface People {
  /** Authors of the PRs the viewer reviewed, by distinct PRs reviewed. */
  readonly reviewedFor: readonly PersonCount[];
  /** People who reviewed the viewer's merged PRs, by distinct PRs reviewed. */
  readonly reviewedBy: readonly PersonCount[];
}

/** Medians, hours, of the three stretches of a merged PR's life. */
export interface PrTimeline {
  /** Opened (or ready for review) → first review by someone else. */
  readonly waitHours: number | null;
  /** First review → last approval. */
  readonly reviewHours: number | null;
  /** Last approval → merged. */
  readonly mergeHours: number | null;
}

/** Merged PRs meeting each part of a healthy PR (the parts, never one made-up score). */
export interface PrHealth {
  /** Under 400 changed lines. */
  readonly small: number;
  readonly linkedIssue: number;
  /** A description of at least a couple of lines. */
  readonly described: number;
  /** Reviewed by someone else. */
  readonly reviewed: number;
  readonly checksPassed: number;
  readonly noForcePush: number;
}

/**
 * The paid tier's extra numbers (`docs/PAID.md`, steps 2 and 3). They need fields and queries
 * the scan does not run yet, so a live scan carries `null`; the sample and the dev data cases
 * fill them so the widgets can be designed first.
 */
/**
 * Groups of `ExtendedStats` fields that come from separate GitHub queries. A scan lists the
 * groups it did not fetch in `missing`; their fields then hold placeholders, never shown: each
 * widget checks its group first (`docs/PAID.md`).
 */
export const EXTENDED_GROUPS = [
  /** Merged-PR details: timeline, drafts, approvals, comments, threads, health. */
  'prs',
  /** Check results of the last commit: checks passed, and the Checks part of PR health. */
  'checks',
  /** Inline comments on the viewer's reviews, and bare approvals. */
  'reviews',
  /** Commit times: punch card, after hours, daily span. */
  'commitTimes',
  'reviewRounds',
  'mergeMethods',
  'reverts',
  /** Check runs per commit, for flaky checks. */
  'flaky',
  /** Comments the viewer wrote on other people's PRs. */
  'commentsGiven',
] as const;
export type ExtendedGroup = (typeof EXTENDED_GROUPS)[number];

export interface ExtendedStats {
  /** Groups this scan did not fetch: their fields are placeholders (see `EXTENDED_GROUPS`). */
  readonly missing: readonly ExtendedGroup[];
  /** 7 × 24 activity counts (commits, reviews, PR opens and merges), Monday first, local hours. */
  readonly punchCard: readonly (readonly number[])[];
  /**
   * After-hours events per day of the period (outside 09–18 local on weekdays, any time on
   * weekends), same dates as `calendar`.
   */
  readonly afterHoursByDay: readonly CalendarDay[];
  /** Median hours from the first to the last event of an active day. */
  readonly medianActiveSpanHours: number | null;
  readonly prTimeline: PrTimeline;
  /** Merged PRs that started as drafts, and their median hours in draft. */
  readonly draftsMerged: number;
  readonly medianDraftHours: number | null;
  /** Median review rounds (changes requested → push → re-review) per reviewed merged PR. */
  readonly medianReviewRounds: number | null;
  readonly mergeMethods: {
    readonly squash: number;
    readonly merge: number;
    readonly rebase: number;
  };
  /** The viewer's merged PRs that a later `Revert "…"` PR points at. */
  readonly reverted: number;
  /** Merged PRs in repositories with other contributors, and those approved before merging. */
  readonly teamMerged: number;
  readonly approvedMerged: number;
  /** Final check state of the merged PRs' last commit. */
  readonly checks: { readonly passed: number; readonly failed: number; readonly none: number };
  /** Check runs, and those that failed then passed on the same commit. */
  readonly checkRuns: number;
  readonly flakyRuns: number;
  /** Comments and review threads on the viewer's merged PRs, bots left out. */
  readonly commentsReceived: number;
  /** Comments the viewer wrote on other people's PRs. */
  readonly commentsGiven: number;
  /** Inline comments across the viewer's reviews, and approvals with no comment at all. */
  readonly reviewComments: number;
  readonly bareApprovals: number;
  /** Review threads on the viewer's merged PRs, and those resolved. */
  readonly threads: number;
  readonly threadsResolved: number;
  readonly health: PrHealth;
}

export interface PeriodStats {
  readonly period: Period;
  readonly totals: Totals;
  readonly months: readonly MonthBucket[];
  readonly repos: readonly RepoStats[];
  readonly calendar: readonly CalendarDay[];
  /** Up to 10 merged PRs by additions + deletions, descending. */
  readonly biggestPRs: readonly PullRequestSummary[];
  /** Median hours from PR creation to merge, null when no merged PRs. */
  readonly medianHoursToMerge: number | null;
  /** Median hours from opening one of the viewer's PRs to its first review by someone else. */
  readonly medianHoursToFirstReview: number | null;
  /** Median hours from a PR being opened to the viewer's first review on it. */
  readonly medianReviewResponseHours: number | null;
  /** Median additions + deletions of the viewer's merged PRs. */
  readonly medianPrSize: number | null;
  /** Median changed files of the viewer's merged PRs. */
  readonly medianPrFiles: number | null;
  /** Median commits per merged PR. */
  readonly medianCommitsPerPr: number | null;
  readonly reviewOutcomes: ReviewOutcomes;
  readonly languages: readonly LanguageShare[];
  /**
   * The viewer's counted reviews (the same ones as `reviewOutcomes`) by local hour of day,
   * 24 buckets, hour 0 first, in the time zone `utcOffsetMinutes`.
   */
  readonly reviewHours: readonly number[];
  /** The time zone of `reviewHours`: minutes east of UTC (the browser's at scan time). */
  readonly utcOffsetMinutes: number;
  readonly people: People;
  /** Paid-tier numbers that need the extended scan; null until it runs. */
  readonly extended: ExtendedStats | null;
}

export interface ScanResult {
  readonly viewer: Viewer;
  readonly scope: ScanScope;
  readonly current: PeriodStats;
  readonly previous: PeriodStats | null;
  /** ISO timestamp. */
  readonly fetchedAt: string;
  readonly requestCount: number;
}

export interface ScanProgress {
  /** Human-readable step, e.g. "Pull requests · 2024-03". */
  readonly step: string;
  readonly done: number;
  readonly total: number;
}

export interface RateLimit {
  readonly limit: number;
  readonly remaining: number;
  /** ISO timestamp. */
  readonly resetAt: string;
}

export interface GitHubClient {
  readonly viewer: () => Promise<Viewer>;
  readonly rateLimit: () => Promise<RateLimit>;
  readonly listOrganizations: () => Promise<readonly OrgRef[]>;
  /** Repositories the viewer contributed to inside `period` (commits, PRs, reviews, issues). */
  readonly listContributedRepos: (period: Period) => Promise<readonly RepoRef[]>;
  readonly scan: (
    scope: ScanScope,
    period: Period,
    onProgress?: (p: ScanProgress) => void,
    signal?: AbortSignal,
  ) => Promise<ScanResult>;
}
