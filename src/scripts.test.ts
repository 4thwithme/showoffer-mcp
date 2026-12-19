import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Synced from '../scripts/synced.ts';
import type * as ChildProcess from 'node:child_process';

/** The scripts run commands (npm, pnpm, git): here they are only written down. */
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof ChildProcess>()),
  execFileSync: vi.fn(),
}));

const site = vi.hoisted(() => ({ dir: '' }));

vi.mock('../scripts/synced.ts', async (original) => ({
  ...(await original<typeof Synced>()),
  get SITE_GITHUB_DIR() {
    return site.dir;
  },
}));

const home = process.cwd();
const realArgv = process.argv;
let dir = '';
let stderr = '';

/** Each test works in its own folder, so a script that deletes or writes touches nothing here. */
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'so-scripts-test-')));
  process.chdir(dir);
  vi.resetModules();
  vi.mocked(execFileSync).mockReset();
  stderr = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    stderr += String(s);
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${String(code)}`);
  });
});

afterEach(async () => {
  process.chdir(home);
  process.argv = realArgv;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function ran(): readonly string[] {
  return vi.mocked(execFileSync).mock.calls.map((c) => [c[0], ...(c[1] ?? [])].join(' '));
}

describe('release', () => {
  it('is a dry run unless --publish is given', async () => {
    process.argv = ['node', 'scripts/release.ts'];
    await import('../scripts/release.ts');
    expect(ran().at(-1)).toBe('npm publish --dry-run --access public');
    expect(ran().filter((c) => c.includes('publish'))).toHaveLength(1);
  });

  it('publishes last, after the type check, the tests and the build', async () => {
    process.argv = ['node', 'scripts/release.ts', '--publish'];
    await import('../scripts/release.ts');
    const steps = ran();
    const at = (part: string): number => steps.findIndex((c) => c.includes(part));
    expect(steps.at(-1)).toBe('npm publish --access public');
    expect(at('scripts/sync.ts')).toBeGreaterThan(-1);
    expect(at('tsc')).toBeGreaterThan(at('scripts/sync.ts'));
    expect(at('vitest run')).toBeGreaterThan(at('scripts/sync.ts'));
    expect(at('scripts/build.ts')).toBeGreaterThan(at('scripts/sync.ts'));
  });

  it('does not publish when a check fails', async () => {
    process.argv = ['node', 'scripts/release.ts', '--publish'];
    vi.mocked(execFileSync).mockImplementation((_, args) => {
      if (args?.includes('vitest') === true) {
        throw new Error('Command failed: vitest');
      }
      return '';
    });
    await expect(import('../scripts/release.ts')).rejects.toThrow('Command failed: vitest');
    expect(ran().some((c) => c.includes('publish'))).toBe(false);
  });
});

describe('mcpb', () => {
  const TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64-msvc', 'win32-arm64-msvc'];

  async function native(name: string, version: string, targets = TARGETS): Promise<void> {
    return put(
      `node_modules/${name}/package.json`,
      JSON.stringify({
        version,
        optionalDependencies: Object.fromEntries(targets.map((t) => [`${name}-${t}`, version])),
      }),
    );
  }

  /** A built package, as `scripts/build.ts` and the renderer build leave it. */
  beforeEach(async () => {
    await put('dist/cli.js', 'cli');
    await put('renderer/render.html', 'page');
    await put('assets/fonts/a.ttf', 'font');
    await put('LICENSE', 'MIT');
    await put('mcpb/icon.png', 'icon');
    await put('mcpb/manifest.json', JSON.stringify({ version: '1.2.3' }));
    await put(
      'package.json',
      JSON.stringify({ name: 'showoffer', version: '1.2.3', dependencies: { zod: '^4.0.0' } }),
    );
    await native('@napi-rs/keyring', '2.1.0');
    await native('@resvg/resvg-js', '2.6.0');
  });

  it('stages the built package with the native binaries of every platform, then packs it', async () => {
    await put('build/old.txt', 'left from the last run');
    await import('../scripts/mcpb.ts');
    const stage = join('build', 'mcpb');
    const pkg = JSON.parse(await readFile(join(stage, 'package.json'), 'utf8')) as {
      version: string;
      dependencies: Record<string, string>;
    };
    expect(pkg.version).toBe('1.2.3');
    expect(pkg.dependencies).toEqual({
      zod: '^4.0.0',
      ...Object.fromEntries(
        TARGETS.flatMap((t) => [
          [`@napi-rs/keyring-${t}`, '2.1.0'],
          [`@resvg/resvg-js-${t}`, '2.6.0'],
        ]),
      ),
    });
    for (const f of [
      'dist/cli.js',
      'renderer/render.html',
      'assets/fonts/a.ttf',
      'manifest.json',
    ]) {
      expect((await stat(join(stage, f))).isFile()).toBe(true);
    }
    await expect(stat('build/old.txt')).rejects.toThrow();
    expect(ran().map((c) => c.split(' ').slice(0, 4).join(' '))).toEqual([
      'npm install --omit=dev --force',
      'npx -y @anthropic-ai/mcpb@2.1.2 validate',
      'npx -y @anthropic-ai/mcpb@2.1.2 pack',
    ]);
    expect(vi.mocked(execFileSync).mock.calls[0]?.[2]).toMatchObject({ cwd: stage });
  });

  it('refuses to pack before the build', async () => {
    await rm('renderer', { recursive: true });
    await expect(import('../scripts/mcpb.ts')).rejects.toThrow('renderer/render.html is missing');
    expect(ran()).toEqual([]);
  });

  it('refuses a manifest of another version', async () => {
    await put('mcpb/manifest.json', JSON.stringify({ version: '1.2.2' }));
    await expect(import('../scripts/mcpb.ts')).rejects.toThrow('1.2.2, package.json is 1.2.3');
    expect(ran()).toEqual([]);
  });

  it('refuses a native package without a binary for a platform', async () => {
    await native('@resvg/resvg-js', '2.6.0', TARGETS.slice(0, 3));
    await expect(import('../scripts/mcpb.ts')).rejects.toThrow(
      'has no @resvg/resvg-js-win32-arm64-msvc binary',
    );
    expect(ran()).toEqual([]);
  });
});

describe('sync', () => {
  const FILES = [
    'aggregate',
    'client',
    'extended',
    'period',
    'queries',
    'redact',
    'retry',
    'types',
  ];

  beforeEach(async () => {
    site.dir = join(dir, 'site');
    await mkdir(join('src', 'github'), { recursive: true });
    for (const f of FILES) {
      await put(join(site.dir, `${f}.ts`), `import { x } from '@/github/types.ts'; // ${f}\n`);
    }
  });

  it('copies the files with relative imports, and leaves the tests', async () => {
    await put(join(site.dir, 'client.test.ts'), 'a test of the site');
    await import('../scripts/sync.ts');
    for (const f of FILES) {
      expect(await readFile(`src/github/${f}.ts`, 'utf8')).toBe(
        `import { x } from './types.ts'; // ${f}\n`,
      );
    }
    await expect(stat('src/github/client.test.ts')).rejects.toThrow();
    expect(stderr).toContain('Copied 8 files');
  });

  it('stops at a new file that nobody listed, before it copies anything', async () => {
    await put(join(site.dir, 'brand-new.ts'), '');
    await expect(import('../scripts/sync.ts')).rejects.toThrow('exit 1');
    expect(stderr).toContain('brand-new.ts');
    await expect(stat('src/github/client.ts')).rejects.toThrow();
  });

  it('says where to run it when the site is not there', async () => {
    site.dir = join(dir, 'nowhere');
    await expect(import('../scripts/sync.ts')).rejects.toThrow('exit 1');
    expect(stderr).toContain('run this inside the main');
  });
});

describe('build', () => {
  it('bundles our code into one program and leaves npm packages as imports', async () => {
    await put('src/cli.ts', "import { z } from 'zod';\nimport { a } from './a.ts';\nz.parse(a);\n");
    await put('src/a.ts', "export const a: string = 'our own code';\n");
    await put('src/action.ts', "import { a } from './a.ts';\nconsole.log(a);\n");
    await put('dist/old.js', 'left from the last build');
    await import('../scripts/build.ts');
    const cli = await readFile('dist/cli.js', 'utf8');
    expect(cli.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(cli).toContain('our own code');
    expect(cli).toMatch(/from "zod"/);
    expect(await readFile('dist/action.js', 'utf8')).toContain('our own code');
    await expect(stat('dist/old.js')).rejects.toThrow();
    if (process.platform !== 'win32') {
      expect((await stat('dist/cli.js')).mode & 0o777).toBe(0o755);
    }
  });
});
