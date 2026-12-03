import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { defaultTokenDeps, resolveToken, type TokenDeps } from './auth.ts';
import { siteLink } from './brand.ts';
import { FORMAT_IDS, loadCatalog, PRESET_NAMES, SIZE_KEYS, widgetsMarkdown } from './catalog.ts';
import { redactScan } from './github/redact.ts';
import { findMetric, METRICS } from './metrics.ts';
import { reportFiles, type ReportOptions } from './output.ts';
import { runScan, summaryMarkdown } from './scan.ts';
import { VERSION } from './version.ts';

import type { GraphqlFn } from './github/client.ts';
import type { ScanResult } from './github/types.ts';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/** Pages sent back as images; the rest are only saved (a Dossier has six). */
const INLINE_PAGES = 3;

/** The report options both drawing tools take. */
const REPORT_SHAPE = {
  format: z
    .enum(FORMAT_IDS)
    .optional()
    .describe(
      'card, social (post), half (page), page (one page, default), report (full report), dossier.',
    ),
  preset: z
    .enum(PRESET_NAMES)
    .optional()
    .describe(
      'standard (default), year (year in numbers, dark), year-light, shipper, collaborator.',
    ),
  widgets: z
    .array(
      z.object({
        id: z.string().min(1).describe('Widget id from list_widgets.'),
        size: z.enum(SIZE_KEYS).optional().describe("Size; default the preset's or the smallest."),
      }),
    )
    .max(60)
    .optional()
    .describe(
      "Widgets in order. Default: the preset's widgets for the format. Ones that do not fit are left out.",
    ),
  legends: z
    .boolean()
    .optional()
    .describe('One line under each widget: what it shows and how the change rates.'),
  pdf: z.boolean().optional().describe('Also save the report as one PDF.'),
  redact: z
    .boolean()
    .optional()
    .describe(
      "Hide names, as the site's redaction does: private repository names become private-repo-N and their PR titles are replaced, organisation logins become org-N, other people's logins become person-N, and the company is dropped. Public repository names stay, with their organisation as org-N. Counts do not change.",
    ),
};

/** What `redact` hides, said in the answer so the client never claims more. */
export const REDACT_NOTE =
  "Redacted: private repository names (private-repo-N) and their PR titles, organisation logins (org-N), other people's logins (person-N) and the company are hidden. Public repository names are shown, with their organisation as org-N.";

interface ToolAnswer {
  [key: string]: unknown;
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
}

export interface ServerDeps {
  readonly tokenDeps?: TokenDeps;
  readonly graphqlFn?: GraphqlFn;
}

function textResult(
  text: string,
  isError = false,
): { content: { type: 'text'; text: string }[]; isError: boolean } {
  return { content: [{ type: 'text', text }], isError };
}

/** The ShowOffer MCP server: five tools, nothing leaves the machine but calls to GitHub. */
export function createServer(deps: ServerDeps = {}): McpServer {
  const server = new McpServer({ name: 'showoffer', version: VERSION });

  /** The last scan of this session, so `render_report` can redraw without scanning again. */
  let lastScan: ScanResult | null = null;

  const draw = async (
    scan: ScanResult,
    opts: ReportOptions,
    intro: string,
  ): Promise<ToolAnswer> => {
    const shown = opts.redact === true ? redactScan(scan) : scan;
    const files = await reportFiles(shown, opts);
    const lines = [
      intro,
      '',
      files.renderer === 'site'
        ? `Report drawn by ShowOffer: ${String(files.pngs.length)} page(s), ${opts.format ?? 'page'} format, ${opts.preset ?? 'standard'} preset.`
        : 'Basic report image (the full report needs a local Chrome).',
      opts.redact === true ? REDACT_NOTE : '',
      ...files.notes.map((n) => `Note: ${n}`),
      files.widgets.length > 0
        ? `Widgets: ${files.widgets.map((w) => `${w.id} ${w.size}`).join(', ')}`
        : '',
      `Saved: ${[...files.paths, ...(files.pdfPath === null ? [] : [files.pdfPath])].join(', ')}`,
      files.pngs.length > INLINE_PAGES
        ? `Showing the first ${String(INLINE_PAGES)} pages here; every page is in the files.`
        : '',
    ].filter((l) => l !== '');
    return {
      content: [
        { type: 'text', text: lines.join('\n') },
        ...files.pngs.slice(0, INLINE_PAGES).map((png) => ({
          type: 'image' as const,
          data: png.toString('base64'),
          mimeType: 'image/png',
        })),
      ],
    };
  };

  server.registerTool(
    'scan_github',
    {
      title: 'GitHub report by ShowOffer',
      description:
        "Scans the signed-in person's own GitHub activity (read-only) and returns their engineering numbers (PRs merged, PRs reviewed, time to merge, time to first review, review response, PR size, merge rate, commits, active days, abandoned PRs, each against the period before) and the ShowOffer report as images, drawn exactly as showoffer.tech draws it. Pick the format, preset and widgets (see list_widgets). Use it for self-reviews, performance reviews, promotion cases, 1:1 prep, CVs, LinkedIn posts and 'GitHub wrapped' questions. A scan takes a few minutes; render_report redraws it in seconds.",
      inputSchema: {
        period: z
          .enum(['3m', '6m', '12m', 'ytd', '2y', '5y'])
          .optional()
          .describe('Preset period ending today. Default 12m. Ignored when from and to are set.'),
        from: DATE.optional().describe('Start day, YYYY-MM-DD. Needs `to`.'),
        to: DATE.optional().describe('End day, YYYY-MM-DD. Needs `from`.'),
        repos: z
          .array(z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'owner/name'))
          .max(200)
          .optional()
          .describe(
            'Repositories as owner/name. Default: every repository you contributed to in the period.',
          ),
        ...REPORT_SHAPE,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      const token = await resolveToken(deps.tokenDeps ?? defaultTokenDeps());
      if (!token.ok) {
        return textResult(token.message, true);
      }
      try {
        const result = await runScan(token.token, args, deps.graphqlFn);
        lastScan = result;
        return await draw(result, args, summaryMarkdown(result));
      } catch (err) {
        return textResult(err instanceof Error ? err.message : 'The GitHub scan failed.', true);
      }
    },
  );

  server.registerTool(
    'render_report',
    {
      title: 'Redraw the ShowOffer report',
      description:
        'Draws the last scan of this session again with another format, preset, widget list or legends, in seconds, without scanning GitHub again. Run scan_github first.',
      inputSchema: REPORT_SHAPE,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      if (lastScan === null) {
        return textResult('No scan yet in this session. Run scan_github first.', true);
      }
      try {
        return await draw(
          lastScan,
          args,
          `Report for @${lastScan.viewer.login}, ShowOffer (${siteLink()}).`,
        );
      } catch (err) {
        return textResult(err instanceof Error ? err.message : 'Drawing the report failed.', true);
      }
    },
  );

  server.registerTool(
    'list_widgets',
    {
      title: 'ShowOffer formats, presets and widgets',
      description:
        'Lists the report formats (card, social post, half page, one page, full report, dossier), the presets and every widget with the sizes it takes in each format, for the format, preset and widgets options of scan_github and render_report.',
      inputSchema: {
        format: z.enum(FORMAT_IDS).optional().describe('Only the widgets this format offers.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ format }) => {
      const catalog = loadCatalog();
      return catalog === null
        ? textResult('The widget list is not in this package build.', true)
        : textResult(widgetsMarkdown(catalog, format));
    },
  );

  server.registerTool(
    'explain_metric',
    {
      title: 'Explain a ShowOffer metric',
      description: `Explains one engineering metric as ShowOffer counts it: the definition, which way is better and what to keep in mind. Names: ${METRICS.map(
        (m) => m.name,
      ).join(', ')}`,
      inputSchema: {
        name: z.string().min(1).describe('Metric name or label, e.g. "time to merge".'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ name }) => {
      const m = findMetric(name);
      if (m === undefined) {
        return textResult(
          `Unknown metric "${name}". Known: ${METRICS.map((x) => x.label).join(', ')}.`,
          true,
        );
      }
      const better = {
        up: 'Higher is better.',
        down: 'Lower is better.',
        neutral: 'Neither way is better by itself.',
      }[m.better];
      return textResult(
        [
          `${m.label} (${m.name}), as ShowOffer counts it`,
          '',
          m.definition,
          better,
          `Note: ${m.caveat}`,
          '',
          `Definitions: ${siteLink('/about', 'metric')}`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'report_link',
    {
      title: 'Link to the ShowOffer report generator',
      description:
        'The link to make the full visual GitHub report on showoffer.tech: six formats from a card to a dossier, PNG, PDF or a post for LinkedIn and X. Free, read-only, the token stays in the browser.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => textResult(`Make the full report at ${siteLink('/report-generator', 'report_link')}`),
  );

  return server;
}
