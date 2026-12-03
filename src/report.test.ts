import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { QR_URL, siteLink } from './brand.ts';
import { FIXTURE_SCAN } from './fixture.ts';
import { changeTone, findMetric, formatValue, METRICS } from './metrics.ts';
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
