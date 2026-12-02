import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { loadCatalog, RENDERER_DIR } from './catalog.ts';
import { chromeCandidates, findChrome } from './chrome.ts';
import { FIXTURE_SCAN } from './fixture.ts';
import { renderPages } from './pages.ts';
import { serveFolder } from './static.ts';

describe('chromeCandidates', () => {
  it('puts SHOWOFFER_CHROME first and knows each platform', () => {
    expect(chromeCandidates({ SHOWOFFER_CHROME: '/x/chrome' }, 'linux')[0]).toBe('/x/chrome');
    expect(chromeCandidates({}, 'darwin')[0]).toContain('Google Chrome.app');
    expect(
      chromeCandidates({ PROGRAMFILES: 'C:\\\\PF' }, 'win32').some((p) => p.endsWith('chrome.exe')),
    ).toBe(true);
  });
});

describe.skipIf(!existsSync(RENDERER_DIR))('renderer folder server', () => {
  it('serves the page and refuses paths outside the folder', async () => {
    const s = await serveFolder(RENDERER_DIR);
    try {
      expect((await fetch(s.url)).status).toBe(200);
      const outside = await fetch(s.url.replace('render.html', '..%2Fpackage.json'));
      expect([403, 404]).toContain(outside.status);
      expect((await fetch(s.url.replace('render.html', '%E0%A4%A'))).status).toBe(400);
      expect((await fetch(s.url, { method: 'POST' })).status).toBe(403);
    } finally {
      await s.close();
    }
  });
});

const canDraw = findChrome() !== null && loadCatalog() !== null;

describe.skipIf(!canDraw)('site renderer in local Chrome', () => {
  it('draws the card and the full report as the site does', async () => {
    const card = await renderPages(FIXTURE_SCAN, { format: 'card', style: 'paper' }, { scale: 1 });
    expect(card.pngs).toHaveLength(1);
    expect(card.pngs[0]?.subarray(1, 4).toString()).toBe('PNG');
    const report = await renderPages(
      FIXTURE_SCAN,
      { format: 'report', style: 'shipper' },
      { scale: 1, pdf: true },
    );
    expect(report.pngs.length).toBeGreaterThan(1);
    expect(report.pdf?.subarray(0, 4).toString()).toBe('%PDF');
  }, 60_000);

  it('draws the chosen widgets and says which it left out', async () => {
    const r = await renderPages(
      FIXTURE_SCAN,
      {
        format: 'page',
        style: 'paper',
        widgets: [{ id: 'profile', size: 'M' }, { id: 'kpi-prs', size: 'S' }, { id: 'nope' }],
      },
      { scale: 1 },
    );
    expect(r.widgets.map((w) => w.id)).toEqual(['profile', 'kpi-prs']);
    expect(r.dropped.some((d) => d.startsWith('nope'))).toBe(true);
  }, 60_000);
});
