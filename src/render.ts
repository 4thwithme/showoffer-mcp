import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

/**
 * The site's font as static TTF (resvg reads no woff2): Inter Tight, OFL. The path works from
 * src/ in development and from dist/ in the npm package, both one level under the package root.
 */
const FONT_DIR = fileURLToPath(new URL('../assets/fonts/', import.meta.url));
const FONT_FILES = ['InterTight-400.ttf', 'InterTight-500.ttf', 'InterTight-600.ttf'].map((f) =>
  join(FONT_DIR, f),
);

/** SVG to PNG at `scale` with our fonts, no browser. */
export function svgToPng(svg: string, width: number, scale = 1): Buffer {
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.round(width * scale) },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Inter Tight',
      sansSerifFamily: 'Inter Tight',
    },
  })
    .render()
    .asPng();
  return Buffer.from(png);
}
