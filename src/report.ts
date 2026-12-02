import { COLORS, logoSvg, QR_URL } from './brand.ts';
import { formatPeriod } from './github/period.ts';
import {
  changePercent,
  changeTone,
  formatChange,
  formatValue,
  METRICS,
  type MetricDef,
} from './metrics.ts';
import { qrSvg } from './qr.ts';

import type { MonthBucket, ScanResult } from './github/types.ts';

export const REPORT_WIDTH = 1080;
const PAD = 56;
const FONT = 'font-family="\'Inter Tight\', sans-serif"';

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

interface TextOpts {
  readonly size: number;
  readonly color?: string;
  readonly weight?: number;
  readonly anchor?: 'start' | 'middle' | 'end';
}

function text(x: number, y: number, s: string, o: TextOpts): string {
  return `<text x="${String(x)}" y="${String(y)}" ${FONT} font-size="${String(o.size)}" font-weight="${String(o.weight ?? 400)}" fill="${o.color ?? COLORS.ink}" text-anchor="${o.anchor ?? 'start'}">${esc(s)}</text>`;
}

const TONE_COLOR = { good: COLORS.good, bad: COLORS.bad, neutral: COLORS.inkMuted } as const;

function tile(def: MetricDef, r: ScanResult, x: number, y: number, w: number, h: number): string {
  const now = def.value(r.current);
  const before = r.previous === null ? null : def.value(r.previous);
  const change = changePercent(now, before);
  const tone = changeTone(def, change);
  return [
    `<rect x="${String(x)}" y="${String(y)}" width="${String(w)}" height="${String(h)}" rx="12" fill="${COLORS.card}" stroke="${COLORS.hairline}"/>`,
    text(x + 20, y + 34, def.label, { size: 17, color: COLORS.inkSecondary, weight: 500 }),
    text(x + 20, y + 82, formatValue(def, now), { size: 40, weight: 600 }),
    text(x + 20, y + 112, r.previous === null ? '' : formatChange(change), {
      size: 15,
      color: TONE_COLOR[tone],
      weight: 500,
    }),
  ].join('');
}

/** Merged PRs and reviewed PRs per month as grouped bars, with month labels. */
function monthChart(
  months: readonly MonthBucket[],
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  const out: string[] = [
    text(x, y, 'Per month', { size: 22, weight: 600 }),
    `<rect x="${String(x + w - 300)}" y="${String(y - 14)}" width="14" height="14" rx="3" fill="${COLORS.series[0]}"/>`,
    text(x + w - 280, y, 'PRs merged', { size: 16, color: COLORS.inkSecondary }),
    `<rect x="${String(x + w - 150)}" y="${String(y - 14)}" width="14" height="14" rx="3" fill="${COLORS.series[1]}"/>`,
    text(x + w - 130, y, 'PRs reviewed', { size: 16, color: COLORS.inkSecondary }),
  ];
  const top = y + 30;
  const base = top + h - 40;
  const max = Math.max(1, ...months.flatMap((m) => [m.prsMerged, m.reviews]));
  out.push(
    `<line x1="${String(x)}" y1="${String(base)}" x2="${String(x + w)}" y2="${String(base)}" stroke="${COLORS.hairline}"/>`,
  );
  if (months.length === 0) {
    out.push(
      text(x + w / 2, top + h / 2, 'No activity in this period', {
        size: 18,
        color: COLORS.inkMuted,
        anchor: 'middle',
      }),
    );
    return out.join('');
  }
  const slot = w / months.length;
  const bar = Math.max(2, Math.min(28, (slot - 6) / 2));
  const every = Math.ceil(months.length / 12);
  months.forEach((m, i) => {
    const cx = x + slot * i + slot / 2;
    const bars: readonly [number, string][] = [
      [m.prsMerged, COLORS.series[0]],
      [m.reviews, COLORS.series[1]],
    ];
    bars.forEach(([v, color], j) => {
      const bh = ((base - top - 10) * v) / max;
      const bx = cx - bar + j * bar;
      out.push(
        `<rect x="${bx.toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${(bar - 1).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${color}"/>`,
      );
    });
    if (i % every === 0) {
      out.push(
        text(cx, base + 24, m.month, { size: 13, color: COLORS.inkMuted, anchor: 'middle' }),
      );
    }
  });
  return out.join('');
}

/**
 * The report as one SVG: ShowOffer logo and name, who and when, eight metric tiles with the
 * change against the period before, the months chart, and a footer with the QR code and the
 * link to the full report on showoffer.tech.
 */
export function reportSvg(r: ScanResult): {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
} {
  const w = REPORT_WIDTH;
  const inner = w - 2 * PAD;
  const who = r.viewer.name ?? r.viewer.login;
  const days = r.current.period;
  const parts: string[] = [
    `<rect width="${String(w)}" height="100%" fill="${COLORS.page}"/>`,
    logoSvg(PAD, PAD, 44),
    text(PAD + 58, PAD + 31, 'ShowOffer.tech', { size: 26, weight: 600 }),
    text(w - PAD, PAD + 31, formatPeriod(days), {
      size: 18,
      color: COLORS.inkSecondary,
      anchor: 'end',
    }),
    text(PAD, 186, who, { size: 48, weight: 600 }),
    text(
      PAD,
      222,
      `@${r.viewer.login} · GitHub report · ${String(r.scope.repos.length)} repositories${r.previous === null ? '' : ' · vs the period before'}`,
      { size: 19, color: COLORS.inkSecondary },
    ),
  ];
  const cols = 4;
  const gap = 16;
  const tw = (inner - gap * (cols - 1)) / cols;
  const th = 132;
  const tilesTop = 258;
  METRICS.slice(0, 8).forEach((def, i) => {
    const tx = PAD + (i % cols) * (tw + gap);
    const ty = tilesTop + Math.floor(i / cols) * (th + gap);
    parts.push(tile(def, r, tx, ty, tw, th));
  });
  const chartTop = tilesTop + 2 * th + gap + 64;
  const chartH = 280;
  parts.push(monthChart(r.current.months, PAD, chartTop, inner, chartH));
  const footTop = chartTop + chartH + 48;
  const qr = 132;
  parts.push(
    `<line x1="${String(PAD)}" y1="${String(footTop)}" x2="${String(w - PAD)}" y2="${String(footTop)}" stroke="${COLORS.hairline}"/>`,
    `<rect x="${String(PAD)}" y="${String(footTop + 28)}" width="${String(qr + 16)}" height="${String(qr + 16)}" rx="10" fill="${COLORS.card}" stroke="${COLORS.hairline}"/>`,
    qrSvg(QR_URL, PAD + 8, footTop + 36, qr, COLORS.ink),
    text(PAD + qr + 44, footTop + 76, 'Make the full report from your GitHub data', {
      size: 26,
      weight: 600,
    }),
    text(PAD + qr + 44, footTop + 114, 'showoffer.tech', {
      size: 24,
      weight: 600,
      color: COLORS.accent,
    }),
    text(PAD + qr + 44, footTop + 148, 'Free. Read-only. Your token only goes to GitHub.', {
      size: 17,
      color: COLORS.inkMuted,
    }),
  );
  const height = footTop + qr + 16 + 28 + PAD;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(w)}" height="${String(height)}" viewBox="0 0 ${String(w)} ${String(height)}">${parts.join('')}</svg>`;
  return { svg, width: w, height };
}
