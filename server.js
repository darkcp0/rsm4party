import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './src/db.js';
import { createHub } from './src/realtime.js';
import { createApi } from './src/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const cfg = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '0.0.0.0',
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  secureCookies: process.env.SECURE_COOKIES === '1',
  trustProxy: process.env.TRUST_PROXY !== '0',
};

const db = openDb(path.join(cfg.dataDir, 'rsm4party.db'));
const hub = createHub({ db, cfg });
const handleApi = createApi({ db, hub, cfg });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.webmanifest': 'application/manifest+json',
};

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https://i.ytimg.com https://img.youtube.com https:",
  "media-src 'self' https: blob:",
  "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com",
  "connect-src 'self' ws: wss: https:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function baseHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'SAMEORIGIN',
    'permissions-policy': 'geolocation=(), microphone=(self), camera=(self)',
    ...extra,
  };
}

function sendFile(req, res, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return notFound(res);
  }
  if (stat.isDirectory()) return notFound(res);
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size}-${Number(stat.mtimeMs).toString(36)}"`;
  const isHtml = ext === '.html';
  const headers = baseHeaders({
    'content-type': type,
    etag,
    'cache-control': isHtml ? 'no-store' : 'public, max-age=3600',
    'accept-ranges': 'bytes',
    ...(isHtml ? { 'content-security-policy': CSP } : {}),
  });

  if (req.headers['if-none-match'] === etag && !isHtml) {
    res.writeHead(304, headers);
    return res.end();
  }

  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const [startRaw, endRaw] = range.replace('bytes=', '').split('-');
    let start = startRaw ? parseInt(startRaw, 10) : 0;
    let end = endRaw ? parseInt(endRaw, 10) : stat.size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
      res.writeHead(416, baseHeaders({ 'content-range': `bytes */${stat.size}` }));
      return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${stat.size}`,
      'content-length': end - start + 1,
    });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }

  res.writeHead(200, { ...headers, 'content-length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function notFound(res) {
  const page = path.join(PUBLIC_DIR, '404.html');
  if (fs.existsSync(page)) {
    const body = fs.readFileSync(page);
    res.writeHead(404, baseHeaders({ 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }));
    return res.end(body);
  }
  res.writeHead(404, baseHeaders({ 'content-type': 'text/plain; charset=utf-8' }));
  res.end('Not found');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST' && req.method !== 'PATCH' && req.method !== 'DELETE') {
    res.writeHead(405, baseHeaders({ allow: 'GET, HEAD, POST, PATCH, DELETE' }));
    return res.end();
  }
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);

  const join = url.pathname.match(/^\/(?:join|r)\/([A-Za-z0-9]{4,12})$/);
  if (join) {
    res.writeHead(302, baseHeaders({ location: `/room.html?code=${join[1].toUpperCase()}` }));
    return res.end();
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, baseHeaders({ 'content-type': 'application/json' }));
    return res.end(JSON.stringify({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } }));
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  if (!path.extname(pathname)) pathname += '.html';
  const target = path.join(PUBLIC_DIR, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!target.startsWith(PUBLIC_DIR)) return notFound(res);
  sendFile(req, res, target);
});

hub.attach(server);

server.listen(cfg.port, cfg.host, () => {
  console.log(`RSM4PARTY listening on http://${cfg.host}:${cfg.port}  (data: ${cfg.dataDir})`);
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down.`);
  hub.close();
  server.close(() => {
    try {
      db.close();
    } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
