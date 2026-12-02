import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The site's report, built from the main repository into renderer/ (`pnpm mcp:build`): the
 * page Chrome draws, and catalog.json, what it can draw. src/ and dist/ both sit one level under
 * the package root, so the path works in development and in the npm package.
 */
export const RENDERER_DIR = fileURLToPath(new URL('../renderer/', import.meta.url));

export type FormatId = 'card' | 'social' | 'half' | 'page' | 'report' | 'dossier';
export type PresetName = 'standard' | 'year' | 'year-light' | 'shipper' | 'collaborator';

export interface Catalog {
  readonly formats: readonly {
    readonly id: FormatId;
    readonly label: string;
    readonly description: string;
    readonly width: number;
    readonly height: number;
    readonly pages: number;
  }[];
  readonly presets: readonly {
    readonly id: string;
    readonly name: PresetName;
    readonly hint: string;
  }[];
  readonly widgets: readonly {
    readonly id: string;
    readonly title: string;
    readonly description: string;
    readonly group: string;
    readonly paid: boolean;
    readonly sizes: Readonly<Partial<Record<FormatId, readonly string[]>>>;
    readonly kept: readonly FormatId[];
  }[];
  readonly defaults: Readonly<
    Record<
      string,
      Readonly<Partial<Record<FormatId, readonly { readonly id: string; readonly size: string }[]>>>
    >
  >;
}

export const FORMAT_IDS = ['card', 'social', 'half', 'page', 'report', 'dossier'] as const;
export const PRESET_NAMES = ['standard', 'year', 'year-light', 'shipper', 'collaborator'] as const;
export const SIZE_KEYS = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'] as const;

let cached: Catalog | null = null;

/** catalog.json, or null when the renderer was not built into this package. */
export function loadCatalog(): Catalog | null {
  if (cached === null) {
    try {
      cached = JSON.parse(readFileSync(`${RENDERER_DIR}catalog.json`, 'utf8')) as Catalog;
    } catch {
      return null;
    }
  }
  return cached;
}

/** The renderer's style id for a preset name. */
export function presetStyle(catalog: Catalog, name: PresetName): string {
  return catalog.presets.find((p) => p.name === name)?.id ?? 'paper';
}

/** The widget list as markdown for `list_widgets`, optionally for one format. */
export function widgetsMarkdown(catalog: Catalog, format?: FormatId): string {
  const rows = catalog.widgets
    .filter((w) => format === undefined || w.sizes[format] !== undefined)
    .map((w) => {
      const sizes =
        format === undefined
          ? FORMAT_IDS.filter((f) => w.sizes[f] !== undefined)
              .map((f) => `${f}: ${(w.sizes[f] ?? []).join(' ')}`)
              .join('; ')
          : (w.sizes[format] ?? []).join(' ');
      return `| ${w.id} | ${w.title} | ${w.group} | ${sizes} | ${w.description} |`;
    });
  const formats = catalog.formats
    .map(
      (f) =>
        `- ${f.id}: ${f.label}, ${f.description} (${String(f.width)}x${String(f.height)} px, up to ${String(f.pages)} page(s))`,
    )
    .join('\n');
  const presets = catalog.presets.map((p) => `- ${p.name}: ${p.hint}`).join('\n');
  return [
    'Formats (`format`):',
    formats,
    '',
    'Presets (`preset`): each sets the look and the default widgets of every format.',
    presets,
    '',
    `Widgets (\`widgets\`: [{ id, size }], in order)${format === undefined ? '' : ` offered in ${format}`}:`,
    '',
    '| id | Title | Topic | Sizes | What it shows |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}
