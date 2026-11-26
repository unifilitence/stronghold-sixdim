/**
 * Zero-dependency local dev server for stronghold-sixdim.
 * Serves `public/`, `/vendor/tesseract.min.js`, and mounts local equivalents of
 * Cloudflare Pages Functions (`/api/baseline`, `/api/submit`) backed by `.tmp/local-db.json`.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateStats } from './public/js/validator.js';
import { computeRawMetrics, buildLiveBaseline } from './public/js/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const TMP_DIR = path.join(__dirname, '.tmp');
const DB_FILE = path.join(TMP_DIR, 'local-db.json');
const PORT = Number(process.env.PORT || 8792);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function loadDb() {
  try {
    if (!fs.existsSync(DB_FILE)) return {};
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveDb(db) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function computeBaselineFromDb(db) {
  const rows = Object.values(db).filter((r) => r.totalGames >= 5);
  return buildLiveBaseline(rows);
}

function sendJson(res, status, obj) {
  const text = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  if (pathname === '/api/baseline' && req.method === 'GET') {
    const db = loadDb();
    return sendJson(res, 200, computeBaselineFromDb(db));
  }

  if (pathname === '/api/submit' && req.method === 'POST') {
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return sendJson(res, 400, { ok: false, code: 'ERR_INVALID_JSON', message: '请求体不是合法 JSON' });
    }
    const v = validateStats(body);
    if (!v.ok) {
      return sendJson(res, 400, { ok: false, code: v.code, message: v.message });
    }
    const data = v.data;
    const raw = computeRawMetrics(data);
    const seed = typeof body.clientId === 'string' && body.clientId.length >= 8 ? body.clientId : 'local-dev';
    const hash = crypto.createHash('sha256').update(`sh-v1:${seed}`).digest('hex');

    const inputSource = ['ocr', 'ocr_edited', 'manual'].includes(body.inputSource)
      ? body.inputSource
      : 'manual';
    const db = loadDb();
    db[hash] = {
      totalGames: data.totalGames,
      winRate: raw.winRate,
      avgTrophies: raw.avgTrophies,
      highDiffRatio: raw.highDiffRatio,
      effPerGame: raw.effPerGame,
      inputSource,
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    const baseline = computeBaselineFromDb(db);
    return sendJson(res, 200, { ok: true, code: 'OK', sampleCount: baseline.sampleCount, baseline });
  }

  // Local vendor tesseract.min.js fallback
  if (pathname === '/vendor/tesseract.min.js') {
    const tessPath = path.join(__dirname, 'node_modules', 'tesseract.js', 'dist', 'tesseract.min.js');
    if (fs.existsSync(tessPath)) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      fs.createReadStream(tessPath).pipe(res);
      return;
    }
  }

  // Static files under public/
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(full);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[stronghold-sixdim] Local dev server running at http://127.0.0.1:${PORT}`);
});
