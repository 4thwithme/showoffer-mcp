import { mkdtemp, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_SCAN } from './fixture.ts';
import { reportFiles } from './output.ts';

const saved = process.env['SHOWOFFER_OUT'];
const made: string[] = [];

afterEach(async () => {
  if (saved === undefined) {
    delete process.env['SHOWOFFER_OUT'];
  } else {
    process.env['SHOWOFFER_OUT'] = saved;
  }
  await Promise.all(made.splice(0).map(async (d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(process.platform === 'win32')('report files', () => {
  it('keeps the folder and the files to their owner', async () => {
    const base = await mkdtemp(join(tmpdir(), 'so-out-'));
    made.push(base);
    process.env['SHOWOFFER_OUT'] = join(base, 'out');
    const r = await reportFiles(FIXTURE_SCAN, { format: 'card' });
    expect((await stat(join(base, 'out'))).mode & 0o777).toBe(0o700);
    expect((await stat(r.paths[0] ?? '')).mode & 0o777).toBe(0o600);
  }, 60_000);

  it('marks redacted files in their names', async () => {
    const base = await mkdtemp(join(tmpdir(), 'so-out-'));
    made.push(base);
    process.env['SHOWOFFER_OUT'] = join(base, 'out');
    const r = await reportFiles(FIXTURE_SCAN, { format: 'card', redact: true });
    expect(r.paths[0]).toMatch(/-redacted\.png$/);
  }, 60_000);

  it('refuses a folder that is a link', async () => {
    const base = await mkdtemp(join(tmpdir(), 'so-out-'));
    made.push(base);
    await symlink(tmpdir(), join(base, 'link'));
    process.env['SHOWOFFER_OUT'] = join(base, 'link');
    await expect(reportFiles(FIXTURE_SCAN, { format: 'card' })).rejects.toThrow(/not a folder/);
  });
});
