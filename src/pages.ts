import { RENDERER_DIR } from './catalog.ts';
import { findChrome, launchChrome } from './chrome.ts';
import { serveFolder } from './static.ts';

import type { ScanResult } from './github/types.ts';

export interface PageJob {
  readonly format: string;
  /** The renderer's style id (`paper`, `newyear`, ...). */
  readonly style: string;
  readonly widgets?:
    readonly { readonly id: string; readonly size?: string | undefined }[] | undefined;
  readonly legends?: boolean | undefined;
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
  readonly pages: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
  readonly dropped: readonly string[];
  readonly widgets: readonly { readonly id: string; readonly size: string }[];
}

export class NoChromeError extends Error {
  override readonly name = 'NoChromeError';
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
  const binary = findChrome();
  if (binary === null) {
    throw new NoChromeError(
      'No Chrome, Chromium, Edge or Brave found to draw the report. Install one, or set SHOWOFFER_CHROME to its path.',
    );
  }
  const scale = opts.scale ?? 2;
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
    const res = await chrome.send('Runtime.evaluate', {
      expression: `window.__showofferRender(${JSON.stringify(scan)}, ${JSON.stringify(job)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    const answer = (res['result'] as { value?: Answer } | undefined)?.value;
    if (answer === undefined || answer.pages.length === 0) {
      throw new Error('The report renderer drew no pages.');
    }
    const pngs: Buffer[] = [];
    for (const p of answer.pages) {
      const shot = await chrome.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: p.x, y: p.y, width: p.width, height: p.height, scale: 1 },
      });
      pngs.push(Buffer.from(String(shot['data']), 'base64'));
    }
    let pdf: Buffer | null = null;
    if (opts.pdf === true) {
      const first = answer.pages[0];
      const out = await chrome.send('Page.printToPDF', {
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
  } finally {
    await chrome.close();
    await server.close();
  }
}

async function waitForRenderer(
  send: (m: string, p?: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<void> {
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
