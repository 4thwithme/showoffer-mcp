import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts/branch.sh');
const ID = ['-c', 'user.name=a', '-c', 'user.email=a@a.test'];

let dir = '';
let remote = '';
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function run(mode: 'check' | 'push', branch: string): { ok: boolean; out: string } {
  const r = spawnSync('bash', [SCRIPT, mode], {
    encoding: 'utf8',
    env: {
      ...process.env,
      BRANCH: branch,
      WORKFLOW_BRANCH: 'trunk',
      PUSH_TOKEN: 'fake',
      HIGHR_OUT: join(dir, 'images'),
      HIGHR_REMOTE: remote,
    },
  });
  return { ok: r.status === 0, out: r.stdout + r.stderr };
}

/** A new set of images, as a run leaves them. */
async function images(text: string): Promise<void> {
  await rm(join(dir, 'images'), { recursive: true, force: true });
  await mkdir(join(dir, 'images'));
  await writeFile(join(dir, 'images', 'a.png'), text);
}

async function work(branch: string, ...messages: string[]): Promise<void> {
  const repo = await mkdtemp(join(dir, 'work-'));
  git(repo, 'init', '-q', '-b', branch);
  for (const m of messages) {
    await writeFile(join(repo, 'app.js'), m);
    git(repo, 'add', '.');
    git(repo, ...ID, 'commit', '-q', '-m', m);
  }
  git(repo, 'push', '-q', remote, branch);
}

describe.skipIf(process.platform === 'win32')('branch.sh', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'so-branch-'));
    remote = join(dir, 'remote.git');
    git(dir, 'init', '-q', '--bare', remote);
    await images('one');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('makes the branch, and replaces it on the next run', async () => {
    expect(run('check', 'highr-widgets').ok).toBe(true);
    expect(run('push', 'highr-widgets').ok).toBe(true);
    await images('two');
    expect(run('push', 'highr-widgets').ok).toBe(true);
    expect(git(remote, 'show', 'highr-widgets:a.png')).toBe('two');
    expect(git(remote, 'rev-list', '--count', 'highr-widgets')).toBe('1');
  });

  it.each([
    ['one commit of other work', ['real work']],
    ['a history that ends with our message', ['real work', 'Update Highr widgets']],
  ])('never replaces %s', async (_, messages) => {
    await work('develop', ...messages);
    const before = git(remote, 'rev-parse', 'develop');
    for (const mode of ['check', 'push'] as const) {
      const r = run(mode, 'develop');
      expect(r.ok).toBe(false);
      expect(r.out).toContain('holds other work');
    }
    expect(git(remote, 'rev-parse', 'develop')).toBe(before);
  });

  it.each(['', 'main', 'master', 'trunk', '--all', 'a b', 'a..b'])(
    'refuses the name %j',
    (name) => {
      expect(run('check', name).ok).toBe(false);
    },
  );
});
