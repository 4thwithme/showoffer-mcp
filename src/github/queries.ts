/**
 * GraphQL documents for the GitHub v4 API, as plain strings. Variables never
 * use the name `query`: `@octokit/graphql` reserves it for the document.
 */

const REPO_FIELDS = `
  nameWithOwner
  name
  owner { __typename login }
  isPrivate
  isFork
  isArchived
  primaryLanguage { name }
  stargazerCount
  url
  pushedAt
`;

const REPO_META = `repository { nameWithOwner isPrivate primaryLanguage { name } }`;

const PAGE_INFO = `pageInfo { hasNextPage endCursor }`;

const MERGED_PR_NODE = `
  ... on PullRequest {
    id
    number
    title
    url
    createdAt
    mergedAt
    additions
    deletions
    changedFiles
    commits { totalCount }
    reviews(first: 10) { nodes { submittedAt author { login avatarUrl(size: 64) } } }
    ${REPO_META}
  }
`;

/**
 * The viewer's submitted reviews (one node per review event, not per PR).
 * Covers every repository on GitHub; the client filters to the scope.
 */
const REVIEW_CONTRIBUTION_NODE = `
  pullRequestReview {
    state
    submittedAt
    pullRequest {
      url
      createdAt
      author { login avatarUrl(size: 64) }
      repository { nameWithOwner }
    }
  }
`;

/**
 * A PR the viewer reviewed, with the viewer's own review events on it (`$login`). The
 * contribution collection keeps only the latest review per PR, so a "changes requested"
 * followed by an approval would count as one approval; these nodes carry every round.
 */
const REVIEWED_PR_NODE = `
  ... on PullRequest {
    url
    createdAt
    author { login avatarUrl(size: 64) }
    ${REPO_META}
    reviews(first: 30, author: $login) { nodes { state submittedAt comments { totalCount } } }
  }
`;

const ISSUE_NODE = `... on Issue { ${REPO_META} }`;

export const VIEWER_QUERY = `
  query Viewer {
    viewer {
      login name avatarUrl createdAt bio company location websiteUrl
      followers { totalCount }
      following { totalCount }
      socialAccounts(first: 10) { nodes { provider displayName url } }
    }
  }
`;

export const RATE_LIMIT_QUERY = `
  query RateLimit {
    rateLimit { limit remaining resetAt }
  }
`;

export const ORGANIZATIONS_QUERY = `
  query Organizations($after: String) {
    viewer {
      organizations(first: 100, after: $after) {
        ${PAGE_INFO}
        nodes { login name avatarUrl }
      }
    }
  }
`;

export const CONTRIBUTED_REPOS_QUERY = `
  query ContributedRepos($after: String) {
    viewer {
      repositoriesContributedTo(
        first: 100
        after: $after
        includeUserRepositories: true
        contributionTypes: [COMMIT, PULL_REQUEST, PULL_REQUEST_REVIEW, ISSUE]
        orderBy: { field: PUSHED_AT, direction: DESC }
      ) {
        ${PAGE_INFO}
        nodes { ${REPO_FIELDS} }
      }
    }
  }
`;

export const WINDOW_REPOS_QUERY = `
  query WindowRepos($from: DateTime!, $to: DateTime!) {
    viewer {
      contributionsCollection(from: $from, to: $to) {
        commitContributionsByRepository(maxRepositories: 100) { repository { ${REPO_FIELDS} } }
        pullRequestContributionsByRepository(maxRepositories: 100) { repository { ${REPO_FIELDS} } }
        pullRequestReviewContributionsByRepository(maxRepositories: 100) { repository { ${REPO_FIELDS} } }
        issueContributionsByRepository(maxRepositories: 100) { repository { ${REPO_FIELDS} } }
      }
    }
  }
`;

/**
 * Calendar for one <=1-year window, plus the first 100 of the viewer's review
 * contributions in it (when reviews are in scope). Further review pages use
 * REVIEW_CONTRIBUTIONS_PAGE_QUERY.
 */
export const CONTRIBUTIONS_QUERY = `
  query Contributions($from: DateTime!, $to: DateTime!, $withReviews: Boolean!) {
    viewer {
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        contributionCalendar {
          weeks { contributionDays { date contributionCount } }
        }
        pullRequestReviewContributions(first: 100) @include(if: $withReviews) {
          ${PAGE_INFO}
          nodes { ${REVIEW_CONTRIBUTION_NODE} }
        }
      }
    }
  }
`;

export const REVIEW_CONTRIBUTIONS_PAGE_QUERY = `
  query ReviewContributionsPage($from: DateTime!, $to: DateTime!, $after: String) {
    viewer {
      contributionsCollection(from: $from, to: $to) {
        pullRequestReviewContributions(first: 100, after: $after) {
          ${PAGE_INFO}
          nodes { ${REVIEW_CONTRIBUTION_NODE} }
        }
      }
    }
  }
`;

/**
 * One month of one repository chunk in a single request: merged PRs (with
 * diff stats, commit count and first reviews), opened and closed-unmerged PR
 * counts, reviewed PRs and closed issues. Sections that
 * hit 100 results are continued with the *_PAGE_QUERY documents. The first
 * chunk of each month also carries that month's commits per repository: at
 * most 31 day-nodes per repository, so the nested connection never truncates.
 */
export const MONTH_SEARCH_QUERY = `
  query MonthSearch(
    $merged: String!
    $opened: String!
    $abandoned: String!
    $reviewed: String!
    $login: String!
    $issues: String!
    $withReviews: Boolean!
    $withIssues: Boolean!
    $withCommits: Boolean!
    $from: DateTime!
    $to: DateTime!
  ) {
    merged: search(type: ISSUE, first: 100, query: $merged) {
      issueCount
      ${PAGE_INFO}
      nodes { ${MERGED_PR_NODE} }
    }
    opened: search(type: ISSUE, first: 1, query: $opened) {
      issueCount
    }
    abandoned: search(type: ISSUE, first: 1, query: $abandoned) {
      issueCount
    }
    reviewed: search(type: ISSUE, first: 100, query: $reviewed) @include(if: $withReviews) {
      issueCount
      ${PAGE_INFO}
      nodes { ${REVIEWED_PR_NODE} }
    }
    issues: search(type: ISSUE, first: 100, query: $issues) @include(if: $withIssues) {
      issueCount
      ${PAGE_INFO}
      nodes { ${ISSUE_NODE} }
    }
    viewer @include(if: $withCommits) {
      contributionsCollection(from: $from, to: $to) {
        commitContributionsByRepository(maxRepositories: 100) {
          ${REPO_META}
          contributions(first: 31) {
            nodes { occurredAt commitCount }
          }
        }
      }
    }
  }
`;

export const MERGED_PAGE_QUERY = `
  query MergedPage($q: String!, $after: String) {
    search(type: ISSUE, first: 100, after: $after, query: $q) {
      issueCount
      ${PAGE_INFO}
      nodes { ${MERGED_PR_NODE} }
    }
  }
`;

export const REVIEWED_PAGE_QUERY = `
  query ReviewedPage($q: String!, $after: String, $login: String!) {
    search(type: ISSUE, first: 100, after: $after, query: $q) {
      issueCount
      ${PAGE_INFO}
      nodes { ${REVIEWED_PR_NODE} }
    }
  }
`;

export const ISSUES_PAGE_QUERY = `
  query IssuesPage($q: String!, $after: String) {
    search(type: ISSUE, first: 100, after: $after, query: $q) {
      issueCount
      ${PAGE_INFO}
      nodes { ${ISSUE_NODE} }
    }
  }
`;

/** Most merged PRs per `PR_DETAILS_QUERY`: 100 with these nested lists times out (HTTP 502). */
export const PR_DETAILS_BATCH = 25;

/**
 * The extended scan's details of the viewer's merged PRs, by node id (`docs/PAID.md`): review
 * states, threads, commit times (first 100), the last commit's check state, linked issues, the
 * description, the draft and force-push events and the merge commit (merge method). Asking
 * for the commit authors too costs 26 per batch, so commits on the viewer's PRs count as the
 * viewer's. Check results go in `PR_CHECKS_QUERY`: they need extra permissions.
 */
export const PR_DETAILS_QUERY = `
  query PrDetails($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on PullRequest {
        url
        bodyText
        closingIssuesReferences { totalCount }
        comments { totalCount }
        reviewThreads(first: 50) { totalCount nodes { isResolved } }
        reviews(first: 30) { nodes { state submittedAt author { __typename login } } }
        commits(first: 100) { nodes { commit { authoredDate } } }
        mergeCommit { authoredDate parents { totalCount } }
        lastCommit: commits(last: 1) { nodes { commit { authoredDate } } }
        timelineItems(
          first: 20
          itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, HEAD_REF_FORCE_PUSHED_EVENT]
        ) {
          nodes {
            __typename
            ... on ReadyForReviewEvent { createdAt }
          }
        }
      }
    }
  }
`;

/**
 * Merged PRs titled "Revert" in scope since a date, with the description that names the PR
 * they revert ("Reverts owner/repo#12", "Reverts #12"). One search per repository chunk.
 */
export const REVERTS_QUERY = `
  query Reverts($q: String!, $after: String) {
    search(type: ISSUE, first: 100, after: $after, query: $q) {
      issueCount
      ${PAGE_INFO}
      nodes { ... on PullRequest { bodyText repository { nameWithOwner } } }
    }
  }
`;

/**
 * The viewer's issue and PR conversation comments, newest page first (`before` walks back in
 * time). Only comments on other people's PRs in scope count as "comments given".
 */
export const COMMENTS_GIVEN_QUERY = `
  query CommentsGiven($before: String) {
    viewer {
      issueComments(last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes {
          createdAt
          pullRequest { author { login } repository { nameWithOwner } }
        }
      }
    }
  }
`;

/**
 * The last commit's check results of the viewer's merged PRs, by node id: the final state and
 * every check run attempt (flaky checks). Apart from `PR_DETAILS_QUERY` because a GitHub App
 * token needs Checks and Commit statuses (read) for it: without them GitHub answers with
 * errors, and the scan marks the checks as not fetched instead of reading them as none.
 */
export const PR_CHECKS_QUERY = `
  query PrChecks($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on PullRequest {
        url
        lastCommit: commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup { state }
              checkSuites(first: 10) {
                nodes {
                  checkRuns(first: 50, filterBy: { checkType: ALL }) { nodes { name conclusion } }
                }
              }
            }
          }
        }
      }
    }
  }
`;
