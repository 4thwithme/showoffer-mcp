/**
 * Release from the main repository: build the site's report renderer, copy the site's data
 * layer, check, build, pack, and with
 * `--publish` push the package `showoffer` to npm. Without it, a dry run that shows the files.
 *
 *   pnpm mcp:release            dry run
 *   pnpm mcp:release --publish  npm publish (needs `npm login`; npm asks for your 2FA code)
 */
import { execFileSync } from 'node:child_process';

const publish = process.argv.includes('--publish');

function run(cmd: string, args: readonly string[]): void {
  process.stderr.write(`$ ${cmd} ${args.join(' ')}\n`);
  execFileSync(cmd, args, { stdio: 'inherit' });
}

run('pnpm', ['--dir', '..', '--filter', '@showoffer/client', 'mcp:renderer']);
run('node', ['scripts/sync.ts']);
run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json']);
run('pnpm', ['exec', 'vitest', 'run']);
run('node', ['scripts/build.ts']);
run('node', ['dist/cli.js', '--version']);
// The GitHub Action runs only the package whose hash is in action.yml: a package that differs from
// the committed hash must not go out. Commit the new action.yml, then release.
run('node', ['scripts/pin.ts']);
run('git', ['diff', '--exit-code', '--', 'action.yml']);
run(
  'npm',
  publish ? ['publish', '--access', 'public'] : ['publish', '--dry-run', '--access', 'public'],
);
