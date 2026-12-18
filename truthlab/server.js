// 0X_DENS TruthLab — production static server + project export endpoint.
// Serves the Vite build from ./dist and exposes a downloadable source ZIP.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip } from './scripts/zip.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
const EXPORT_SOURCE = process.env.EXPORT_SOURCE ? path.resolve(process.env.EXPORT_SOURCE) : ROOT;
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PROJECT_DIR = '0xdens-truthlab';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' blob: data:",
    "worker-src 'self' blob:",
    'frame-src https://www.youtube-nocookie.com https://www.youtube.com',
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
};

// ---------------------------------------------------------------------------
// Project export (source + built dist) as a ZIP
// ---------------------------------------------------------------------------
const EXPORT_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.vite', 'coverage', '.cache']);
let exportCache = null;

async function walk(dir, base, out, skipRel = new Set()) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(base, abs).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (EXPORT_SKIP_DIRS.has(entry.name) || skipRel.has(rel)) continue;
      await walk(abs, base, out, skipRel);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.log') || entry.name === '.DS_Store') continue;
      out.push({ abs, rel });
    }
  }
}

async function buildExportZip() {
  const sourceFiles = [];
  await walk(EXPORT_SOURCE, EXPORT_SOURCE, sourceFiles, new Set(['public/mediapipe']));
  const distFiles = [];
  await walk(DIST, DIST, distFiles);

  const entries = [];
  for (const f of sourceFiles) {
    entries.push({ name: `${PROJECT_DIR}/${f.rel}`, data: await fsp.readFile(f.abs) });
  }
  for (const f of distFiles) {
    entries.push({ name: `${PROJECT_DIR}/dist/${f.rel}`, data: await fsp.readFile(f.abs) });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const zip = createZip(entries);
  console.log(`[export] built project archive: ${entries.length} files, ${(zip.length / 1048576).toFixed(1)} MB`);
  return { zip, files: entries.length };
}

async function getExportZip() {
  if (!exportCache) {
    exportCache = await buildExportZip();
  }
  return exportCache;
}

// ---------------------------------------------------------------------------
// Static file serving
// ---------------------------------------------------------------------------
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const filePath = path.normalize(path.join(DIST, rel));
  if (!filePath.startsWith(DIST)) {
    return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain' });
  }
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    const ext = path.extname(rel);
    if (!ext || rel === '/index.html') {
      // Hash routing: unknown paths fall back to the app shell.
      return serveFile(res, path.join(DIST, 'index.html'), 'index.html');
    }
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  }
  return serveFile(res, filePath, path.basename(filePath));
}

async function serveFile(res, filePath, name) {
  let data;
  try {
    data = await fsp.readFile(filePath);
  } catch {
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  }
  const ext = path.extname(name).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const isHashed = /[-.][A-Za-z0-9_]{8,}\.(js|css|wasm|png|jpg|svg)$/.test(name);
  const cache = isHashed ? 'public, max-age=31536000, immutable' : 'no-cache';
  send(res, 200, data, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': cache,
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const { pathname } = url;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
        'Content-Type': 'application/json',
      });
    }

    if (pathname === '/api/health') {
      return send(
        res,
        200,
        JSON.stringify({ ok: true, app: '0X_DENS TruthLab', version: '1.0.0', uptime: Math.round(process.uptime()) }),
        { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      );
    }

    if (pathname === '/api/export.zip') {
      const { zip, files } = await getExportZip();
      return send(res, 200, zip, {
        'Content-Type': 'application/zip',
        'Content-Length': zip.length,
        'Content-Disposition': 'attachment; filename="0xdens-truthlab-project.zip"',
        'Cache-Control': 'no-store',
        'X-Export-Files': String(files),
      });
    }

    if (pathname.startsWith('/api/')) {
      return send(res, 404, JSON.stringify({ ok: false, error: 'not_found' }), { 'Content-Type': 'application/json' });
    }

    await serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[server] request failed:', err);
    send(res, 500, JSON.stringify({ ok: false, error: 'internal_error' }), { 'Content-Type': 'application/json' });
  } finally {
    if (process.env.LOG_REQUESTS === '1') {
      console.log(`[req] ${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - started}ms)`);
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[0X_DENS TruthLab] serving ${DIST} on http://${HOST}:${PORT}`);
});
