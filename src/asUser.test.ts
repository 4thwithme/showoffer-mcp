import { describe, expect, it, vi } from 'vitest';

import { asUser } from './asUser.ts';
import * as queries from './github/queries.ts';

import type { GraphqlFn } from './github/client.ts';

function transport(): { fn: GraphqlFn; spy: ReturnType<typeof vi.fn> } {
  const spy = vi.fn().mockResolvedValue({ ok: true });
  return { fn: spy as unknown as GraphqlFn, spy };
}

describe('asUser', () => {
  it('reads the named person in every query of the scan, and changes nothing else', async () => {
    for (const query of Object.values(queries).filter((q) => typeof q === 'string')) {
      const { fn, spy } = transport();
      await asUser('octo-cat', fn)(query, { after: null });
      const sent = String(spy.mock.calls[0]?.[0]);
      expect(sent).not.toMatch(/\bviewer\s*(\{|@)/);
      expect(sent.replaceAll('viewer: user(login: "octo-cat")', 'viewer')).toBe(query);
      expect(spy.mock.calls[0]?.[1]).toEqual({ after: null });
    }
  });

  it('keeps the condition of the month search', async () => {
    const { fn, spy } = transport();
    await asUser('octocat', fn)(queries.MONTH_SEARCH_QUERY);
    expect(spy.mock.calls[0]?.[0]).toContain(
      'viewer: user(login: "octocat") @include(if: $withCommits) {',
    );
  });

  it.each(['', 'a") { x }', '-a', 'a--b', 'a'.repeat(40)])('refuses the login %j', (login) => {
    expect(() => asUser(login)).toThrow('GitHub login');
  });
});
