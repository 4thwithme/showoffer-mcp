import type { PeriodStats } from './github/types.ts';

/** Which way of change is better; `neutral` when neither (size of the work, a mix). */
export type Better = 'up' | 'down' | 'neutral';

export type MetricUnit = 'count' | 'hours' | 'lines' | 'files' | 'percent';

export interface MetricDef {
  readonly name: string;
  readonly label: string;
  readonly unit: MetricUnit;
  readonly better: Better;
  /** What it counts, in the words of docs/METRICS.md. */
  readonly definition: string;
  /** What to keep in mind when reading it. */
  readonly caveat: string;
  readonly value: (s: PeriodStats) => number | null;
}

/** Share of the viewer's closed PRs that were merged, null when none closed. */
function mergeRate(s: PeriodStats): number | null {
  const closed = s.totals.prsMerged + s.totals.prsClosedUnmerged;
  return closed === 0 ? null : (100 * s.totals.prsMerged) / closed;
}

/** The metrics the MCP server reports, in report order. Definitions follow docs/METRICS.md. */
export const METRICS: readonly MetricDef[] = [
  {
    name: 'prsMerged',
    label: 'PRs merged',
    unit: 'count',
    better: 'up',
    definition: 'Your pull requests merged in the period.',
    caveat: 'Counts PRs, not their size: ten small PRs count more than one big one.',
    value: (s) => s.totals.prsMerged,
  },
  {
    name: 'reviews',
    label: 'PRs reviewed',
    unit: 'count',
    better: 'up',
    definition:
      "Distinct pull requests by others that you reviewed, by the month of the PR's last update.",
    caveat: 'PRs, not review events: three reviews on one PR count once.',
    value: (s) => s.totals.reviews,
  },
  {
    name: 'medianHoursToMerge',
    label: 'Time to merge',
    unit: 'hours',
    better: 'down',
    definition: 'Median hours from opening one of your PRs to its merge.',
    caveat: 'Wall-clock hours, weekends included.',
    value: (s) => s.medianHoursToMerge,
  },
  {
    name: 'medianHoursToFirstReview',
    label: 'First review',
    unit: 'hours',
    better: 'down',
    definition:
      'Median hours from opening one of your merged PRs to the first review by someone else.',
    caveat: 'PRs nobody else reviewed are left out.',
    value: (s) => s.medianHoursToFirstReview,
  },
  {
    name: 'medianReviewResponseHours',
    label: 'Review response',
    unit: 'hours',
    better: 'down',
    definition: "Median hours from a teammate's PR being opened to your first review on it.",
    caveat: 'Measured from PR creation, not from the review request.',
    value: (s) => s.medianReviewResponseHours,
  },
  {
    name: 'medianPrSize',
    label: 'PR size',
    unit: 'lines',
    better: 'down',
    definition: 'Median lines added plus deleted of your merged PRs.',
    caveat: 'Generated files and lockfiles count.',
    value: (s) => s.medianPrSize,
  },
  {
    name: 'mergeRate',
    label: 'Merge rate',
    unit: 'percent',
    better: 'up',
    definition: 'Share of your closed PRs that were merged rather than closed unmerged.',
    caveat: 'A PR closed in the period counts even when it was opened earlier.',
    value: mergeRate,
  },
  {
    name: 'commits',
    label: 'Commits',
    unit: 'count',
    better: 'up',
    definition: 'Default-branch commits GitHub attributes to you in the scoped repositories.',
    caveat: 'At most 100 repositories per month.',
    value: (s) => s.totals.commits,
  },
  {
    name: 'activeDays',
    label: 'Active days',
    unit: 'count',
    better: 'up',
    definition: 'Days with at least one contribution on your GitHub calendar.',
    caveat: 'The calendar covers all of GitHub, not only the chosen repositories.',
    value: (s) => s.totals.activeDays,
  },
  {
    name: 'prsClosedUnmerged',
    label: 'Abandoned PRs',
    unit: 'count',
    better: 'down',
    definition: 'Your PRs closed without merging in the period.',
    caveat: 'Counted by close date.',
    value: (s) => s.totals.prsClosedUnmerged,
  },
  {
    name: 'medianPrFiles',
    label: 'Files per PR',
    unit: 'files',
    better: 'down',
    definition: 'Median changed files of your merged PRs.',
    caveat: 'Renames count as changed files.',
    value: (s) => s.medianPrFiles,
  },
  {
    name: 'longestStreak',
    label: 'Longest streak',
    unit: 'count',
    better: 'neutral',
    definition: 'Longest run of consecutive days with a contribution.',
    caveat: 'A long streak can mean weekend work; read it with care.',
    value: (s) => s.totals.longestStreak,
  },
];

export function findMetric(name: string): MetricDef | undefined {
  const key = name.toLowerCase().replace(/[^a-z]/g, '');
  return METRICS.find(
    (m) => m.name.toLowerCase() === key || m.label.toLowerCase().replace(/[^a-z]/g, '') === key,
  );
}

/** Relative change in percent, null when there is nothing to compare. */
export function changePercent(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before === 0) {
    return null;
  }
  return (100 * (now - before)) / before;
}

/** Good, bad or neither for a change in this metric's better direction. */
export function changeTone(def: MetricDef, change: number | null): 'good' | 'bad' | 'neutral' {
  if (change === null || def.better === 'neutral' || Math.abs(change) < 1) {
    return 'neutral';
  }
  const improved = def.better === 'up' ? change > 0 : change < 0;
  return improved ? 'good' : 'bad';
}

export function formatValue(def: MetricDef, v: number | null): string {
  if (v === null) {
    return '–';
  }
  switch (def.unit) {
    case 'hours':
      if (v < 1) {
        return `${String(Math.round(v * 60))} min`;
      }
      return v < 48 ? `${v.toFixed(v < 10 ? 1 : 0)} h` : `${(v / 24).toFixed(1)} d`;
    case 'percent':
      return `${v.toFixed(0)}%`;
    case 'lines':
    case 'files':
    case 'count':
      return Math.round(v).toLocaleString('en-US');
  }
}

export function formatChange(change: number | null): string {
  if (change === null) {
    return 'no comparison';
  }
  const sign = change > 0 ? '+' : '';
  return `${sign}${change.toFixed(0)}% vs before`;
}
