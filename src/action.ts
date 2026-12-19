/**
 * The program of the GitHub Action (`action.yml`), built into `dist/action.js` with everything it
 * needs inside: the Action installs no packages, so no other code runs next to the token. The
 * same as `showoffer render`, but with the token only from GITHUB_TOKEN, and a log made for
 * everyone to read.
 */
import { envValue } from './env.ts';
import { runRender } from './readme.ts';

const say = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

runRender(process.argv.slice(2), say, {
  publicLog: true,
  token: async () => {
    const token = envValue(process.env, 'GITHUB_TOKEN');
    if (token === undefined) {
      throw new Error('No token: GITHUB_TOKEN is empty.');
    }
    return Promise.resolve(token);
  },
}).catch((err: unknown) => {
  say(err instanceof Error ? err.message : 'The drawing failed.');
  process.exitCode = 1;
});
