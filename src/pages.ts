import { RENDERER_DIR } from './catalog.ts';
import { findChrome, launchChrome } from './chrome.ts';
import { serveFolder } from './static.ts';

import type { ScanResult } from './github/types.ts';

export type ThemeName = 'light' | 'dark';

export interface PageJob {
  readonly format: string;
  /** The renderer's style id (`paper`, `newyear`, ...). */
  readonly style: string;
  readonly widgets?:
    readonly { readonly id: string; readonly size?: string | undefined }[] | undefined;
  readonly legends?: boolean | undefined;
  /** Light paper (the default) or the site's dark theme. */
  readonly theme?: ThemeName | undefined;
  /** Highr's name and address in a strip under the widget. */
  readonly brand?: boolean | undefined;
}

export interface RenderedPages {
  /** One PNG per report page, at `scale`. */
  readonly pngs: readonly Buffer[];
  /** The whole report as PDF, one PDF page per report page. */
  readonly pdf: Buffer | null;
  readonly dropped: readonly string[];
  readonly widgets: readonly { readonly id: string; readonly size: string }[];
}

interface Answer {
  readonly pages: readonly Box[];
  readonly dropped: readonly string[];
  readonly widgets: readonly { readonly id: string; readonly size: string }[];
}

export class NoChromeError extends Error {
  override readonly name = 'NoChromeError';
}

type Send = (m: string, p?: Record<string, unknown>) => Promise<Record<string, unknown>>;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Opens the renderer in a local headless Chrome for `work`, and closes both at the end. */
async function withRenderer<T>(scale: number, work: (send: Send) => Promise<T>): Promise<T> {
  const binary = findChrome();
  if (binary === null) {
    throw new NoChromeError(
      'No Chrome, Chromium, Edge or Brave found to draw the report. Install one, or set SHOWOFFER_CHROME to its path.',
    );
  }
  const server = await serveFolder(RENDERER_DIR);
  const chrome = await launchChrome(binary).catch(async (err: unknown) => {
    await server.close();
    throw err;
  });
  try {
    await chrome.send('Page.enable');
    await chrome.send('Runtime.enable');
    await chrome.send('Emulation.setDeviceMetricsOverride', {
      width: 1400,
      height: 1000,
      deviceScaleFactor: scale,
      mobile: false,
    });
    await chrome.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    });
    await chrome.send('Page.navigate', { url: server.url });
    await waitForRenderer(chrome.send);
    return await work(chrome.send);
  } finally {
    await chrome.close();
    await server.close();
  }
}

async function evaluate<T>(send: Send, expression: string): Promise<T | undefined> {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return (res['result'] as { value?: T } | undefined)?.value;
}

async function drawJob(send: Send, scan: ScanResult, job: PageJob): Promise<Answer> {
  const answer = await evaluate<Answer>(
    send,
    `window.__showofferRender(${JSON.stringify(scan)}, ${JSON.stringify(job)})`,
  );
  if (answer === undefined || answer.pages.length === 0) {
    throw new Error('The report renderer drew no pages.');
  }
  return answer;
}

async function shoot(send: Send, box: Box): Promise<Buffer> {
  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      scale: 1,
    },
  });
  return Buffer.from(String(shot['data']), 'base64');
}

/**
 * Draws the site's report in a local headless Chrome and takes each page as a PNG (and, with
 * `pdf`, the report as a PDF). The scan goes only into that local page.
 */
export async function renderPages(
  scan: ScanResult,
  job: PageJob,
  opts: { readonly scale?: number; readonly pdf?: boolean } = {},
): Promise<RenderedPages> {
  return withRenderer(opts.scale ?? 2, async (send) => {
    const answer = await drawJob(send, scan, job);
    const pngs: Buffer[] = [];
    for (const p of answer.pages) {
      pngs.push(await shoot(send, p));
    }
    let pdf: Buffer | null = null;
    if (opts.pdf === true) {
      const first = answer.pages[0];
      const out = await send('Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: false,
        paperWidth: (first?.width ?? 794) / 96,
        paperHeight: (first?.height ?? 1123) / 96,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0,
      });
      pdf = Buffer.from(String(out['data']), 'base64');
    }
    return { pngs, pdf, dropped: answer.dropped, widgets: answer.widgets };
  });
}

export interface WidgetImage {
  readonly id: string;
  readonly size: string;
  readonly theme: ThemeName;
  /** Size in CSS pixels; the PNG has `scale` times as many. */
  readonly width: number;
  readonly height: number;
  readonly png: Buffer;
}

/** Where a widget is on the drawn page, with the Highr strip under it when it has one. */
async function widgetBox(send: Send, id: string): Promise<Box | null | undefined> {
  const selector = JSON.stringify(`[data-so-widget="${id}"]`);
  return evaluate<Box | null>(
    send,
    `(() => { const e = document.querySelector(${selector}); if (e === null) return null; const r = e.getBoundingClientRect(); const b = document.querySelector('[data-so-brand]'); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height + (b === null ? 0 : b.getBoundingClientRect().height) }; })()`,
  );
}

/**
 * Each widget as an image of its own, cut out of a one-page report that holds only it, so the
 * images are the report's own widgets and any number of them fits. One browser for all.
 */
export async function renderWidgets(
  scan: ScanResult,
  job: Omit<PageJob, 'format' | 'widgets' | 'theme' | 'brand'> & {
    readonly themes: readonly ThemeName[];
    readonly widgets: readonly {
      readonly id: string;
      readonly size?: string | undefined;
    }[];
  },
  opts: { readonly scale?: number } = {},
): Promise<{
  readonly images: readonly WidgetImage[];
  readonly notes: readonly string[];
}> {
  return withRenderer(opts.scale ?? 2, async (send) => {
    const images: WidgetImage[] = [];
    const notes: string[] = [];
    const { themes, widgets, ...rest } = job;
    for (const theme of themes) {
      for (const w of widgets) {
        const answer = await drawJob(send, scan, {
          ...rest,
          theme,
          brand: true,
          format: 'page',
          widgets: [w],
        });
        // What was left out is the same in every theme: said once.
        if (theme === themes[0]) {
          notes.push(...answer.dropped);
        }
        const drawn = answer.widgets.find((x) => x.id === w.id);
        const box = drawn === undefined ? undefined : await widgetBox(send, w.id);
        if (drawn !== undefined && box !== undefined && box !== null) {
          images.push({
            id: w.id,
            size: drawn.size,
            theme,
            width: Math.round(box.width),
            height: Math.round(box.height),
            png: await shoot(send, box),
          });
        }
      }
    }
    return { images, notes };
  });
}

async function waitForRenderer(send: Send): Promise<void> {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const r = await send('Runtime.evaluate', {
      expression: "typeof window.__showofferRender === 'function'",
      returnByValue: true,
    });
    if ((r['result'] as { value?: boolean } | undefined)?.value === true) {
      return;
    }
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('The report renderer did not load.');
}
