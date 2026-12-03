import { describe, expect, it } from 'vitest';

import { envValue } from './env.ts';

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
