/** ShowOffer's name, links, logo and colours, as the site and its emails use them. */

export const SITE_URL = 'https://showoffer.tech';

/** UTM tags on every link the MCP server hands out, so GA4 counts the visits as MCP. */
export function siteLink(path = '/report-generator', content = 'link'): string {
  const q = new URLSearchParams({
    utm_source: 'mcp',
    utm_medium: 'report',
    utm_campaign: 'mcp',
    utm_content: content,
  });
  return `${SITE_URL}${path}?${q.toString()}`;
}

/**
 * What the report's QR code encodes: the site in capitals plus `/Q`, as on every printed card.
 * Capitals keep the code small (QR alphanumeric mode); the site redirects `/Q` with UTM tags.
 */
export const QR_URL = `${SITE_URL.toUpperCase()}/Q`;

/** The site's colours for a light page (the client's light theme and `EMAIL_THEME`). */
export const COLORS = {
  page: '#ffffff',
  card: '#ffffff',
  sunken: '#f3f3f3',
  ink: '#060606',
  inkSecondary: '#4d4d4d',
  inkMuted: '#6f6f6f',
  hairline: '#dedede',
  accent: '#575ce3',
  good: '#0ca30c',
  bad: '#d03b3b',
  series: ['#3c7ebe', '#7d944c'],
} as const;

/** The logo mark (favicon.svg): a dark rounded square with the white and blue arcs. */
export function logoSvg(x: number, y: number, size: number): string {
  const s = size / 32;
  return [
    `<g transform="translate(${String(x)} ${String(y)}) scale(${String(s)})">`,
    '<rect width="32" height="32" rx="7" fill="#111111"/>',
    '<g transform="translate(4 4) scale(0.75)">',
    '<path d="M25.78 18.08A10 10 0 1 1 13.92 6.22" fill="none" stroke="#ffffff" stroke-width="4"/>',
    '<path d="M18.08 6.22A10 10 0 0 1 25.78 13.92" fill="none" stroke="#6a73fb" stroke-width="4"/>',
    '</g></g>',
  ].join('');
}
