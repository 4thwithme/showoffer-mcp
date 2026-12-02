import { graphql } from '@octokit/graphql';

import {
  aggregatePeriod,
  hoursToFirstReview,
  type RawCommitDay,
  type RawMonthCounts,
  type RawPeriodData,
  type RawPrReviewers,
  type RawRepoMeta,
  type RawReviewEvent,
  countedReviews,
  reviewDepth,
  scopedMergedPRs,
} from './aggregate.ts';
import {
  extendedStats,
  type RawPrChecks,
  type RawPrDetail,
  type RevertTarget,
  revertTargets,
} from './extended.ts';
import { addDays, addMonths, monthsIn, previousPeriod, splitPeriod } from './period.ts';
import {
  COMMENTS_GIVEN_QUERY,
  CONTRIBUTED_REPOS_QUERY,
  CONTRIBUTIONS_QUERY,
  ISSUES_PAGE_QUERY,
  MERGED_PAGE_QUERY,
  MONTH_SEARCH_QUERY,
  ORGANIZATIONS_QUERY,
  PR_CHECKS_QUERY,
  PR_DETAILS_BATCH,
  PR_DETAILS_QUERY,
  RATE_LIMIT_QUERY,
  REVIEW_CONTRIBUTIONS_PAGE_QUERY,
  REVERTS_QUERY,
  REVIEWED_PAGE_QUERY,
  VIEWER_QUERY,
  WINDOW_REPOS_QUERY,
} from './queries.ts';
import { withRetry, type RetryOptions } from './retry.ts';

import type {
  CalendarDay,
  GitHubClient,
  OrgRef,
  Period,
  PeriodStats,
  PullRequestSummary,
  RateLimit,
  RepoRef,
  ScanProgress,
  ScanResult,
  ScanScope,
  Viewer,
} from './types.ts';

export type GraphqlFn = typeof graphql;

export interface GitHubClientOptions {
  /** Transport override for tests. Defaults to `@octokit/graphql` (https://api.github.com/graphql). */
  readonly graphqlFn?: GraphqlFn;
  /** Called once before every GraphQL request, e.g. to tick a request counter. */
  readonly onRequest?: () => void;
  /**
   * Time zone for hour-of-day stats, minutes east of UTC. Defaults to the browser's offset at
   * scan time (one offset for the whole period: a DST change shifts half the year by an hour).
   */
  readonly utcOffsetMinutes?: number;
  /** Retry timing for passing failures (`retry.ts`); tests shorten it. */
  readonly retry?: RetryOptions;
}

export type TokenValidation =
  | { readonly ok: true; readonly viewer: Viewer }
  | {
      readonly ok: false;
      readonly reason: 'unauthorized' | 'network' | 'unknown';
      readonly message: string;
    };

/** Max concurrent requests during a scan. */
const CONCURRENCY = 3;
/** GitHub's search API returns at most 1000 results per query. */
const SEARCH_CAP = 1000;
/** GitHub rejects search strings over 256 characters; keep a margin. */
const MAX_SEARCH_LENGTH = 250;

/**
 * Error thrown by the client. It deliberately carries only a message, the HTTP
 * status and GraphQL error types: never the request options, which hold the
 * token in their headers.
 */
export class GitHubRequestError extends Error {
  override readonly name = 'GitHubRequestError';
  readonly status: number | null;
  readonly errorTypes: readonly string[];

  constructor(message: string, status: number | null, errorTypes: readonly string[] = []) {
    super(message);
    this.status = status;
    this.errorTypes = errorTypes;
  }
}

// ---------------------------------------------------------------------------
// Response shapes (only the fields we request)
// ---------------------------------------------------------------------------

interface PageInfo {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

interface RepoMetaNode {
  readonly nameWithOwner: string;
  readonly isPrivate: boolean;
  readonly primaryLanguage: { readonly name: string } | null;
}

interface RepoNode {
  readonly nameWithOwner: string;
  readonly name: string;
  readonly owner: { readonly __typename: string; readonly login: string };
  readonly isPrivate: boolean;
  readonly isFork: boolean;
  readonly isArchived: boolean;
  readonly primaryLanguage: { readonly name: string } | null;
  readonly stargazerCount: number;
  readonly url: string;
  readonly pushedAt: string | null;
}

interface MergedPrNode {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly createdAt: string;
  readonly mergedAt: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly commits: { readonly totalCount: number };
  readonly reviews: {
    readonly nodes: readonly ({
      readonly submittedAt: string | null;
      readonly author: { readonly login: string; readonly avatarUrl?: string } | null;
    } | null)[];
  } | null;
  readonly repository: RepoMetaNode;
}

interface RepoOnlyNode {
  readonly repository: RepoMetaNode;
}

/** A PR the viewer reviewed, with the viewer's own reviews on it. */
interface ReviewedPrNode extends RepoOnlyNode {
  readonly url?: string;
  readonly createdAt?: string;
  readonly author?: { readonly login: string; readonly avatarUrl?: string } | null;
  readonly reviews?: {
    readonly nodes: readonly ({
      readonly state: string;
      readonly submittedAt: string | null;
      readonly comments?: { readonly totalCount: number };
    } | null)[];
  };
}

/** One merged PR from `PR_DETAILS_QUERY`. */
interface PrDetailNode {
  readonly url: string;
  readonly bodyText: string;
  readonly closingIssuesReferences: { readonly totalCount: number } | null;
  readonly comments: { readonly totalCount: number };
  readonly reviewThreads: {
    readonly totalCount: number;
    readonly nodes: readonly ({ readonly isResolved: boolean } | null)[] | null;
  };
  readonly reviews: {
    readonly nodes: readonly ({
      readonly state: string;
      readonly submittedAt: string | null;
      readonly author: { readonly __typename: string; readonly login: string } | null;
    } | null)[];
  } | null;
  readonly commits: {
    readonly nodes: readonly ({ readonly commit: { readonly authoredDate: string } } | null)[];
  };
  readonly mergeCommit: {
    readonly authoredDate: string;
    readonly parents: { readonly totalCount: number };
  } | null;
  readonly lastCommit: {
    readonly nodes: readonly ({ readonly commit: { readonly authoredDate: string } } | null)[];
  };
  readonly timelineItems: {
    readonly nodes: readonly ({
      readonly __typename: string;
      readonly createdAt?: string;
    } | null)[];
  };
}

/** One merged PR from `PR_CHECKS_QUERY`: its last commit's checks. */
interface PrChecksNode {
  readonly url: string;
  readonly lastCommit: {
    readonly nodes: readonly ({
      readonly commit: {
        readonly statusCheckRollup: { readonly state: string } | null;
        readonly checkSuites: {
          readonly nodes: readonly ({
            readonly checkRuns: {
              readonly nodes: readonly ({
                readonly name: string;
                readonly conclusion: string | null;
              } | null)[];
            } | null;
          } | null)[];
        } | null;
      };
    } | null)[];
  };
}

interface PrChecksResponse {
  readonly nodes: readonly (PrChecksNode | EmptyNode | null)[];
}

interface RevertNode {
  readonly bodyText: string;
  readonly repository: { readonly nameWithOwner: string };
}

interface CommentsGivenResponse {
  readonly viewer: {
    readonly issueComments: {
      readonly pageInfo: {
        readonly hasPreviousPage: boolean;
        readonly startCursor: string | null;
      };
      readonly nodes: readonly ({
        readonly createdAt: string;
        readonly pullRequest: {
          readonly author: { readonly login: string } | null;
          readonly repository: { readonly nameWithOwner: string };
        } | null;
      } | null)[];
    };
  };
}

interface PrDetailsResponse {
  readonly nodes: readonly (PrDetailNode | EmptyNode | null)[];
}

/** Search nodes that did not match the inline fragment come back as `{}`. */
type EmptyNode = Readonly<Record<string, never>>;

interface SearchConnection<N> {
  readonly issueCount: number;
  readonly pageInfo: PageInfo;
  readonly nodes: readonly (N | EmptyNode | null)[];
}

type ViewerNode = Omit<Viewer, 'followers' | 'following' | 'linkedin'> & {
  readonly followers: { readonly totalCount: number };
  readonly following: { readonly totalCount: number };
  readonly socialAccounts: {
    readonly nodes: readonly {
      readonly provider: string;
      readonly displayName: string;
      readonly url: string;
    }[];
  };
};

interface ViewerResponse {
  readonly viewer: ViewerNode;
}

/** Flatten the GraphQL viewer node: counts as numbers, the LinkedIn account as its display text. */
function toViewer(node: ViewerNode): Viewer {
  const { followers, following, socialAccounts, ...rest } = node;
  const linkedin = socialAccounts.nodes.find((a) => a.provider === 'LINKEDIN');
  return {
    ...rest,
    followers: followers.totalCount,
    following: following.totalCount,
    linkedin: linkedin === undefined ? null : linkedin.displayName,
  };
}

interface RateLimitResponse {
  readonly rateLimit: RateLimit;
}

interface OrganizationsResponse {
  readonly viewer: {
    readonly organizations: {
      readonly pageInfo: PageInfo;
      readonly nodes: readonly (OrgRef | null)[];
    };
  };
}

interface ContributedReposResponse {
  readonly viewer: {
    readonly repositoriesContributedTo: {
      readonly pageInfo: PageInfo;
      readonly nodes: readonly (RepoNode | null)[];
    };
  };
}

interface ByRepo<R> {
  readonly repository: R;
}

interface WindowReposResponse {
  readonly viewer: {
    readonly contributionsCollection: {
      readonly commitContributionsByRepository: readonly ByRepo<RepoNode>[];
      readonly pullRequestContributionsByRepository: readonly ByRepo<RepoNode>[];
      readonly pullRequestReviewContributionsByRepository: readonly ByRepo<RepoNode>[];
      readonly issueContributionsByRepository: readonly ByRepo<RepoNode>[];
    };
  };
}

interface ReviewContributionNode {
  readonly pullRequestReview: {
    readonly state: string;
    readonly submittedAt: string | null;
    readonly pullRequest: {
      readonly url: string;
      readonly createdAt: string;
      readonly author: { readonly login: string; readonly avatarUrl?: string } | null;
      readonly repository: { readonly nameWithOwner: string };
    };
  } | null;
}

interface ReviewContributionsConnection {
  readonly pageInfo: PageInfo;
  readonly nodes: readonly (ReviewContributionNode | null)[];
}

interface ReviewContributionsPageResponse {
  readonly viewer: {
    readonly contributionsCollection: {
      readonly pullRequestReviewContributions: ReviewContributionsConnection;
    };
  };
}

interface ContributionsResponse {
  readonly viewer: {
    readonly contributionsCollection: {
      readonly totalCommitContributions: number;
      readonly pullRequestReviewContributions?: ReviewContributionsConnection;
      readonly contributionCalendar: {
        readonly weeks: readonly {
          readonly contributionDays: readonly {
            readonly date: string;
            readonly contributionCount: number;
          }[];
        }[];
      };
    };
  };
}

interface CommitsByRepoResponse {
  readonly contributionsCollection: {
    readonly commitContributionsByRepository: readonly {
      readonly repository: RepoMetaNode;
      readonly contributions: {
        readonly nodes: readonly ({
          readonly occurredAt: string;
          readonly commitCount: number;
        } | null)[];
      };
    }[];
  };
}

interface MonthSearchResponse {
  readonly merged: SearchConnection<MergedPrNode>;
  readonly opened: { readonly issueCount: number };
  readonly abandoned: { readonly issueCount: number };
  readonly reviewed?: SearchConnection<ReviewedPrNode>;
  readonly issues?: SearchConnection<RepoOnlyNode>;
  readonly viewer?: CommitsByRepoResponse;
}

interface PageResponse<N> {
  readonly search: SearchConnection<N>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function abortError(): DOMException {
  return new DOMException('The scan was aborted.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

function isNode<N extends object>(node: N | EmptyNode | null, key: keyof N): node is N {
  return node !== null && key in node;
}

function toRepoRef(node: RepoNode): RepoRef {
  return {
    nameWithOwner: node.nameWithOwner,
    name: node.name,
    owner: node.owner.login,
    ownerType: node.owner.__typename === 'Organization' ? 'org' : 'user',
    isPrivate: node.isPrivate,
    isFork: node.isFork,
    isArchived: node.isArchived,
    primaryLanguage: node.primaryLanguage?.name ?? null,
    stargazerCount: node.stargazerCount,
    url: node.url,
    pushedAt: node.pushedAt,
  };
}

function toRepoMeta(node: RepoMetaNode): RawRepoMeta {
  return {
    nameWithOwner: node.nameWithOwner,
    primaryLanguage: node.primaryLanguage?.name ?? null,
    isPrivate: node.isPrivate,
  };
}

function toPullRequest(node: MergedPrNode, login: string): PullRequestSummary {
  const reviews = (node.reviews?.nodes ?? [])
    .filter((r) => r !== null)
    .map((r) => ({ submittedAt: r.submittedAt, author: r.author?.login ?? null }));
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    repo: node.repository.nameWithOwner,
    createdAt: node.createdAt,
    mergedAt: node.mergedAt,
    additions: node.additions,
    deletions: node.deletions,
    changedFiles: node.changedFiles,
    commits: node.commits.totalCount,
    hoursToFirstReview: hoursToFirstReview(node.createdAt, reviews, login),
  };
}

function toReviewEvent(node: ReviewContributionNode | null): RawReviewEvent | null {
  const review = node?.pullRequestReview ?? null;
  const submittedAt = review?.submittedAt ?? null;
  if (review === null || submittedAt === null) {
    return null;
  }
  return {
    prUrl: review.pullRequest.url,
    repo: review.pullRequest.repository.nameWithOwner,
    state: review.state,
    submittedAt,
    prCreatedAt: review.pullRequest.createdAt,
    prAuthor: review.pullRequest.author?.login ?? null,
    prAuthorAvatar: review.pullRequest.author?.avatarUrl ?? null,
  };
}

/** The viewer's review events on one reviewed PR (every round, not only the latest). */
function reviewedPrEvents(node: ReviewedPrNode): RawReviewEvent[] {
  const { url, createdAt } = node;
  if (url === undefined || createdAt === undefined) {
    return [];
  }
  const events: RawReviewEvent[] = [];
  for (const review of node.reviews?.nodes ?? []) {
    const submittedAt = review?.submittedAt ?? null;
    if (review !== null && submittedAt !== null) {
      events.push({
        prUrl: url,
        repo: node.repository.nameWithOwner,
        state: review.state,
        submittedAt,
        prCreatedAt: createdAt,
        prAuthor: node.author?.login ?? null,
        prAuthorAvatar: node.author?.avatarUrl ?? null,
        ...(review.comments === undefined ? {} : { comments: review.comments.totalCount }),
      });
    }
  }
  return events;
}

/**
 * The merge method from outside: two parents is a merge commit; a rebase keeps the last
 * commit's author date; a squash gets a new one.
 */
function mergeMethodOf(
  merge: PrDetailNode['mergeCommit'],
  lastAuthored: string | null,
): RawPrDetail['mergeMethod'] {
  if (merge === null) {
    return null;
  }
  if (merge.parents.totalCount > 1) {
    return 'merge';
  }
  return lastAuthored !== null && merge.authoredDate === lastAuthored ? 'rebase' : 'squash';
}

type LastCommit = NonNullable<PrChecksNode['lastCommit']['nodes'][number]>['commit'];

/** Check run attempts on a commit, and checks (by name, per suite) that failed, then passed. */
function checkRunsOf(commit: LastCommit | null): { checkRuns: number; flakyRuns: number } {
  let checkRuns = 0;
  let flakyRuns = 0;
  for (const suite of commit?.checkSuites?.nodes ?? []) {
    const byName = new Map<string, Set<string>>();
    for (const run of suite?.checkRuns?.nodes ?? []) {
      if (run !== null) {
        checkRuns += 1;
        const seen = byName.get(run.name) ?? new Set<string>();
        seen.add(run.conclusion ?? '');
        byName.set(run.name, seen);
      }
    }
    for (const seen of byName.values()) {
      if (seen.has('FAILURE') && seen.has('SUCCESS')) {
        flakyRuns += 1;
      }
    }
  }
  return { checkRuns, flakyRuns };
}

/** Flattens one `PR_CHECKS_QUERY` node. */
export function toPrChecks(node: PrChecksNode): RawPrChecks {
  const last = node.lastCommit.nodes[0]?.commit ?? null;
  return {
    prUrl: node.url,
    checkState: last?.statusCheckRollup?.state ?? null,
    ...checkRunsOf(last),
  };
}

/** Flattens one `PR_DETAILS_QUERY` node (`extended.ts` reads the result). */
export function toPrDetail(node: PrDetailNode): RawPrDetail {
  const last = node.lastCommit.nodes[0]?.commit ?? null;
  const events = node.timelineItems.nodes.filter((e) => e !== null);
  const ready = events.find((e) => e.__typename === 'ReadyForReviewEvent');
  return {
    prUrl: node.url,
    descriptionLines: node.bodyText.split('\n').filter((l) => l.trim() !== '').length,
    linkedIssues: node.closingIssuesReferences?.totalCount ?? 0,
    comments: node.comments.totalCount,
    threads: node.reviewThreads.totalCount,
    threadsResolved: (node.reviewThreads.nodes ?? []).filter((t) => t?.isResolved === true).length,
    reviews: (node.reviews?.nodes ?? []).flatMap((r) =>
      r === null
        ? []
        : [
            {
              state: r.state,
              submittedAt: r.submittedAt,
              author: r.author?.login ?? null,
              bot: r.author?.__typename === 'Bot',
            },
          ],
    ),
    mergeMethod: mergeMethodOf(node.mergeCommit, last?.authoredDate ?? null),
    commitTimes: node.commits.nodes.flatMap((c) => (c === null ? [] : [c.commit.authoredDate])),
    readyAt: ready?.createdAt ?? null,
    wasDraft: events.some(
      (e) => e.__typename === 'ReadyForReviewEvent' || e.__typename === 'ConvertToDraftEvent',
    ),
    forcePushes: events.filter((e) => e.__typename === 'HeadRefForcePushedEvent').length,
  };
}

function windowVariables(window: Period): { from: string; to: string } {
  return { from: `${window.from}T00:00:00Z`, to: `${window.to}T23:59:59Z` };
}

/** The part of `month` (YYYY-MM) inside `period`, as a search date range. */
export function monthRange(month: string, period: Period): string {
  const first = `${month}-01`;
  const last = addDays(addMonths(first, 1), -1);
  const from = first < period.from ? period.from : first;
  const to = last > period.to ? period.to : last;
  return `${from}..${to}`;
}

/**
 * Splits repositories into groups whose `repo:` qualifiers fit next to
 * `baseLength` characters of other qualifiers within GitHub's search limit.
 */
export function chunkRepos(
  repos: readonly string[],
  baseLength: number,
  maxLength = MAX_SEARCH_LENGTH,
): string[][] {
  const budget = Math.max(maxLength - baseLength, 1);
  const chunks: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const repo of repos) {
    const cost = ` repo:${repo}`.length;
    if (current.length > 0 && length + cost > budget) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(repo);
    length += cost;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

interface SearchQueries {
  readonly merged: string;
  readonly opened: string;
  readonly abandoned: string;
  readonly reviewed: string;
  readonly issues: string;
}

export function searchQueries(
  login: string,
  range: string,
  repos: readonly string[],
): SearchQueries {
  const qualifiers = repos.map((r) => `repo:${r}`).join(' ');
  return {
    merged: `is:pr author:${login} merged:${range} ${qualifiers}`,
    opened: `is:pr author:${login} created:${range} ${qualifiers}`,
    abandoned: `is:pr is:closed is:unmerged author:${login} closed:${range} ${qualifiers}`,
    reviewed: `is:pr reviewed-by:${login} -author:${login} updated:${range} ${qualifiers}`,
    issues: `is:issue author:${login} closed:${range} ${qualifiers}`,
  };
}

/** Runs tasks with at most `limit` in flight; stops starting new ones after a failure. */
async function runPool(tasks: readonly (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < tasks.length) {
      const task = tasks[next];
      next += 1;
      if (task !== undefined) {
        try {
          await task();
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, worker);
  await Promise.all(workers);
}

function errorStatus(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const { status } = err;
    return typeof status === 'number' ? status : null;
  }
  return null;
}

/** A GitHub outage page (HTML) in place of an error message. */
const HTML_PAGE = /<(?:!doctype|html|head|body)\b/i;

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Unknown error';
  if (!HTML_PAGE.test(message)) {
    return message;
  }
  const status = errorStatus(err);
  return `GitHub answered with an error page${status === null ? '' : ` (${String(status)})`}. GitHub may be down; try again in a few minutes.`;
}

/** What a request throws when GitHub answers without a data object (an outage page). */
function noDataError(): Error {
  return Object.assign(
    new Error('GitHub sent no data. GitHub may be down; try again in a few minutes.'),
    { status: 502 },
  );
}

interface GraphqlErrorShape {
  readonly name: string;
  readonly data: unknown;
  readonly errors: readonly { readonly type?: string; readonly message?: string }[];
}

/** Duck-types `GraphqlResponseError` so a mocked transport can produce one too. */
function asGraphqlError(err: unknown): GraphqlErrorShape | null {
  if (
    err instanceof Error &&
    err.name === 'GraphqlResponseError' &&
    'errors' in err &&
    Array.isArray(err.errors) &&
    'data' in err
  ) {
    return err as unknown as GraphqlErrorShape;
  }
  return null;
}

/** Partial data is usable only when no top-level field came back null. */
function isCompleteData(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    Object.values(data).every((v: unknown) => v !== null)
  );
}

/** Rebuilds any transport error as a GitHubRequestError without request details. */
function sanitizeError(err: unknown): GitHubRequestError {
  const gqlError = asGraphqlError(err);
  const types = (gqlError?.errors ?? [])
    .map((e) => e.type)
    .filter((t): t is string => typeof t === 'string');
  const status = err instanceof TypeError ? 0 : errorStatus(err);
  return new GitHubRequestError(errorMessage(err), status, types);
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

interface RequestOptions {
  /**
   * Keep partial data (null nodes plus errors, e.g. SAML-protected repositories). Default true;
   * false treats any GraphQL error as a failure.
   */
  readonly partial?: boolean;
}

type GraphqlRequest = <T>(
  query: string,
  variables?: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
  options?: RequestOptions,
) => Promise<T>;

function createRequest(
  token: string,
  fn: GraphqlFn,
  onRequest: () => void,
  retry: RetryOptions = {},
): GraphqlRequest {
  // The token is only ever placed in this header, sent to api.github.com.
  const headers = { authorization: `bearer ${token.trim()}` };
  return async <T>(
    query: string,
    variables: Readonly<Record<string, unknown>> = {},
    signal?: AbortSignal,
    options: RequestOptions = {},
  ): Promise<T> => {
    throwIfAborted(signal);
    try {
      // A dropped connection or a GitHub hiccup (often while the tab sits in the background)
      // is retried, after the tab is visible again; see retry.ts.
      return await withRetry(
        async () => {
          onRequest();
          const data = await fn<T>(query, {
            ...variables,
            headers,
            ...(signal === undefined ? {} : { request: { signal } }),
          });
          // An outage can answer 200 with an HTML page: no data object. Retried as a 502.
          if (typeof data !== 'object' || data === null) {
            throw noDataError();
          }
          return data;
        },
        signal,
        retry,
      );
    } catch (err) {
      if (signal?.aborted === true) {
        throw abortError();
      }
      // Partial success (e.g. SAML-protected repositories come back as null
      // nodes plus errors): keep the data, surface only the messages.
      const gqlError = asGraphqlError(err);
      if (options.partial !== false && gqlError !== null && isCompleteData(gqlError.data)) {
        console.warn(
          'GitHub returned partial data:',
          gqlError.errors.map((e) => e.message ?? 'unknown error').join('; '),
        );
        return gqlError.data as T;
      }
      throw sanitizeError(err);
    }
  };
}

/** Checks a token by fetching the viewer. Never throws. */
export async function validateToken(
  token: string,
  graphqlFn: GraphqlFn = graphql,
): Promise<TokenValidation> {
  if (token.trim() === '') {
    return { ok: false, reason: 'unauthorized', message: 'Token is empty.' };
  }
  // No retries: the Connect step should answer at once.
  const request = createRequest(token, graphqlFn, () => undefined, { delaysMs: [] });
  try {
    const data = await request<ViewerResponse>(VIEWER_QUERY);
    return { ok: true, viewer: toViewer(data.viewer) };
  } catch (err) {
    const status = errorStatus(err);
    if (status === 401 || status === 403) {
      return { ok: false, reason: 'unauthorized', message: errorMessage(err) };
    }
    if (status === 0 || (status !== null && status >= 500)) {
      return { ok: false, reason: 'network', message: errorMessage(err) };
    }
    return { ok: false, reason: 'unknown', message: errorMessage(err) };
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

interface ScanContext {
  readonly request: GraphqlRequest;
  readonly login: string;
  readonly scope: ScanScope;
  readonly signal: AbortSignal | undefined;
  readonly report: (step: string) => void;
}

interface PeriodAccumulator {
  readonly calendar: CalendarDay[];
  readonly commitDays: RawCommitDay[];
  readonly mergedPRs: PullRequestSummary[];
  readonly monthCounts: RawMonthCounts[];
  readonly reviewedRepos: string[];
  readonly closedIssueRepos: string[];
  readonly reviewEvents: RawReviewEvent[];
  readonly repoMeta: RawRepoMeta[];
  readonly prReviewers: RawPrReviewers[];
  /** Node id per merged PR URL, for the extended scan's details pass. */
  readonly mergedIds: Map<string, string>;
  readonly prDetails: RawPrDetail[];
  /** Details batches that failed after their retries: the period's PR details then count as not fetched. */
  readonly failedDetails: (readonly string[])[];
  readonly prChecks: RawPrChecks[];
  /** Checks batches that failed, or came back with errors (a token without Checks: read). */
  readonly failedChecks: (readonly string[])[];
  /** PRs that merged "Revert" PRs in scope point at, and searches that failed. */
  readonly reverts: RevertTarget[];
  readonly failedReverts: string[];
}

function emptyAccumulator(): PeriodAccumulator {
  return {
    calendar: [],
    commitDays: [],
    mergedPRs: [],
    monthCounts: [],
    reviewedRepos: [],
    closedIssueRepos: [],
    reviewEvents: [],
    repoMeta: [],
    prReviewers: [],
    mergedIds: new Map(),
    prDetails: [],
    failedDetails: [],
    prChecks: [],
    failedChecks: [],
    reverts: [],
    failedReverts: [],
  };
}

/** Follows `pageInfo` for one search until exhausted or GitHub's 1000-result cap. */
async function paginate<N>(
  ctx: ScanContext,
  pageQuery: string,
  q: string,
  first: SearchConnection<N>,
  onNodes: (nodes: SearchConnection<N>['nodes']) => void,
  extra: Record<string, string> = {},
): Promise<void> {
  onNodes(first.nodes);
  let fetched = first.nodes.length;
  let pageInfo = first.pageInfo;
  while (pageInfo.hasNextPage && pageInfo.endCursor !== null && fetched < SEARCH_CAP) {
    const page = await ctx.request<PageResponse<N>>(
      pageQuery,
      { ...extra, q, after: pageInfo.endCursor },
      ctx.signal,
    );
    onNodes(page.search.nodes);
    fetched += page.search.nodes.length;
    pageInfo = page.search.pageInfo;
    if (page.search.nodes.length === 0) {
      break;
    }
  }
}

function contributionsTask(
  ctx: ScanContext,
  window: Period,
  acc: PeriodAccumulator,
): () => Promise<void> {
  const withReviews = ctx.scope.includeReviews;
  return async () => {
    const variables = windowVariables(window);
    const data = await ctx.request<ContributionsResponse>(
      CONTRIBUTIONS_QUERY,
      { ...variables, withReviews },
      ctx.signal,
    );
    const collection = data.viewer.contributionsCollection;
    for (const week of collection.contributionCalendar.weeks) {
      for (const day of week.contributionDays) {
        acc.calendar.push({ date: day.date, count: day.contributionCount });
      }
    }
    let reviews = withReviews ? collection.pullRequestReviewContributions : undefined;
    while (reviews !== undefined) {
      for (const node of reviews.nodes) {
        const event = toReviewEvent(node);
        if (event !== null) {
          acc.reviewEvents.push(event);
        }
      }
      const { hasNextPage, endCursor } = reviews.pageInfo;
      if (!hasNextPage || endCursor === null || reviews.nodes.length === 0) {
        break;
      }
      const page = await ctx.request<ReviewContributionsPageResponse>(
        REVIEW_CONTRIBUTIONS_PAGE_QUERY,
        { ...variables, after: endCursor },
        ctx.signal,
      );
      reviews = page.viewer.contributionsCollection.pullRequestReviewContributions;
    }
    const label = withReviews ? 'Contributions and reviews' : 'Contributions';
    ctx.report(`${label} · ${window.from} – ${window.to}`);
  };
}

function collectCommits(
  data: CommitsByRepoResponse,
  scope: ReadonlySet<string>,
  acc: PeriodAccumulator,
): void {
  for (const entry of data.contributionsCollection.commitContributionsByRepository) {
    const repo = entry.repository.nameWithOwner;
    if (scope.has(repo)) {
      acc.repoMeta.push(toRepoMeta(entry.repository));
      for (const node of entry.contributions.nodes) {
        if (node !== null) {
          acc.commitDays.push({
            repo,
            date: node.occurredAt.slice(0, 10),
            count: node.commitCount,
          });
        }
      }
    }
  }
}

function monthTask(
  ctx: ScanContext,
  month: string,
  period: Period,
  repos: readonly string[],
  withCommits: boolean,
  acc: PeriodAccumulator,
): () => Promise<void> {
  const range = monthRange(month, period);
  const queries = searchQueries(ctx.login, range, repos);
  const [from = period.from, to = period.to] = range.split('..');
  return async () => {
    const data = await ctx.request<MonthSearchResponse>(
      MONTH_SEARCH_QUERY,
      {
        ...queries,
        login: ctx.login,
        withReviews: ctx.scope.includeReviews,
        withIssues: ctx.scope.includeIssues,
        withCommits,
        ...windowVariables({ from, to }),
      },
      ctx.signal,
    );

    if (withCommits && data.viewer !== undefined) {
      collectCommits(data.viewer, new Set(ctx.scope.repos), acc);
    }
    await paginate(ctx, MERGED_PAGE_QUERY, queries.merged, data.merged, (nodes) => {
      for (const node of nodes) {
        if (isNode(node, 'number')) {
          acc.mergedPRs.push(toPullRequest(node, ctx.login));
          acc.mergedIds.set(node.url, node.id);
          acc.prReviewers.push({
            prUrl: node.url,
            reviewers: (node.reviews?.nodes ?? []).map((r) => r?.author?.login ?? null),
            avatars: (node.reviews?.nodes ?? []).flatMap((r) =>
              r?.author?.avatarUrl === undefined
                ? []
                : [{ login: r.author.login, url: r.author.avatarUrl }],
            ),
          });
          acc.repoMeta.push(toRepoMeta(node.repository));
        }
      }
    });
    const reviewed = ctx.scope.includeReviews ? data.reviewed : undefined;
    if (reviewed !== undefined) {
      await paginate(
        ctx,
        REVIEWED_PAGE_QUERY,
        queries.reviewed,
        reviewed,
        (nodes) => {
          for (const node of nodes) {
            if (isNode(node, 'repository')) {
              acc.reviewedRepos.push(node.repository.nameWithOwner);
              acc.repoMeta.push(toRepoMeta(node.repository));
              acc.reviewEvents.push(...reviewedPrEvents(node));
            }
          }
        },
        { login: ctx.login },
      );
    }
    const issues = ctx.scope.includeIssues ? data.issues : undefined;
    if (issues !== undefined) {
      await paginate(ctx, ISSUES_PAGE_QUERY, queries.issues, issues, (nodes) => {
        for (const node of nodes) {
          if (isNode(node, 'repository')) {
            acc.closedIssueRepos.push(node.repository.nameWithOwner);
            acc.repoMeta.push(toRepoMeta(node.repository));
          }
        }
      });
    }

    acc.monthCounts.push({
      month,
      prsMerged: data.merged.issueCount,
      prsOpened: data.opened.issueCount,
      prsClosedUnmerged: data.abandoned.issueCount,
      reviews: reviewed?.issueCount ?? 0,
      issuesClosed: issues?.issueCount ?? 0,
    });
    ctx.report(`Pull requests · ${month}`);
  };
}

/**
 * Request budget for one period (a scan adds 1 for the viewer unless cached,
 * and runs this twice when comparing with the previous period):
 *
 *   W                     contribution windows, W = ceil(days / 365); each also
 *                         carries the first 100 review contributions
 * + sum_w (ceil(R_w / 100) - 1)  extra review-contribution pages, R_w = reviews
 *                         submitted in window w (any repository; 0 without reviews)
 * + M * C                 month searches, M months x C repository chunks
 * + extra search pages    one per further 100 merged PRs / reviewed PRs /
 *                         closed issues per month-chunk, at most 9 each (1000 cap)
 *
 * Abandoned-PR counts, commit counts and first reviews ride along in the
 * month search, so they cost nothing extra.
 */
function planPeriod(
  ctx: ScanContext,
  period: Period,
): { tasks: (() => Promise<void>)[]; acc: PeriodAccumulator } {
  const acc = emptyAccumulator();
  const tasks = splitPeriod(period).map((w) => contributionsTask(ctx, w, acc));
  if (ctx.scope.repos.length > 0) {
    const longest = searchQueries(ctx.login, '0000-00-00..0000-00-00', []);
    const baseLength = Math.max(...Object.values(longest).map((q: string) => q.length));
    const chunks = chunkRepos(ctx.scope.repos, baseLength);
    for (const month of monthsIn(period)) {
      chunks.forEach((chunk, i) => {
        tasks.push(monthTask(ctx, month, period, chunk, i === 0, acc));
      });
    }
  }
  return { tasks, acc };
}

function toRaw(
  period: Period,
  login: string,
  scope: ScanScope,
  acc: PeriodAccumulator,
  utcOffsetMinutes: number,
): RawPeriodData {
  const {
    mergedIds: _ids,
    prDetails: _details,
    failedDetails: _failed,
    prChecks: _checks,
    failedChecks: _failedChecks,
    reverts: _reverts,
    failedReverts: _failedReverts,
    ...rest
  } = acc;
  return { period, viewerLogin: login, scopeRepos: scope.repos, utcOffsetMinutes, ...rest };
}

/** The scoped merged PRs' node ids, in batches for `PR_DETAILS_QUERY`. */
export function detailBatches(
  merged: readonly PullRequestSummary[],
  ids: ReadonlyMap<string, string>,
  size = PR_DETAILS_BATCH,
): string[][] {
  const all = [...new Set(merged.flatMap((pr) => ids.get(pr.url) ?? []))];
  const out: string[][] = [];
  for (let i = 0; i < all.length; i += size) {
    out.push(all.slice(i, i + size));
  }
  return out;
}

/**
 * A failure that a smaller batch can fix: a server error or a dropped connection, never a
 * GraphQL error (a missing permission fails the same way at any size).
 */
function tooHeavy(err: unknown): boolean {
  return (
    err instanceof GitHubRequestError &&
    err.errorTypes.length === 0 &&
    (err.status === null || err.status === 0 || err.status >= 500)
  );
}

/**
 * Runs `run` on a batch of node ids. When it fails after the usual retries with a server error,
 * tries again in halves (a batch too heavy for GitHub answers 502 every time), down to single
 * ids, and hands whatever still fails to `failed`. Never fails the scan, except on abort.
 */
async function inHalves(
  ctx: ScanContext,
  ids: readonly string[],
  run: (ids: readonly string[]) => Promise<void>,
  failed: (ids: readonly string[]) => void,
): Promise<void> {
  try {
    await run(ids);
  } catch (err) {
    throwIfAborted(ctx.signal);
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (ids.length < 2 || !tooHeavy(err)) {
      failed(ids);
      return;
    }
    const mid = Math.ceil(ids.length / 2);
    await inHalves(ctx, ids.slice(0, mid), run, failed);
    await inHalves(ctx, ids.slice(mid), run, failed);
  }
}

/**
 * One batch of PR details. A failure does not fail the scan: the period's PR details then count
 * as not fetched, and their widgets say so.
 */
function detailsTask(
  ctx: ScanContext,
  ids: readonly string[],
  acc: PeriodAccumulator,
): () => Promise<void> {
  return async () => {
    await inHalves(
      ctx,
      ids,
      async (batch) => {
        const data = await ctx.request<PrDetailsResponse>(
          PR_DETAILS_QUERY,
          { ids: batch },
          ctx.signal,
        );
        for (const node of data.nodes) {
          if (isNode(node, 'url')) {
            acc.prDetails.push(toPrDetail(node));
          }
        }
      },
      (batch) => {
        acc.failedDetails.push(batch);
      },
    );
    ctx.report('Pull request details');
  };
}

/**
 * One batch of check results. Strict: partial data with errors (a GitHub App token without
 * Checks or Commit statuses: read) counts as a failure, so the checks show as not fetched
 * instead of as none.
 */
function checksTask(
  ctx: ScanContext,
  ids: readonly string[],
  acc: PeriodAccumulator,
): () => Promise<void> {
  return async () => {
    await inHalves(
      ctx,
      ids,
      async (batch) => {
        const data = await ctx.request<PrChecksResponse>(
          PR_CHECKS_QUERY,
          { ids: batch },
          ctx.signal,
          { partial: false },
        );
        for (const node of data.nodes) {
          if (isNode(node, 'url')) {
            acc.prChecks.push(toPrChecks(node));
          }
        }
      },
      (batch) => {
        acc.failedChecks.push(batch);
      },
    );
    ctx.report('Checks');
  };
}

/**
 * Merged "Revert" PRs in one repository chunk, merged since the period started (a PR merged
 * late in the period can be reverted after it). A failure marks the period's reverts as not
 * fetched, never the scan.
 */
function revertsTask(
  ctx: ScanContext,
  period: Period,
  repos: readonly string[],
  acc: PeriodAccumulator,
): () => Promise<void> {
  const q = `is:pr is:merged in:title Revert merged:>=${period.from} ${repos.map((r) => `repo:${r}`).join(' ')}`;
  return async () => {
    try {
      const first = await ctx.request<PageResponse<RevertNode>>(
        REVERTS_QUERY,
        { q, after: null },
        ctx.signal,
      );
      await paginate(ctx, REVERTS_QUERY, q, first.search, (nodes) => {
        for (const node of nodes) {
          if (isNode(node, 'bodyText')) {
            acc.reverts.push(...revertTargets(node.bodyText, node.repository.nameWithOwner));
          }
        }
      });
    } catch {
      throwIfAborted(ctx.signal);
      acc.failedReverts.push(q);
    }
    ctx.report('Reverts');
  };
}

/** One revert search per repository chunk for a period. */
function revertTasks(
  ctx: ScanContext,
  period: Period,
  acc: PeriodAccumulator,
): (() => Promise<void>)[] {
  const base = `is:pr is:merged in:title Revert merged:>=${period.from} `.length;
  return chunkRepos(ctx.scope.repos, base).map((chunk) => revertsTask(ctx, period, chunk, acc));
}

/** Most pages of the viewer's comments to walk back through (100 each). */
const COMMENT_PAGES = 30;

interface GivenComment {
  readonly createdAt: string;
  readonly repo: string;
  readonly prAuthor: string | null;
}

/**
 * The viewer's comments on PRs, walking back from now until `from` or `COMMENT_PAGES` pages.
 * Returns the comments and the oldest date it reached (null on failure).
 */
async function fetchCommentsGiven(
  ctx: ScanContext,
  from: string,
): Promise<{ comments: GivenComment[]; reached: string | null }> {
  const comments: GivenComment[] = [];
  let before: string | null = null;
  let reached = '9999-12-31';
  try {
    for (let page = 0; page < COMMENT_PAGES; page += 1) {
      const data: CommentsGivenResponse = await ctx.request<CommentsGivenResponse>(
        COMMENTS_GIVEN_QUERY,
        { before },
        ctx.signal,
      );
      const conn = data.viewer.issueComments;
      for (const node of conn.nodes) {
        if (node === null) {
          continue;
        }
        reached = node.createdAt.slice(0, 10) < reached ? node.createdAt.slice(0, 10) : reached;
        if (node.pullRequest !== null) {
          comments.push({
            createdAt: node.createdAt,
            repo: node.pullRequest.repository.nameWithOwner,
            prAuthor: node.pullRequest.author?.login ?? null,
          });
        }
      }
      if (!conn.pageInfo.hasPreviousPage || conn.pageInfo.startCursor === null) {
        return { comments, reached: '0000-01-01' };
      }
      if (reached < from) {
        return { comments, reached };
      }
      before = conn.pageInfo.startCursor;
    }
  } catch {
    throwIfAborted(ctx.signal);
    return { comments, reached: null };
  }
  return { comments, reached };
}

/** Comments given in a period, or undefined when the walk did not reach its start. */
function commentsGivenIn(
  walk: { comments: readonly GivenComment[]; reached: string | null },
  period: Period,
  scope: ReadonlySet<string>,
  login: string,
): number | undefined {
  if (walk.reached === null || walk.reached > period.from) {
    return undefined;
  }
  return walk.comments.filter((c) => {
    const day = c.createdAt.slice(0, 10);
    return (
      day >= period.from &&
      day <= period.to &&
      scope.has(c.repo) &&
      c.prAuthor?.toLowerCase() !== login.toLowerCase()
    );
  }).length;
}

/** A period's stats with the extended numbers from its details pass. */
function withExtended(
  raw: RawPeriodData,
  acc: PeriodAccumulator,
  scope: ScanScope,
  commentsGiven: number | undefined,
): PeriodStats {
  const stats = aggregatePeriod(raw);
  const scopeSet = new Set(raw.scopeRepos);
  return {
    ...stats,
    extended: extendedStats({
      period: raw.period,
      calendar: stats.calendar,
      utcOffsetMinutes: raw.utcOffsetMinutes,
      reviewTimes: countedReviews(raw.reviewEvents, scopeSet, raw.period, raw.viewerLogin).map(
        (r) => r.submittedAt,
      ),
      merged: scopedMergedPRs(raw, scopeSet),
      details: acc.failedDetails.length > 0 ? undefined : acc.prDetails,
      checks: acc.failedChecks.length > 0 ? undefined : acc.prChecks,
      reviewDepth: scope.includeReviews
        ? reviewDepth(raw.reviewEvents, scopeSet, raw.period, raw.viewerLogin)
        : undefined,
      reverts: acc.failedReverts.length > 0 ? undefined : acc.reverts,
      commentsGiven,
      viewerLogin: raw.viewerLogin,
    }),
  };
}

export function createGitHubClient(token: string, options: GitHubClientOptions = {}): GitHubClient {
  const transport = options.graphqlFn ?? graphql;
  const notify = (): void => {
    options.onRequest?.();
  };
  const request = createRequest(token, transport, notify, options.retry);
  let cachedViewer: Promise<Viewer> | null = null;

  const viewer = async (): Promise<Viewer> => {
    cachedViewer ??= request<ViewerResponse>(VIEWER_QUERY).then((d) => toViewer(d.viewer));
    try {
      return await cachedViewer;
    } catch (err) {
      cachedViewer = null;
      throw err;
    }
  };

  const rateLimit = async (): Promise<RateLimit> => {
    const data = await request<RateLimitResponse>(RATE_LIMIT_QUERY);
    return data.rateLimit;
  };

  const listOrganizations = async (): Promise<readonly OrgRef[]> => {
    const out: OrgRef[] = [];
    let after: string | null = null;
    do {
      const data: OrganizationsResponse = await request<OrganizationsResponse>(
        ORGANIZATIONS_QUERY,
        { after },
      );
      const conn = data.viewer.organizations;
      for (const org of conn.nodes) {
        if (org !== null) {
          out.push(org);
        }
      }
      after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    } while (after !== null);
    return out;
  };

  const listContributedRepos = async (period: Period): Promise<readonly RepoRef[]> => {
    const byName = new Map<string, RepoRef>();
    const add = (node: RepoNode | null): void => {
      if (node !== null && !byName.has(node.nameWithOwner)) {
        byName.set(node.nameWithOwner, toRepoRef(node));
      }
    };

    let after: string | null = null;
    do {
      const data: ContributedReposResponse = await request<ContributedReposResponse>(
        CONTRIBUTED_REPOS_QUERY,
        { after },
      );
      const conn = data.viewer.repositoriesContributedTo;
      conn.nodes.forEach(add);
      after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    } while (after !== null);

    for (const window of splitPeriod(period)) {
      const data = await request<WindowReposResponse>(WINDOW_REPOS_QUERY, windowVariables(window));
      const c = data.viewer.contributionsCollection;
      for (const list of [
        c.commitContributionsByRepository,
        c.pullRequestContributionsByRepository,
        c.pullRequestReviewContributionsByRepository,
        c.issueContributionsByRepository,
      ]) {
        for (const entry of list) {
          add(entry.repository);
        }
      }
    }

    return [...byName.values()].sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
  };

  const scan = async (
    scope: ScanScope,
    period: Period,
    onProgress?: (p: ScanProgress) => void,
    signal?: AbortSignal,
  ): Promise<ScanResult> => {
    throwIfAborted(signal);
    // Per-scan counter, so concurrent rateLimit() calls or scans don't inflate it.
    let requestCount = 0;
    const scanRequest = createRequest(
      token,
      transport,
      () => {
        requestCount += 1;
        notify();
      },
      options.retry,
    );
    onProgress?.({ step: 'Profile', done: 0, total: 1 });
    if (cachedViewer === null) {
      requestCount += 1;
    }
    const who = await viewer();
    throwIfAborted(signal);

    let done = 0;
    let total = 0;
    const ctx: ScanContext = {
      request: scanRequest,
      login: who.login,
      scope,
      signal,
      report: (step) => {
        done += 1;
        onProgress?.({ step, done, total });
      },
    };

    const current = planPeriod(ctx, period);
    const prevPeriod = scope.comparePrevious ? previousPeriod(period) : null;
    const previous = prevPeriod === null ? null : planPeriod(ctx, prevPeriod);
    const tasks = [...current.tasks, ...(previous?.tasks ?? [])];
    // The extended steps are known only after the month searches: count a guess of them now
    // (2 details-and-checks batches a month, 1 revert search, 1 comments walk), so the bar
    // does not reach the end and then jump back.
    const periods = prevPeriod === null ? [period] : [period, prevPeriod];
    const guess =
      scope.repos.length === 0
        ? 0
        : periods.reduce((sum, p) => sum + monthsIn(p).length * 2 + 1, 0) + 1;
    total = tasks.length + guess;
    onProgress?.({ step: 'Starting scan', done: 0, total });

    await runPool(tasks, CONCURRENCY);
    throwIfAborted(signal);
    const offset = options.utcOffsetMinutes ?? 0 - new Date().getTimezoneOffset();
    const currentRaw = toRaw(period, who.login, scope, current.acc, offset);
    const previousRaw =
      previous === null || prevPeriod === null
        ? null
        : toRaw(prevPeriod, who.login, scope, previous.acc, offset);

    // Extended scan: details and checks of the scoped merged PRs, 25 per request (docs/PAID.md).
    const batchesOf = (raw: RawPeriodData, acc: PeriodAccumulator): (() => Promise<void>)[] =>
      detailBatches(scopedMergedPRs(raw, new Set(scope.repos)), acc.mergedIds).flatMap((ids) => [
        detailsTask(ctx, ids, acc),
        checksTask(ctx, ids, acc),
      ]);
    const detailTasks = [
      ...batchesOf(currentRaw, current.acc),
      ...(previous === null || previousRaw === null ? [] : batchesOf(previousRaw, previous.acc)),
      ...revertTasks(ctx, period, current.acc),
      ...(previous === null || prevPeriod === null
        ? []
        : revertTasks(ctx, prevPeriod, previous.acc)),
    ];
    let walk: Awaited<ReturnType<typeof fetchCommentsGiven>> = { comments: [], reached: null };
    const commentsTask = async (): Promise<void> => {
      walk = await fetchCommentsGiven(ctx, prevPeriod?.from ?? period.from);
      ctx.report('Comments given');
    };
    const extendedTasks = scope.repos.length === 0 ? [] : [...detailTasks, commentsTask];
    total = done + extendedTasks.length;
    await runPool(extendedTasks, CONCURRENCY);
    throwIfAborted(signal);
    const scopeSet = new Set(scope.repos);

    return {
      viewer: who,
      scope,
      current: withExtended(
        currentRaw,
        current.acc,
        scope,
        commentsGivenIn(walk, period, scopeSet, who.login),
      ),
      previous:
        previous === null || previousRaw === null || prevPeriod === null
          ? null
          : withExtended(
              previousRaw,
              previous.acc,
              scope,
              commentsGivenIn(walk, prevPeriod, scopeSet, who.login),
            ),
      fetchedAt: new Date().toISOString(),
      requestCount,
    };
  };

  return { viewer, rateLimit, listOrganizations, listContributedRepos, scan };
}
