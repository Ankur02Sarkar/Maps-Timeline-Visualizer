import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

function localRoute(rootRelative, ownRoot = ROOT) {
  return { file: path.join(ownRoot, rootRelative), type: MIME[path.extname(rootRelative)] };
}

const ROUTES = {
  '/render/renderer.js': localRoute('src/render/renderer.js'),
  '/render/mercator.js': localRoute('src/planner/mercator.js'),
  '/render/renderer.css': localRoute('src/render/renderer.css'),
  '/fonts/archivo-latin-wght-normal.woff2': {
    file: path.join(
      ROOT,
      'node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2',
    ),
    type: 'font/woff2',
  },
  '/vendor/maplibre/maplibre-gl.mjs': {
    file: path.join(ROOT, 'node_modules/maplibre-gl/dist/maplibre-gl.mjs'),
    type: MIME['.mjs'],
  },
  '/vendor/maplibre/maplibre-gl-worker.mjs': {
    file: path.join(ROOT, 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs'),
    type: MIME['.mjs'],
  },
  '/vendor/maplibre/maplibre-gl-shared.mjs': {
    file: path.join(ROOT, 'node_modules/maplibre-gl/dist/maplibre-gl-shared.mjs'),
    type: MIME['.mjs'],
  },
  '/vendor/maplibre/maplibre-gl.css': {
    file: path.join(ROOT, 'node_modules/maplibre-gl/dist/maplibre-gl.css'),
    type: MIME['.css'],
  },
};

/**
 * Local static server for the capture page. The browser gets only the files
 * needed for rendering; the generated plan lives in memory for this run.
 */
export async function startRenderServer(plan) {
  const planJson = JSON.stringify(plan);
  const pageFile = path.join(ROOT, 'src/render/page.html');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405).end('Method Not Allowed');
        return;
      }
      if (url.pathname === '/') {
        const body = await fs.readFile(pageFile);
        res.writeHead(200, {
          'Content-Type': MIME['.html'],
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      if (url.pathname === '/plan.json') {
        res.writeHead(200, {
          'Content-Type': MIME['.json'],
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : planJson);
        return;
      }
      const route = ROUTES[url.pathname];
      if (route) {
        const body = await fs.readFile(route.file);
        res.writeHead(200, {
          'Content-Type': route.type,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(error?.message ?? error));
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
