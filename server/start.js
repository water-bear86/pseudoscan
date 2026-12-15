import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createApi, setActionHeaders } from './plugin.js';
import { isAddress } from './names.js';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

// The build is small. Index and compress it once, so no request path is ever
// passed to a filesystem function. Ignore symlinks, dotfiles and source maps.
function loadAssets(root) {
  const assets = new Map();
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      const route = prefix + entry.name;
      if (entry.isDirectory()) visit(path, route + '/');
      // Only the public discovery manifest is a downloadable JSON asset.
      const type = route === '/actions.json' ? 'application/json' : MIME.get(extname(entry.name));
      if (!entry.isFile() || !type) continue;
      const body = readFileSync(path);
      const gzip = body.length > 1024 && /^(text\/|image\/svg)/.test(type) ? gzipSync(body) : null;
      const cache = /^\/assets\/.+-[\w-]{8,}\./.test(route)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
      assets.set(route, { body, gzip, type, cache });
    }
  }
  visit(root, '/');
  if (!assets.has('/index.html')) throw new Error('Missing dist/index.html. Run npm run build first.');
  assets.set('/', assets.get('/index.html'));
  return assets;
}

function acceptsGzip(value = '') {
  return value.split(',').some((item) => {
    const [encoding, weight] = item.trim().toLowerCase().split(/\s*;\s*q=/);
    return encoding === 'gzip' && (weight === undefined || Number(weight) > 0);
  });
}

export function createProductionServer(root = DIST) {
  const assets = loadAssets(root);
  const api = createApi({ hosted: true, coinGeckoKey: process.env.COINGECKO_API_KEY });
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
      "form-action 'self'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://static.datapi.jup.ag https://cdn.dexscreener.com https://ipfs.io https://assets.coingecko.com https://coin-images.coingecko.com",
    ].join('; '));
    const missing = () => res.writeHead(404).end();
    try {
      const route = req.url.split('?')[0];
      if (route.startsWith('/api/')) return await api(req, res, missing);
      if (route === '/actions.json') {
        setActionHeaders(res);
        if (req.method === 'OPTIONS') return res.writeHead(204).end();
      }
      const report = route.startsWith('/token/') && isAddress(route.slice('/token/'.length));
      const asset = assets.get(report ? '/index.html' : route);
      if (!asset) return missing();
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      const compressed = asset.gzip && acceptsGzip(req.headers['accept-encoding']);
      const body = compressed ? asset.gzip : asset.body;
      if (asset.gzip) res.setHeader('Vary', 'Accept-Encoding');
      if (compressed) res.setHeader('Content-Encoding', 'gzip');
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Length': body.length,
        'Cache-Control': asset.cache,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      if (res.headersSent) return res.destroy();
      res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"Request failed."}');
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 8080);
  const server = createProductionServer();
  server.listen(port, '0.0.0.0', () => console.log('PSEUDO listening on port ' + port));
  process.once('SIGTERM', () => server.close());
}
