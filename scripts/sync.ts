/**
 * Copies the ShowOffer site's GitHub data layer (client/src/github in the main repository,
 * where this repository is the `mcp/` submodule) into src/github, rewriting the site's `@/github/`
 * imports to relative ones. Run inside the main repository: `pnpm mcp:sync`.
 *
 * The tests stay ours: they are not copied (the site's run in a browser test environment).
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { copiedSource, SITE_GITHUB_DIR, SYNCED_FILES } from './synced.ts';

if (!existsSync(SITE_GITHUB_DIR)) {
  process.stderr.write('No ../client/src/github: run this inside the main ShowOffer repository.\n');
  process.exit(1);
}
const site = (await readdir(SITE_GITHUB_DIR)).filter(
  (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts',
);
const missing = site.filter((f) => !SYNCED_FILES.includes(f));
if (missing.length > 0) {
  process.stderr.write(
    `New files in client/src/github, add them to SYNCED_FILES: ${missing.join(', ')}\n`,
  );
  process.exit(1);
}
for (const file of SYNCED_FILES) {
  const text = await readFile(join(SITE_GITHUB_DIR, file), 'utf8');
  await writeFile(join('src', 'github', file), copiedSource(text));
}
process.stderr.write(`Copied ${String(SYNCED_FILES.length)} files from client/src/github.\n`);
