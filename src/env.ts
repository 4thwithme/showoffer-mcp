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
