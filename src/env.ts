/**
 * One setting from the environment, or `undefined` when it is unset, blank or a placeholder a host
 * did not fill (Claude Desktop passes `${user_config.x}` as is when the person left `x` empty).
 */
export function envValue(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key]?.trim() ?? '';
  return value === '' || /^\$\{[^}]*\}$/.test(value) ? undefined : value;
}

/**
 * One of our own settings, `HIGHR_<name>`. The package was `showoffer` until 0.1.9, so the old
 * `SHOWOFFER_<name>` in a client config still counts when the new one is not set.
 */
export function ownValue(
  env: Readonly<Record<string, string | undefined>>,
  name: 'OUT' | 'CHROME',
): string | undefined {
  return envValue(env, `HIGHR_${name}`) ?? envValue(env, `SHOWOFFER_${name}`);
}
