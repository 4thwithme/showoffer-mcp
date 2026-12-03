import { fileURLToPath } from 'node:url';

/** The site's data layer, when this repository is the main repository's `mcp/` submodule. */
export const SITE_GITHUB_DIR = fileURLToPath(new URL('../../client/src/github/', import.meta.url));

/** The files src/github copies from the site, unchanged but for the imports. */
export const SYNCED_FILES: readonly string[] = [
  'aggregate.ts',
  'client.ts',
  'extended.ts',
  'period.ts',
  'queries.ts',
  'redact.ts',
  'retry.ts',
  'types.ts',
];

/** The site's `@/github/x.ts` imports as `./x.ts`. */
export function copiedSource(siteText: string): string {
  return siteText.replace(/'@\/github\/([a-z]+)\.ts'/g, "'./$1.ts'");
}
