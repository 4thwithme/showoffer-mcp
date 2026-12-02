import {
  clampPeriod,
  daysBetween,
  MAX_PERIOD_DAYS,
  monthsIn,
  presetPeriod,
  previousPeriod,
  splitPeriod,
} from './period.ts';

describe('period helpers', () => {
  it('builds presets ending today', () => {
    expect(presetPeriod('12m', '2026-10-31')).toEqual({ from: '2025-11-01', to: '2026-10-31' });
    expect(presetPeriod('ytd', '2026-10-31')).toEqual({ from: '2026-01-01', to: '2026-10-31' });
  });
  it('clamps to five years and never into the future', () => {
    const p = clampPeriod({ from: '2010-01-01', to: '2030-01-01' }, '2026-10-31');
    expect(p.to).toBe('2026-10-31');
    expect(daysBetween(p.from, p.to) + 1).toBe(MAX_PERIOD_DAYS);
    expect(p.from.startsWith('2021-1')).toBe(true);
  });
  it('computes the equal-length previous period', () => {
    expect(previousPeriod({ from: '2026-01-01', to: '2026-06-30' })).toEqual({
      from: '2025-07-04',
      to: '2025-12-31',
    });
  });
  it('lists months and splits long periods into ≤ 1-year windows', () => {
    expect(monthsIn({ from: '2026-01-15', to: '2026-03-02' })).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
    ]);
    const parts = splitPeriod({ from: '2024-01-01', to: '2026-06-30' });
    expect(parts).toHaveLength(3);
    expect(parts[0]).toEqual({ from: '2024-01-01', to: '2024-12-30' });
    expect(parts[2]?.to).toBe('2026-06-30');
  });
});
