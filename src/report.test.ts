import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { QR_URL, siteLink } from './brand.ts';
import { FIXTURE_SCAN } from './fixture.ts';
import {
  changePercent,
  changeTone,
  findMetric,
  formatChange,
  formatValue,
  METRICS,
} from './metrics.ts';
import { svgToPng } from './render.ts';
import { reportSvg } from './report.ts';
import { resolvePeriod, summaryMarkdown } from './scan.ts';
import { VERSION } from './version.ts';

describe('report', () => {
  const { svg, width, height } = reportSvg(FIXTURE_SCAN);

  it('carries the logo, the site name, the link and a QR code', () => {
    expect(svg).toContain('#6a73fb'); // the logo's blue arc
    expect(svg).toContain('ShowOffer.tech');
    expect(svg).toContain('showoffer.tech');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(QR_URL).toBe('HTTPS://SHOWOFFER.TECH/Q');
  });

  it('shows the person, the period and eight tiles', () => {
    expect(svg).toContain('Octo Dev');
    expect(svg).toContain('@octo-dev');
    for (const m of METRICS.slice(0, 8)) {
      expect(svg).toContain(`>${m.label}<`);
    }
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('renders to a PNG of the right size', () => {
    const png = svgToPng(svg, width, 1);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(width);
    expect(png.readUInt32BE(20)).toBe(height);
  });

  it('draws a period without activity', () => {
    const empty = {
      ...FIXTURE_SCAN,
      previous: null,
      current: { ...FIXTURE_SCAN.current, months: [] },
    };
    expect(reportSvg(empty).svg).toContain('No activity in this period');
    expect(reportSvg(empty).svg).not.toContain('vs before');
  });

  it('escapes the name of the person, and uses the login when there is none', () => {
    const named = (name: string | null): string =>
      reportSvg({ ...FIXTURE_SCAN, viewer: { ...FIXTURE_SCAN.viewer, name } }).svg;
    expect(named('<b>"A" & B</b>')).toContain('>&lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt;</text>');
    expect(named(null)).toContain('>octo-dev</text>');
  });

  it('labels at most 12 months of a long period', () => {
    const months = Array.from({ length: 60 }, (_, i) => ({
      month: `${String(2022 + Math.floor(i / 12))}-${String((i % 12) + 1).padStart(2, '0')}`,
      prsMerged: 1,
      prsOpened: 1,
      reviews: 0,
      issuesClosed: 0,
      commits: 1,
    }));
    const long = reportSvg({ ...FIXTURE_SCAN, current: { ...FIXTURE_SCAN.current, months } }).svg;
    const labels = [...long.matchAll(/>(\d{4}-\d{2})</g)].map((m) => m[1]);
    expect(labels).toHaveLength(12);
    expect(labels.slice(0, 2)).toEqual(['2022-01', '2022-06']);
  });
});

describe('summaryMarkdown', () => {
  const md = summaryMarkdown(FIXTURE_SCAN);

  it('names ShowOffer and links the site with MCP tags', () => {
    expect(md).toContain('by ShowOffer');
    expect(md).toContain(siteLink());
    expect(siteLink()).toContain('utm_source=mcp');
  });

  it('has one row per metric', () => {
    expect(
      md
        .split('\n')
        .filter((l) => l.startsWith('| ') && !l.startsWith('| Metric') && !l.startsWith('| ---')),
    ).toHaveLength(METRICS.length);
  });

  it('says there is nothing to compare with, instead of a change', () => {
    const alone = summaryMarkdown({ ...FIXTURE_SCAN, previous: null });
    expect(alone).toContain('compared with none');
    expect(alone).toMatch(/\| PRs merged \| \d+ \| – \| no comparison \| neutral \|/);
  });
});

describe('metrics', () => {
  it('finds a metric by name or label', () => {
    expect(findMetric('time to merge')?.name).toBe('medianHoursToMerge');
    expect(findMetric('prsMerged')?.label).toBe('PRs merged');
    expect(findMetric('nope')).toBeUndefined();
  });

  it('rates a change by the better direction', () => {
    const ttm = findMetric('medianHoursToMerge');
    const prs = findMetric('prsMerged');
    if (ttm === undefined || prs === undefined) {
      throw new Error('missing metric');
    }
    expect(changeTone(ttm, -20)).toBe('good');
    expect(changeTone(prs, -20)).toBe('bad');
    expect(changeTone(prs, 0.5)).toBe('neutral');
    expect(formatValue(ttm, 72)).toBe('3.0 d');
    expect(formatValue(ttm, 0.25)).toBe('15 min');
    expect(formatValue(ttm, 5.54)).toBe('5.5 h');
    expect(formatValue(ttm, 20)).toBe('20 h');
    expect(formatValue(prs, 1234)).toBe('1,234');
    expect(formatValue(prs, null)).toBe('–');
  });

  it('has no change against nothing or zero', () => {
    expect(changePercent(5, 4)).toBe(25);
    expect(changePercent(5, 0)).toBeNull();
    expect(changePercent(null, 4)).toBeNull();
    expect(changePercent(5, null)).toBeNull();
    expect([25, -25, null].map(formatChange)).toEqual([
      '+25% vs before',
      '-25% vs before',
      'no comparison',
    ]);
  });

  it('has no merge rate when no pull request was closed', () => {
    const rate = findMetric('merge rate');
    const { current } = FIXTURE_SCAN;
    const totals = { ...current.totals, prsMerged: 3, prsClosedUnmerged: 1 };
    expect(rate?.value({ ...current, totals })).toBe(75);
    expect(
      rate?.value({ ...current, totals: { ...totals, prsMerged: 0, prsClosedUnmerged: 0 } }),
    ).toBeNull();
  });
});

describe('resolvePeriod', () => {
  it('uses a range, then a preset, then 12 months', () => {
    expect(resolvePeriod({ from: '2026-01-01', to: '2026-03-31' }, '2026-12-02')).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    });
    expect(resolvePeriod({ period: 'ytd' }, '2026-12-02')).toEqual({
      from: '2026-01-01',
      to: '2026-12-02',
    });
    expect(resolvePeriod({}, '2026-12-02').from).toBe('2025-12-03');
  });
});

describe('version', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });

  it('matches the registry manifests (server.json, gemini-extension.json, Claude Code plugin)', () => {
    const read = (f: string): unknown =>
      JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
    const pkg = read('package.json') as { mcpName: string };
    const server = read('server.json') as {
      name: string;
      description: string;
      version: string;
      packages: { identifier: string; version: string }[];
    };
    const gemini = read('gemini-extension.json') as { version: string };
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(VERSION);
    expect(server.packages.map((p) => [p.identifier, p.version])).toEqual([['showoffer', VERSION]]);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(gemini.version).toBe(VERSION);
    const plugin = read('plugin/.claude-plugin/plugin.json') as {
      name: string;
      version: string;
      description: string;
    };
    const market = read('.claude-plugin/marketplace.json') as {
      plugins: { name: string; source: string; version: string }[];
    };
    expect(plugin.version).toBe(VERSION);
    const codex = read('plugin/.codex-plugin/plugin.json') as {
      name: string;
      version: string;
      description: string;
    };
    expect(codex).toEqual(
      expect.objectContaining({
        name: plugin.name,
        version: VERSION,
        description: plugin.description,
      }),
    );
    const pluginMcp = read('plugin/.mcp.json') as {
      mcpServers: { showoffer: { args: string[] } };
    };
    expect(pluginMcp.mcpServers.showoffer.args).toEqual(['-y', `showoffer@${VERSION}`]);
    const mcpb = read('mcpb/manifest.json') as {
      name: string;
      version: string;
      description: string;
      tools: { name: string }[];
    };
    expect([mcpb.name, mcpb.version, mcpb.description]).toEqual([
      'showoffer',
      VERSION,
      server.description,
    ]);
    expect(mcpb.tools.map((t) => t.name)).toEqual([
      'scan_github',
      'render_report',
      'list_widgets',
      'explain_metric',
      'report_link',
    ]);
    expect(market.plugins).toEqual([
      expect.objectContaining({ name: plugin.name, source: './plugin', version: VERSION }),
    ]);
  });
});
