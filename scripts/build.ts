/**
 * Bundles src/cli.ts into dist/cli.js: our code in one file, npm dependencies left as imports
 * (the native ones, resvg and keyring, cannot be bundled). And src/action.ts into dist/action.js
 * with its dependencies inside: the GitHub Action runs it without installing anything.
 */
import { chmod, rm } from 'node:fs/promises';

import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'none',
});
await chmod('dist/cli.js', 0o755);
await build({
  entryPoints: ['src/action.ts'],
  outfile: 'dist/action.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'inline',
});
