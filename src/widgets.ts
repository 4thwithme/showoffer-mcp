import { SIZE_KEYS } from './catalog.ts';

export interface WidgetChoice {
  readonly id: string;
  readonly size?: string | undefined;
}

/** The widgets of the README when the person names none: the report page, one image each. */
export const DEFAULT_WIDGETS =
  'kpi-reviews:S, kpi-merge-time:S, kpi-review-response:S, kpi-active-span:S, prs-per-month:M, commits-per-month:M, profile-radar:M, review-outcomes:M, merge-methods:M, pr-time:M, pr-health:M, scores:M, kpi-after-hours:M, languages:M, productive-days:L, punch-card:L';

/** `kpi-prs:S, profile-radar` (commas, spaces or new lines) as a list. One image per widget. */
export function parseWidgets(text: string): readonly WidgetChoice[] {
  const out: WidgetChoice[] = [];
  for (const part of text.split(/[\s,]+/).filter((p) => p !== '')) {
    const [id = '', size, ...rest] = part.split(':');
    const key = size?.toUpperCase();
    if (!/^[a-z][a-z\d-]*$/.test(id) || rest.length > 0) {
      throw new Error(`"${part}" is not a widget. Write id or id:size, such as kpi-prs:S.`);
    }
    if (key !== undefined && !SIZE_KEYS.some((s) => s === key)) {
      throw new Error(`"${part}" has no such size. Sizes: ${SIZE_KEYS.join(', ')}.`);
    }
    if (out.some((w) => w.id === id)) {
      throw new Error(`The widget ${id} is in the list twice.`);
    }
    out.push(key === undefined ? { id } : { id, size: key });
  }
  if (out.length === 0) {
    throw new Error('No widgets to draw.');
  }
  return out;
}
