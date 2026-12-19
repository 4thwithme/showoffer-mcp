import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { asUser } from './asUser.ts';
import { loadCatalog, PRESET_NAMES, presetStyle } from './catalog.ts';
import { GitHubRequestError } from './github/client.ts';
import { redactScan } from './github/redact.ts';
import { renderWidgets, type ThemeName, type WidgetImage } from './pages.ts';
import { runScan } from './scan.ts';
import { DEFAULT_WIDGETS, parseWidgets } from './widgets.ts';

import type { GraphqlFn } from './github/client.ts';
import type { PeriodPresetId } from './github/period.ts';
import type { ScanResult } from './github/types.ts';

const PERIODS = ['3m', '6m', '12m', 'ytd', '2y', '5y'] as const satisfies readonly PeriodPresetId[];

/** `auto` draws both, and GitHub shows the one that fits the reader's own theme. */
const THEMES = ['auto', 'light', 'dark'] as const;

export const RENDER_USAGE = `Usage: highr render [options]
  --widgets  id or id:size, separated by commas (default: the report page)
  --user     the GitHub login to read (default: the owner of the token)
  --period   ${PERIODS.join(', ')} (default 12m)
  --preset   ${PRESET_NAMES.join(', ')} (default standard)
  --theme    ${THEMES.join(', ')} (default auto: both, the reader's GitHub theme picks one)
  --out      folder for the images (default ./highr)
  --base-url where the images will be, for the README lines
  --no-legends  leave out the line under each widget
  --show-names  show private repository, organization and people names (hidden by default)`;

/** Where the images lead; tagged, so visits from READMEs can be counted. */
export const README_LINK =
  'https://highr.tech/?utm_source=github&utm_medium=readme&utm_campaign=widgets';

/** How to get the widgets: the guide of the GitHub Action. */
export const ACTION_LINK = 'https://github.com/highr-tech/showoffer-mcp#github-readme-widgets';

function oneOf<T extends string>(name: string, value: string, all: readonly T[]): T {
  const found = all.find((x) => x === value);
  if (found === undefined) {
    throw new Error(`--${name} must be one of: ${all.join(', ')}.`);
  }
  return found;
}

/** The image file of a widget: the dark one carries its theme when there are two. */
function fileName(id: string, theme: ThemeName, themes: readonly ThemeName[]): string {
  return themes.length > 1 && theme === 'dark' ? `${id}-dark.png` : `${id}.png`;
}

/** The README lines: the images side by side, two in a row, each a link to the site, then where they come from. */
export function readmeSnippet(
  images: readonly Pick<WidgetImage, 'id' | 'width'>[],
  titles: ReadonlyMap<string, string>,
  baseUrl: string,
  themes: readonly ThemeName[] = ['light'],
): string {
  const base = baseUrl.replace(/\/+$/, '');
  const lines = images.map((w) => {
    const img = `<img src="${base}/${w.id}.png" width="${w.width > 400 ? '98' : '49'}%" alt="${titles.get(w.id) ?? w.id}">`;
    const picture =
      themes.length > 1
        ? `<picture><source media="(prefers-color-scheme: dark)" srcset="${base}/${fileName(w.id, 'dark', themes)}">${img}</picture>`
        : img;
    // One link per image: a link around them all underlines the gaps between them.
    return `<a href="${README_LINK}">${picture}</a>`;
  });
  const credit = `<p align="center"><sub>Made with <a href="${README_LINK}">Highr</a> · <a href="${ACTION_LINK}">Add these widgets to your README</a></sub></p>`;
  return [...lines, '', credit, ''].join('\n');
}

export interface RenderDeps {
  /** Asked only when everything else is fine; throws with what to do when there is none. */
  readonly token: () => Promise<string>;
  /**
   * The output is public (the log of a GitHub Action): GitHub's own messages are not repeated,
   * because they can name a private organization or repository.
   */
  readonly publicLog?: boolean;
  readonly graphqlFn?: GraphqlFn;
}

/** Runs a scan and says that GitHub complained, with a number or a type, never its words. */
async function quietly(
  run: () => Promise<ScanResult>,
  say: (line: string) => void,
): Promise<ScanResult> {
  const warn = console.warn;
  let partial = false;
  console.warn = () => {
    partial = true;
  };
  try {
    return await run();
  } catch (err) {
    const detail =
      err instanceof GitHubRequestError
        ? ` (${[...(err.status === null ? [] : [`HTTP ${String(err.status)}`]), ...err.errorTypes].join(', ')})`
        : '';
    // No `cause`: it would hold GitHub's own words, and an Action's log is public.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(
      `The GitHub scan failed${detail === ' ()' ? '' : detail}. Check the token: it may be wrong, expired or without access. Run \`npx highr render\` on your machine to see GitHub's own message.`,
    );
  } finally {
    console.warn = warn;
    // `console.warn` above sets it while `run` works; the rule does not see that.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (partial) {
      say('Note: GitHub left out data that this token may not read.');
    }
  }
}

/**
 * `highr render`: scans GitHub and writes one PNG per widget, and `README.md` with the lines
 * to paste. Names stay hidden unless asked, because the images go on a public page.
 */
export async function runRender(
  args: readonly string[],
  say: (line: string) => void,
  deps: RenderDeps,
): Promise<void> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      widgets: { type: 'string', default: DEFAULT_WIDGETS },
      user: { type: 'string' },
      period: { type: 'string', default: '12m' },
      preset: { type: 'string', default: 'standard' },
      theme: { type: 'string', default: 'auto' },
      out: { type: 'string', default: 'highr' },
      'base-url': { type: 'string', default: '.' },
      'no-legends': { type: 'boolean', default: false },
      'show-names': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    say(RENDER_USAGE);
    return;
  }
  // Everything the person typed is checked first: a scan takes minutes.
  const widgets = parseWidgets(values.widgets);
  const period = oneOf('period', values.period, PERIODS);
  const preset = oneOf('preset', values.preset, PRESET_NAMES);
  const theme = oneOf('theme', values.theme, THEMES);
  // Every preset but the plain one brings its own colours: a second theme would draw the same.
  const ownLook = preset !== 'standard';
  let themes: readonly ThemeName[] = ['light', 'dark'];
  if (ownLook) {
    themes = ['light'];
  } else if (theme !== 'auto') {
    themes = [theme];
  }
  const transport =
    values.user === undefined ? deps.graphqlFn : asUser(values.user, deps.graphqlFn);
  const catalog = loadCatalog();
  if (catalog === null) {
    throw new Error('The site renderer is not in this package.');
  }
  const known = new Map(catalog.widgets.map((w) => [w.id, w.title]));
  const unknown = widgets.filter((w) => !known.has(w.id)).map((w) => w.id);
  if (unknown.length > 0) {
    throw new Error(`No such widget: ${unknown.join(', ')}.`);
  }
  const token = await deps.token();
  say('Scanning GitHub. This takes a few minutes.');
  const run = async (): Promise<ScanResult> => runScan(token, { period }, transport);
  const scan = await (deps.publicLog === true ? quietly(run, say) : run());
  say(
    `Read @${scan.viewer.login}: ${String(scan.scope.repos.length)} repositories, ${String(scan.requestCount)} requests.`,
  );
  const { images, notes } = await renderWidgets(values['show-names'] ? scan : redactScan(scan), {
    style: presetStyle(catalog, preset),
    legends: !values['no-legends'],
    themes,
    widgets,
  });
  notes.forEach((n) => {
    say(`Note: ${n}`);
  });
  if (images.length === 0) {
    throw new Error('No widget was drawn.');
  }
  await mkdir(values.out, { recursive: true });
  for (const w of images) {
    await writeFile(join(values.out, fileName(w.id, w.theme, themes)), w.png);
  }
  await writeFile(
    join(values.out, 'README.md'),
    readmeSnippet(
      images.filter((w) => w.theme === themes[0]),
      known,
      values['base-url'],
      themes,
    ),
  );
  say(`Saved ${String(images.length)} images and README.md in ${values.out}.`);
}
