import type {
  PeriodStats,
  PullRequestSummary,
  RepoStats,
  ScanResult,
  ScanScope,
} from './types.ts';

interface Aliases {
  readonly repo: (nameWithOwner: string) => string;
  readonly isPrivate: (nameWithOwner: string) => boolean;
  /** Another person's login → "person-N", the same N everywhere in the scan. */
  readonly person: (login: string) => string;
}

function splitName(nameWithOwner: string): readonly [string, string] {
  const slash = nameWithOwner.indexOf('/');
  if (slash === -1) {
    return ['', nameWithOwner];
  }
  return [nameWithOwner.slice(0, slash), nameWithOwner.slice(slash + 1)];
}

/**
 * One alias table for the whole scan, so a repository keeps the same alias in
 * the current and previous period, the PR list and the scope.
 */
function buildAliases(scan: ScanResult): Aliases {
  const viewer = scan.viewer.login.toLowerCase();
  const privateRepos = new Set<string>();
  const allRepos = [...scan.current.repos, ...(scan.previous?.repos ?? [])];
  for (const r of allRepos) {
    if (r.isPrivate) {
      privateRepos.add(r.nameWithOwner);
    }
  }
  const orgAlias = new Map<string, string>();
  const repoAlias = new Map<string, string>();

  const owner = (login: string): string => {
    if (login === '' || login.toLowerCase() === viewer) {
      return login;
    }
    const known = orgAlias.get(login.toLowerCase());
    if (known !== undefined) {
      return known;
    }
    const alias = `org-${String(orgAlias.size + 1)}`;
    orgAlias.set(login.toLowerCase(), alias);
    return alias;
  };

  const repo = (nameWithOwner: string): string => {
    const known = repoAlias.get(nameWithOwner);
    if (known !== undefined) {
      return known;
    }
    const [o, name] = splitName(nameWithOwner);
    const privateCount = [...repoAlias.keys()].filter((k) => privateRepos.has(k)).length;
    const shownName = privateRepos.has(nameWithOwner)
      ? `private-repo-${String(privateCount + 1)}`
      : name;
    const shownOwner = owner(o);
    const alias = shownOwner === '' ? shownName : `${shownOwner}/${shownName}`;
    repoAlias.set(nameWithOwner, alias);
    return alias;
  };

  // Assign in a stable order: current repos by rank, then anything else.
  for (const r of allRepos) {
    repo(r.nameWithOwner);
  }
  for (const n of scan.scope.repos) {
    repo(n);
  }

  const people = new Map<string, string>();
  const person = (login: string): string => {
    const key = login.toLowerCase();
    const known = people.get(key);
    if (known !== undefined) {
      return known;
    }
    const alias = `person-${String(people.size + 1)}`;
    people.set(key, alias);
    return alias;
  };
  // Stable order: the current period's lists first, top people first.
  for (const p of [scan.current, scan.previous]) {
    for (const x of [...(p?.people.reviewedBy ?? []), ...(p?.people.reviewedFor ?? [])]) {
      person(x.login);
    }
  }

  return { repo, isPrivate: (n) => privateRepos.has(n), person };
}

function redactRepo(r: RepoStats, a: Aliases): RepoStats {
  return { ...r, nameWithOwner: a.repo(r.nameWithOwner) };
}

function redactPr(pr: PullRequestSummary, a: Aliases): PullRequestSummary {
  const alias = a.repo(pr.repo);
  const hidden = a.isPrivate(pr.repo);
  return {
    ...pr,
    repo: alias,
    title: hidden ? `Change #${String(pr.number)} in ${alias}` : pr.title,
    url: alias === pr.repo ? pr.url : '',
  };
}

function redactPeriod(p: PeriodStats, a: Aliases): PeriodStats {
  return {
    ...p,
    repos: p.repos.map((r) => redactRepo(r, a)),
    biggestPRs: p.biggestPRs.map((pr) => redactPr(pr, a)),
    people: {
      reviewedFor: p.people.reviewedFor.map((x) => ({
        ...x,
        login: a.person(x.login),
        avatarUrl: '',
      })),
      reviewedBy: p.people.reviewedBy.map((x) => ({
        ...x,
        login: a.person(x.login),
        avatarUrl: '',
      })),
    },
  };
}

function redactScope(s: ScanScope, a: Aliases): ScanScope {
  return { ...s, repos: s.repos.map((n) => a.repo(n)) };
}

/**
 * A copy of the scan safe to share: private repository names become
 * "private-repo-N", organisation logins become "org-N", private PR titles and
 * links are replaced, other people's logins become "person-N", and the viewer's company is dropped. Counts are untouched.
 */
export function redactScan(scan: ScanResult): ScanResult {
  const a = buildAliases(scan);
  return {
    ...scan,
    viewer: { ...scan.viewer, company: null },
    scope: redactScope(scan.scope, a),
    current: redactPeriod(scan.current, a),
    previous: scan.previous === null ? null : redactPeriod(scan.previous, a),
  };
}
