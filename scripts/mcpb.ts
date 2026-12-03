/**
 * Packs the Claude Desktop extension `build/showoffer.mcpb` from the built package (run after
 * `scripts/build.ts` and the renderer build): `mcpb/manifest.json`, the icon, `dist`, `assets`,
 * `renderer` and the production dependencies, with the native keyring and resvg binaries for every
 * platform Claude Desktop runs on, so one file installs on macOS and Windows.
 *
 *   node scripts/mcpb.ts
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MCPB_CLI = '@anthropic-ai/mcpb@2.1.2';
/** Claude Desktop runs on macOS and Windows; these are the native binaries it can load there. */
const TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64-msvc', 'win32-arm64-msvc'] as const;
const NATIVE = ['@napi-rs/keyring', '@resvg/resvg-js'] as const;

interface Pkg {
  readonly name: string;
  readonly version: string;
  readonly dependencies: Readonly<Record<string, string>>;
}

function run(cmd: string, args: readonly string[], cwd = '.'): void {
  process.stderr.write(`$ ${cmd} ${args.join(' ')}\n`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd });
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

for (const need of ['dist/cli.js', 'renderer/render.html']) {
  if (!existsSync(need)) {
    throw new Error(`${need} is missing: run the build first (pnpm mcp:build in the main repo).`);
  }
}

const pkg = readJson('package.json') as Pkg;
const manifest = readJson('mcpb/manifest.json') as { version: string };
if (manifest.version !== pkg.version) {
  throw new Error(`mcpb/manifest.json is ${manifest.version}, package.json is ${pkg.version}.`);
}

const stage = join('build', 'mcpb');
rmSync('build', { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const item of ['dist', 'assets', 'renderer', 'LICENSE']) {
  cpSync(item, join(stage, item), { recursive: true });
}
cpSync('mcpb/manifest.json', join(stage, 'manifest.json'));
cpSync('mcpb/icon.png', join(stage, 'icon.png'));

// Each native package names its platform binaries as optional dependencies of one version; npm
// installs only this machine's, so the others are listed here and installed past the platform check.
const natives: Record<string, string> = {};
for (const name of NATIVE) {
  const own = readJson(join('node_modules', name, 'package.json')) as {
    version: string;
    optionalDependencies?: Record<string, string>;
  };
  for (const target of TARGETS) {
    const bin = `${name}-${target}`;
    const version = own.optionalDependencies?.[bin];
    if (version === undefined) {
      throw new Error(`${name} ${own.version} has no ${bin} binary.`);
    }
    natives[bin] = version;
  }
}
writeFileSync(
  join(stage, 'package.json'),
  `${JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      private: true,
      type: 'module',
      dependencies: { ...pkg.dependencies, ...natives },
    },
    null,
    2,
  )}\n`,
);
run(
  'npm',
  ['install', '--omit=dev', '--force', '--no-audit', '--no-fund', '--no-package-lock'],
  stage,
);

run('npx', ['-y', MCPB_CLI, 'validate', join(stage, 'manifest.json')]);
run('npx', ['-y', MCPB_CLI, 'pack', stage, join('build', 'showoffer.mcpb')]);
