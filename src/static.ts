import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

/**
 * Serves the renderer folder on 127.0.0.1 at a free port, for the local headless Chrome only
 * (module scripts do not load from file://). Never reachable from another machine.
 */
export async function serveFolder(
  dir: string,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const root = normalize(dir).replace(/[\\/]+$/, '');
  const server: Server = createServer((req, res) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const file = normalize(join(root, path === '/' ? 'render.html' : path));
    // Inside the folder only: `root + sep`, so a sibling such as `renderer-x` is refused too.
    if (!file.startsWith(root + sep) || req.method !== 'GET') {
      res.writeHead(403).end();
      return;
    }
    readFile(file)
      .then((body) => {
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
        res.end(body);
      })
      .catch(() => {
        res.writeHead(404).end();
      });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${String(port)}/render.html`,
    close: async () =>
      new Promise((r) => {
        server.close(() => {
          r();
        });
      }),
  };
}
