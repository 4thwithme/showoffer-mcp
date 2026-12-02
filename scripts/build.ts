/**
 * Bundles src/cli.ts into dist/cli.js: our code in one file, npm dependencies left as imports
 * (the native ones, resvg and keyring, cannot be bundled).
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
