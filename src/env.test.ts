import { describe, expect, it } from 'vitest';

import { envValue, ownValue } from './env.ts';

describe('envValue', () => {
  it('returns a set value, trimmed', () => {
    expect(envValue({ A: ' x ' }, 'A')).toBe('x');
  });

  it('treats unset, blank and unfilled placeholders as unset', () => {
    expect(envValue({}, 'A')).toBeUndefined();
    expect(envValue({ A: '  ' }, 'A')).toBeUndefined();
    expect(envValue({ A: '${user_config.github_token}' }, 'A')).toBeUndefined();
  });

  it('keeps a value that only contains a placeholder-like part', () => {
    expect(envValue({ A: '/home/${x}/out' }, 'A')).toBe('/home/${x}/out');
  });
});

describe('ownValue', () => {
  it('takes the new name first, then the name of the old package', () => {
    expect(ownValue({ HIGHR_OUT: '/new', SHOWOFFER_OUT: '/old' }, 'OUT')).toBe('/new');
    expect(ownValue({ SHOWOFFER_CHROME: '/old' }, 'CHROME')).toBe('/old');
    expect(ownValue({ HIGHR_OUT: ' ', SHOWOFFER_OUT: '/old' }, 'OUT')).toBe('/old');
    expect(ownValue({}, 'OUT')).toBeUndefined();
  });
});
