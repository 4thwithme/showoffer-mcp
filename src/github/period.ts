import type { Period } from './types.ts';

export const MAX_PERIOD_DAYS = 365 * 5 + 1;

export type PeriodPresetId = '3m' | '6m' | '12m' | 'ytd' | '2y' | '5y';

export interface PeriodPreset {
  readonly id: PeriodPresetId;
  readonly label: string;
}

export const PERIOD_PRESETS: readonly PeriodPreset[] = [
  { id: '3m', label: 'Last 3 months' },
  { id: '6m', label: 'Last 6 months' },
  { id: '12m', label: 'Last 12 months' },
  { id: 'ytd', label: 'Year to date' },
  { id: '2y', label: 'Last 2 years' },
  { id: '5y', label: 'Last 5 years' },
];

export function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function parseIsoDate(s: string): Date {
  return new Date(`${s}T00:00:00.000Z`);
}

export function addDays(s: string, days: number): string {
  const d = parseIsoDate(s);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}

export function addMonths(s: string, months: number): string {
  const d = parseIsoDate(s);
  d.setUTCMonth(d.getUTCMonth() + months);
  return toIsoDate(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseIsoDate(b).getTime() - parseIsoDate(a).getTime()) / 86_400_000);
}

export function presetPeriod(id: PeriodPresetId, today: string = toIsoDate(new Date())): Period {
  switch (id) {
    case '3m':
      return { from: addDays(addMonths(today, -3), 1), to: today };
    case '6m':
      return { from: addDays(addMonths(today, -6), 1), to: today };
    case '12m':
      return { from: addDays(addMonths(today, -12), 1), to: today };
    case 'ytd':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case '2y':
      return { from: addDays(addMonths(today, -24), 1), to: today };
    case '5y':
      return { from: addDays(addMonths(today, -60), 1), to: today };
  }
}

/** Clamps a custom range to at most five years and never into the future. */
export function clampPeriod(p: Period, today: string = toIsoDate(new Date())): Period {
  const to = p.to > today ? today : p.to;
  let from = p.from > to ? to : p.from;
  if (daysBetween(from, to) + 1 > MAX_PERIOD_DAYS) {
    from = addDays(to, -(MAX_PERIOD_DAYS - 1));
  }
  return { from, to };
}

/** The equal-length period ending the day before `p.from`. */
export function previousPeriod(p: Period): Period {
  const len = daysBetween(p.from, p.to);
  const to = addDays(p.from, -1);
  return { from: addDays(to, -len), to };
}

/** YYYY-MM for every month touched by the period, in order. */
export function monthsIn(p: Period): string[] {
  const out: string[] = [];
  let cursor = `${p.from.slice(0, 7)}-01`;
  const end = `${p.to.slice(0, 7)}-01`;
  while (cursor <= end) {
    out.push(cursor.slice(0, 7));
    cursor = addMonths(cursor, 1);
  }
  return out;
}

/** Splits a period into consecutive windows of at most `maxDays` (GitHub's contributionsCollection takes ≤ 1 year). */
export function splitPeriod(p: Period, maxDays = 365): Period[] {
  const out: Period[] = [];
  let from = p.from;
  while (from <= p.to) {
    const to = addDays(from, maxDays - 1);
    out.push({ from, to: to > p.to ? p.to : to });
    from = addDays(to, 1);
  }
  return out;
}

/** Short human label, e.g. "Jan 2025 – Jun 2026". */
export function formatPeriod(p: Period): string {
  const fmt = (s: string): string =>
    parseIsoDate(s).toLocaleDateString('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return `${fmt(p.from)} – ${fmt(p.to)}`;
}
