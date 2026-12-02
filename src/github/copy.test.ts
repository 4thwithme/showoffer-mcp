import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { copiedSource, SITE_GITHUB_DIR, SYNCED_FILES } from '../../scripts/synced.ts';

/**
 * Inside the main repository (this repository as its `mcp/` submodule), the copy must match
 * the site's data layer, so the MCP report counts exactly what the site counts. Fix a failure
 * with `pnpm mcp:sync` from the main repository. Skipped in this repository on its own.
 */
describe.skipIf(!existsSync(SITE_GITHUB_DIR))('copy of the site data layer', () => {
  it.each(SYNCED_FILES)('%s matches client/src/github', (file) => {
    const site = readFileSync(new URL(file, `file://${SITE_GITHUB_DIR}`), 'utf8');
    const ours = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(ours).toBe(copiedSource(site));
  });
});
