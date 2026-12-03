import { describe, expect, it } from 'vitest';

import { FIXTURE_SCAN } from './fixture.ts';
import { redactScan } from './github/redact.ts';

import type { RepoStats, ScanResult } from './github/types.ts';

const repo = (nameWithOwner: string, isPrivate: boolean): RepoStats => ({
  nameWithOwner,
  primaryLanguage: 'Go',
  isPrivate,
  prsMerged: 12,
  reviews: 30,
  issuesClosed: 1,
  commits: 80,
  additions: 900,
  deletions: 300,
});

/** The fixture with one private company repository, one public one and a company. */
const SCAN: ScanResult = {
  ...FIXTURE_SCAN,
  viewer: { ...FIXTURE_SCAN.viewer, company: 'Secret Corp' },
  scope: { ...FIXTURE_SCAN.scope, repos: ['secretcorp/billing-engine', 'opensrc/widgets'] },
  current: {
    ...FIXTURE_SCAN.current,
    repos: [repo('secretcorp/billing-engine', true), repo('opensrc/widgets', false)],
  },
};

describe('redactScan (copied from the site)', () => {
  const red = redactScan(SCAN);
  const text = JSON.stringify(red);

  it('hides private repository names, organisations and the company', () => {
    expect(text).not.toContain('billing-engine');
    expect(text).not.toContain('secretcorp');
    expect(text).not.toContain('Secret Corp');
    expect(red.current.repos.map((r) => r.nameWithOwner)).toEqual([
      'org-1/private-repo-1',
      'org-2/widgets',
    ]);
  });

  it('keeps every count', () => {
    expect(red.current.totals).toEqual(SCAN.current.totals);
    expect(red.current.repos.map((r) => r.prsMerged)).toEqual([12, 12]);
  });
});
