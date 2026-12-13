/**
 * 潮汐 · TIDE —— 联机排行榜服务器
 * 零依赖，只用 Node 内置模块。
 *
 *   node server.mjs            # 默认 8080
 *   PORT=9000 node server.mjs  # 指定端口
 *   NO_OPEN=1 node server.mjs  # 不自动打开浏览器
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'scores.json');

const MAX_ENTRIES = 1000;   // 存档最多保留多少条
const TOP_N = 20;           // 榜单最多显示多少名
const MAX_SCORE = 3000;     // 合理性上限
const RATE_MS = 1500;       // 同一 IP 两次提交的最小间隔

let entries = [];
let port = Number(process.env.PORT || 8080);
const clients = new Set();          // SSE 连接
const lastSubmit = new Map();       // ip -> ts
let saveTimer = null;
let dirty = false;

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */
async function load() {
  try {
    const raw = await fsp.readFile(DATA_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.entries)) entries = data.entries;
    console.log(`[data] 已载入 ${entries.length} 条成绩`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[data] 读取失败，从空开始:', e.message);
  }
}

function saveNow() {
  if (!dirty) return;
  dirty = false;
  const tmp = DATA_FILE + '.tmp';
  const body = JSON.stringify({ version: 1, entries }, null, 0);
  fs.mkdir(DATA_DIR, { recursive: true }, () => {
    fs.writeFile(tmp, body, (err) => {
      if (err) { console.error('[data] 写入失败', err.message); return; }
      fs.rename(tmp, DATA_FILE, (e2) => { if (e2) console.error('[data] 替换失败', e2.message); });
    });
  });
}

function saveLater() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
}

/* ------------------------------------------------------------------ */
/* 榜单计算                                                            */
/* ------------------------------------------------------------------ */
function sanitizeName(input) {
  let s = String(input == null ? '' : input);
  s = s.replace(/[\u0000-\u001f\u007f]/g, '');
  s = s.replace(/[<>&"'`\\/]/g, '');
  s = s.trim().slice(0, 12);
  if (!s) s = '匿名旅人';
  return s;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 同名只保留最高分，按分数降序 */
function bestPerName(list) {
  const map = new Map();
  for (const e of list) {
    const key = e.name.toLowerCase();
    const cur = map.get(key);
    if (!cur || e.score > cur.score || (e.score === cur.score && e.ts < cur.ts)) {
      map.set(key, e);
    }
  }
  return [...map.values()].sort((a, b) => b.score - a.score || a.ts - b.ts);
}

function boardData(range = 'all', limit = TOP_N) {
  const since = range === 'today' ? startOfToday() : 0;
  const pool = since ? entries.filter(e => e.ts >= since) : entries;
  const best = bestPerName(pool);
  return best.slice(0, limit).map((e, i) => ({
    rank: i + 1,
    name: e.name,
    score: e.score,
    peace: e.peace,
    title: e.title,
    combo: e.combo,
    ts: e.ts
  }));
}

function rankOfScore(score) {
  // 注意：此时新成绩已经进入 entries，所以只数「严格高于」它的
  const best = bestPerName(entries);
  let better = 0;
  for (const e of best) {
    if (e.score > score) better++;
  }
  return better + 1;
}

/* ------------------------------------------------------------------ */
/* SSE 推送                                                            */
/* ------------------------------------------------------------------ */
function snapshot() {
  return {
    type: 'snapshot',
    online: clients.size,
    total: entries.length,
    board: boardData('all'),
    today: boardData('today')
  };
}

function broadcast() {
  const data = JSON.stringify(snapshot());
  for (const res of clients) {
    try { res.write(`data: ${data}\n\n`); } catch (e) { clients.delete(res); }
  }
}

setInterval(() => {
  for (const res of clients) {
    try { res.write(': ping\n\n'); } catch (e) { clients.delete(res); }
  }
}, 25000).unref?.();

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                           */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function clientIP(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0')) { res.writeHead(400); res.end('bad path'); return; }

  const full = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!full.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }

  const ext = path.extname(full).toLowerCase();
  if (!MIME[ext]) { res.writeHead(404); res.end('not found'); return; }

  try {
    const stat = await fsp.stat(full);
    if (!stat.isFile()) throw new Error('not file');
    res.writeHead(200, {
      'Content-Type': MIME[ext],
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60'
    });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 not found');
  }
}

/* ------------------------------------------------------------------ */
/* 服务器                                                              */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  // CORS 预检
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    });
    res.end();
    return;
  }

  try {
    if (p === '/api/health') {
      sendJSON(res, 200, { ok: true, name: 'tide', online: clients.size, total: entries.length });
      return;
    }

    if (p === '/api/board') {
      const range = u.searchParams.get('range') === 'today' ? 'today' : 'all';
      const limit = Math.min(50, Math.max(1, Number(u.searchParams.get('limit')) || TOP_N));
      sendJSON(res, 200, {
        ok: true,
        range,
        online: clients.size,
        total: entries.length,
        board: boardData(range, limit)
      });
      return;
    }

    if (p === '/api/score' && req.method === 'POST') {
      const ip = clientIP(req);
      const now = Date.now();
      const prev = lastSubmit.get(ip) || 0;
      if (now - prev < RATE_MS) {
        sendJSON(res, 429, { ok: false, error: '提交太快了，慢一点' });
        return;
      }

      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw); } catch (e) { body = null; }
      if (!body || typeof body !== 'object') {
        sendJSON(res, 400, { ok: false, error: 'bad json' });
        return;
      }

      const score = Math.round(Number(body.score));
      if (!Number.isFinite(score) || score < 0 || score > MAX_SCORE) {
        sendJSON(res, 400, { ok: false, error: '分数不在合理范围' });
        return;
      }

      const entry = {
        id: now.toString(36) + Math.random().toString(36).slice(2, 6),
        name: sanitizeName(body.name),
        score,
        peace: Math.max(0, Math.min(100, Math.round(Number(body.peace) || 0))),
        title: sanitizeName(body.title).slice(0, 6),
        combo: Math.max(0, Math.min(999, Math.round(Number(body.combo) || 0))),
        golden: Math.max(0, Math.min(99, Math.round(Number(body.golden) || 0))),
        ts: now
      };

      lastSubmit.set(ip, now);
      entries.push(entry);

      // 超量时丢弃最低分（保留高分记录）
      if (entries.length > MAX_ENTRIES) {
        entries.sort((a, b) => b.score - a.score);
        entries.length = MAX_ENTRIES;
      }

      saveLater();
      broadcast();

      const rank = rankOfScore(score);
      const best = bestPerName(entries).find(e => e.name.toLowerCase() === entry.name.toLowerCase());
      sendJSON(res, 200, {
        ok: true,
        rank,
        best: best ? best.score : score,
        online: clients.size,
        board: boardData('all')
      });
      return;
    }

    if (p === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write('retry: 3000\n\n');
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      broadcast();          // 在线人数变化，通知所有人

      const drop = () => { clients.delete(res); broadcast(); };
      req.on('close', drop);
      req.on('error', drop);
      return;
    }

    await serveStatic(req, res, p);
  } catch (err) {
    console.error('[req]', err && err.message);
    if (!res.headersSent) sendJSON(res, 500, { ok: false, error: 'server error' });
    else res.end();
  }
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */
function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const key of Object.keys(nets)) {
    for (const ni of nets[key] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

function openBrowser(url) {
  if (process.env.NO_OPEN) return;
  // 云端平台（Render / Railway / Fly 等）没有桌面环境，跳过
  if (process.env.RENDER || process.env.DYNO || process.env.FLY_APP_NAME) return;
  try {
    let child = null;
    if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    // 关键：没有浏览器时 spawn 会异步抛 error，不接住会直接把进程干掉
    if (child) {
      child.on('error', () => {});
      child.unref();
    }
  } catch (e) { /* 忽略 */ }
}

function listen(p) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      if (e.code === 'EADDRINUSE' && p < 8095) { resolve(false); }
      else reject(e);
    };
    server.once('error', onError);
    server.listen(p, '0.0.0.0', () => {
      server.removeListener('error', onError);
      resolve(true);
    });
  });
}

async function main() {
  await load();
  const explicitPort = !!process.env.PORT;
  if (!(await listen(port))) {
    if (explicitPort) {
      console.error(`[error] 端口 ${port} 被占用，退出。`);
      process.exit(1);
    }
    for (let p = port + 1; p < 8095; p++) {
      if (await listen(p)) { port = p; break; }
    }
  } else {
    port = Number(server.address().port);
  }

  const local = `http://localhost:${port}`;
  console.log('');
  console.log('  ┌─────────────────────────────────────────────┐');
  console.log('  │            潮汐 · TIDE  联机版              │');
  console.log('  └─────────────────────────────────────────────┘');
  console.log('');
  console.log(`  本机打开:   ${local}`);
  for (const ip of lanAddresses()) {
    console.log(`  同一 Wi-Fi: http://${ip}:${port}`);
  }
  console.log('');
  console.log(`  当前成绩: ${entries.length} 条    在线: ${clients.size} 人`);
  console.log('  关闭这个窗口即可停止服务。');
  console.log('');

  openBrowser(local);
}

process.on('SIGINT', () => { saveNow(); setTimeout(() => process.exit(0), 300); });
process.on('SIGTERM', () => { saveNow(); setTimeout(() => process.exit(0), 300); });

main().catch((e) => {
  console.error('启动失败:', e);
  process.exit(1);
});
