#!/usr/bin/env node
/**
 * Serves a built alpha05 `dist` for the speed tier (#4443 part 2), the way
 * the deployed app reaches a phone: every text file compressed (gzip; the
 * live host serves brotli, which is smaller, so these timings lean slow),
 * and a path with no file answered with `index.html`, as the host's
 * single-page fallback does. `vite preview` sends files uncompressed, which
 * on a slow network profile would measure bytes no visitor downloads.
 *
 *   node static-server.mjs <distDir> <port>
 */
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const [distArg, portArg] = process.argv.slice(2);
const dist = resolve(distArg ?? 'dist');
const port = Number(portArg ?? 4176);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt']);
const cache = new Map();

function load(file) {
  let entry = cache.get(file);
  if (!entry) {
    const body = readFileSync(file);
    const ext = extname(file);
    entry = { body, gz: COMPRESS.has(ext) ? gzipSync(body, { level: 6 }) : null, type: TYPES[ext] ?? 'application/octet-stream' };
    cache.set(file, entry);
  }
  return entry;
}

function resolveFile(urlPath) {
  const rel = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const candidate = join(dist, rel);
  if (!candidate.startsWith(dist)) return null;
  try {
    const st = statSync(candidate);
    if (st.isFile()) return candidate;
    if (st.isDirectory()) return resolveFile(join(rel, 'index.html'));
  } catch {
    /* no such file */
  }
  // A page route: the single-page fallback. A missing asset stays a 404.
  return extname(rel) ? null : join(dist, 'index.html');
}

createServer((req, res) => {
  const file = resolveFile(req.url ?? '/');
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  const { body, gz, type } = load(file);
  const headers = { 'content-type': type, 'cache-control': file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': gz.length, vary: 'accept-encoding' }).end(gz);
  } else {
    res.writeHead(200, { ...headers, 'content-length': body.length }).end(body);
  }
}).listen(port, '127.0.0.1', () => console.log(`serving ${dist} on http://127.0.0.1:${port}`));
