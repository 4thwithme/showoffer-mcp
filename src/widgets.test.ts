import { describe, expect, it } from 'vitest';

import { DEFAULT_WIDGETS, parseWidgets } from './widgets.ts';

describe('parseWidgets', () => {
  it('reads ids and sizes, with commas, spaces or new lines', () => {
    expect(parseWidgets('kpi-prs:s, profile-radar\n calendar:L')).toEqual([
      { id: 'kpi-prs', size: 'S' },
      { id: 'profile-radar' },
      { id: 'calendar', size: 'L' },
    ]);
  });

  it('reads the default list', () => {
    expect(parseWidgets(DEFAULT_WIDGETS)).toHaveLength(16);
  });

  it.each([
    ['../x', 'not a widget'],
    ['a:S:M', 'not a widget'],
    ['kpi-prs:HUGE', 'no such size'],
    ['calendar calendar:L', 'twice'],
    [' , ', 'No widgets'],
  ])('refuses %j', (text, message) => {
    expect(() => parseWidgets(text)).toThrow(message);
  });
});
