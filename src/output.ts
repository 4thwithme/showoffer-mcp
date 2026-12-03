import { lstat, mkdir, writeFile as fsWriteFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadCatalog, presetStyle, type FormatId, type PresetName } from './catalog.ts';
import { envValue } from './env.ts';
import { NoChromeError, renderPages } from './pages.ts';
import { svgToPng } from './render.ts';
import { reportSvg } from './report.ts';

import type { ScanResult } from './github/types.ts';

export interface ReportOptions {
  readonly format?: FormatId | undefined;
  readonly preset?: PresetName | undefined;
  readonly widgets?:
    readonly { readonly id: string; readonly size?: string | undefined }[] | undefined;
  readonly legends?: boolean | undefined;
  readonly pdf?: boolean | undefined;
  /** Draw a redacted copy of the scan (the caller redacts; this only marks the file names). */
  readonly redact?: boolean | undefined;
}

export interface ReportFiles {
  /** `site`: the site's own report drawn in local Chrome; `basic`: the built-in fallback image. */
  readonly renderer: 'site' | 'basic';
  readonly pngs: readonly Buffer[];
  readonly paths: readonly string[];
  readonly pdfPath: string | null;
  readonly notes: readonly string[];
  readonly widgets: readonly { readonly id: string; readonly size: string }[];
}

/** Where the files go: `SHOWOFFER_OUT`, else a `showoffer` folder in the temp folder. */
function outDir(): string {
  return envValue(process.env, 'SHOWOFFER_OUT') ?? join(tmpdir(), 'showoffer');
}

/**
 * Reports name private repositories, so the folder is the person's alone: made with 0700, and
 * refused when it is a link or belongs to another user (a shared /tmp on Linux).
 */
async function ownDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) {
    throw new Error(
      `${dir} is not a folder of yours. Set SHOWOFFER_OUT to a folder you own for the report files.`,
    );
  }
}

/** Report files are readable by their owner only. */
async function writeFile(path: string, data: Buffer): Promise<void> {
  await fsWriteFile(path, data, { mode: 0o600 });
}

/**
 * The report as the site draws it (format, preset, widgets), saved as PNG pages and, with
 * `pdf`, one PDF. Falls back to the built-in image when no browser or renderer is there.
 */
export async function reportFiles(scan: ScanResult, opts: ReportOptions): Promise<ReportFiles> {
  const dir = outDir();
  await ownDir(dir);
  const format = opts.format ?? 'page';
  const preset = opts.preset ?? 'standard';
  const base = `showoffer-${scan.viewer.login}-${scan.current.period.to}-${format}-${preset}${opts.redact === true ? '-redacted' : ''}`;
  const catalog = loadCatalog();
  try {
    if (catalog === null) {
      throw new NoChromeError('The site renderer is not in this package.');
    }
    const r = await renderPages(
      scan,
      { format, style: presetStyle(catalog, preset), widgets: opts.widgets, legends: opts.legends },
      { scale: 2, pdf: opts.pdf === true },
    );
    const paths = r.pngs.map((_, i) =>
      join(dir, `${base}${r.pngs.length > 1 ? `-${String(i + 1)}` : ''}.png`),
    );
    await Promise.all(r.pngs.map(async (png, i) => writeFile(paths[i] ?? '', png)));
    let pdfPath: string | null = null;
    if (r.pdf !== null) {
      pdfPath = join(dir, `${base}.pdf`);
      await writeFile(pdfPath, r.pdf);
    }
    return { renderer: 'site', pngs: r.pngs, paths, pdfPath, notes: r.dropped, widgets: r.widgets };
  } catch (err) {
    if (!(err instanceof NoChromeError)) {
      throw err;
    }
    const { svg, width } = reportSvg(scan);
    const png = svgToPng(svg, width, 1);
    const path = join(dir, `${base}-basic.png`);
    await writeFile(path, png);
    return {
      renderer: 'basic',
      pngs: [png],
      paths: [path],
      pdfPath: null,
      notes: [`${err.message} Drew the basic report image instead.`],
      widgets: [],
    };
  }
}
