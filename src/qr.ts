import qrcode from 'qrcode-generator';

/** A real, scannable QR code as one SVG path in `color`, `size` px square at (x, y). */
export function qrSvg(text: string, x: number, y: number, size: number, color: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (qr.isDark(r, c)) {
        d += `M${String(c)} ${String(r)}h1v1h-1z`;
      }
    }
  }
  const s = size / n;
  return `<g transform="translate(${String(x)} ${String(y)}) scale(${String(s)})" shape-rendering="crispEdges"><path d="${d}" fill="${color}"/></g>`;
}
