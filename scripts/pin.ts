/**
 * Writes the version and the hash of the npm package into action.yml: the Action runs only the
 * package with this hash. Run it after `build.ts`, before the release commit; `npm pack` makes
 * the same file each time, so the hash is the one npm will serve.
 */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
const [pack] = JSON.parse(out) as { version: string; integrity: string }[];
if (pack?.integrity.startsWith('sha512-') !== true) {
  throw new Error('npm pack gave no sha512.');
}
const hex = Buffer.from(pack.integrity.slice('sha512-'.length), 'base64').toString('hex');
const text = await readFile('action.yml', 'utf8');
const pinned = text
  .replace(/^( +VERSION: ).*$/m, `$1${pack.version}`)
  .replace(/^( +SHA512: ).*$/m, `$1${hex}`);
if (!pinned.includes(hex)) {
  throw new Error('action.yml has no SHA512 line.');
}
await writeFile('action.yml', pinned);
process.stderr.write(`action.yml runs showoffer ${pack.version}, sha512 ${hex.slice(0, 12)}...\n`);
