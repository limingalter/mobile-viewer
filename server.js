'use strict';
/**
 * mobile-viewer - browse the media and documents on your computer from your phone.
 * Zero-dependency Node HTTP server.
 *
 * Environment:
 *   PORT            listen port (default 8787)
 *   HOST            bind address (default 0.0.0.0)
 *   MOBILE_ROOT     media root, contains picture/ video/ document/ (default ~/mobile)
 *   MOBILE_DATA_DIR cache/trash/state directory (default <project>/data)
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.resolve(process.env.MOBILE_ROOT || path.join(os.homedir(), 'mobile'));
const PROJECT = __dirname;
const DATA_DIR = process.env.MOBILE_DATA_DIR ? path.resolve(process.env.MOBILE_DATA_DIR) : path.join(PROJECT, 'data');
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
const TRASH_DIR = path.join(DATA_DIR, 'trash');
const THUMB_MAX = 480;

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.heif', '.tif', '.tiff', '.svg', '.avif', '.jfif']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.3gp', '.3g2', '.webm', '.m4v', '.flv', '.wmv', '.mpg', '.mpeg', '.m2ts', '.ts']);
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.log', '.json', '.js', '.py', '.c', '.cpp', '.h', '.hpp', '.java', '.vue', '.html', '.css', '.xml', '.yml', '.yaml', '.ini', '.cfg', '.conf']);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.heic': 'image/heic', '.heif': 'image/heif',
  '.svg': 'image/svg+xml', '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.m4v': 'video/x-m4v', '.3gp': 'video/3gpp', '.avi': 'video/x-msvideo',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.epub': 'application/epub+zip', '.rtf': 'application/rtf', '.zip': 'application/zip',
};

fs.mkdirSync(THUMB_DIR, { recursive: true });
fs.mkdirSync(TRASH_DIR, { recursive: true });

function httpError(status, msg) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

/** 把相对路径安全解析到 ROOT 内；越界抛 403 */
function resolveSafe(rel) {
  if (typeof rel !== 'string' || rel.trim() === '') throw httpError(400, 'missing path');
  const clean = rel.replace(/\\/g, '/');
  const abs = path.resolve(ROOT, '.' + (clean.startsWith('/') ? clean : '/' + clean));
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw httpError(403, 'path out of root');
  return abs;
}

function toRel(abs) {
  const r = path.relative(ROOT, abs).replace(/\\/g, '/');
  return '/' + r;
}

function extOf(name) {
  return path.extname(name).toLowerCase();
}

/** 缩略图 key 只看路径，不看 mtime：调整文件时间不会让缩略图失效 */
function thumbName(relPath) {
  const h = crypto.createHash('md5').update(relPath).digest('hex');
  return h + '.jpg';
}

/** 没有真实时间的文件（文件名和 EXIF 都解析不出），排到列表末尾 */
const UNDATED_FILE = path.join(DATA_DIR, 'undated.json');
let undatedSet = new Set();
let undatedStamp = 0;
function loadUndated() {
  try {
    const st = fs.statSync(UNDATED_FILE);
    if (st.mtimeMs !== undatedStamp) {
      undatedStamp = st.mtimeMs;
      const arr = JSON.parse(fs.readFileSync(UNDATED_FILE, 'utf8'));
      undatedSet = new Set(Array.isArray(arr) ? arr : []);
    }
  } catch {
    undatedSet = new Set();
  }
}

async function walkFiltered(dir, baseRel, filterExt, opts = {}) {
  const items = [];
  const stack = [[dir, baseRel]];
  while (stack.length) {
    const [cur, rel] = stack.pop();
    let ents;
    try {
      ents = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue; // 跳过隐藏目录/文件
      const full = path.join(cur, e.name);
      const r = rel + '/' + e.name;
      if (e.isDirectory()) {
        stack.push([full, r]);
      } else if (e.isFile() && (!filterExt || filterExt.has(extOf(e.name)))) {
        const st = await fsp.stat(full).catch(() => null);
        if (st) items.push({ path: r, name: e.name, size: st.size, mtime: Math.round(st.mtimeMs), ext: extOf(e.name), undated: undatedSet.has(r) });
      }
    }
  }
  items.sort((a, b) => ((a.undated ? 1 : 0) - (b.undated ? 1 : 0)) || (b.mtime - a.mtime));
  return items;
}

async function listDir(relDir) {
  const abs = resolveSafe(relDir || '/');
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isDirectory()) throw httpError(404, 'not a directory');
  const ents = await fsp.readdir(abs, { withFileTypes: true });
  const entries = [];
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(abs, e.name);
    const s = await fsp.stat(full).catch(() => null);
    if (!s) continue;
    entries.push({
      path: toRel(full),
      name: e.name,
      dir: e.isDirectory(),
      size: e.isDirectory() ? 0 : s.size,
      mtime: Math.round(s.mtimeMs),
      ext: e.isDirectory() ? '' : extOf(e.name),
    });
  }
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'zh'));
  return { path: toRel(abs), parent: abs === ROOT ? null : toRel(path.dirname(abs)), entries };
}

/** 安全的文件流输出：客户端中途断开不抛未捕获异常 */
function pipeSafe(rs, res) {
  rs.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => { try { rs.destroy(); } catch {} });
  res.on('error', () => { try { rs.destroy(); } catch {} });
  rs.pipe(res);
}
function guessContentType(p) {
  return MIME[extOf(p)] || 'application/octet-stream';
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m) return null;
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return null;
  if (start === null) { start = Math.max(0, size - end); end = size - 1; }
  else if (end === null) end = size - 1;
  if (start > end || start >= size) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

async function streamFile(req, res, absPath, { attachment = false } = {}) {
  const st = await fsp.stat(absPath).catch(() => null);
  if (!st || !st.isFile()) throw httpError(404, 'file not found');
  const type = guessContentType(absPath);
  const size = st.size;
  const isVideo = type.startsWith('video/') || type === 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': isVideo ? 'bytes' : 'none',
    'Cache-Control': 'no-cache',
  };
  if (attachment) {
    const name = path.basename(absPath);
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  const range = isVideo ? parseRange(req.headers.range, size) : null;
  if (range && range.invalid) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
    headers['Content-Length'] = range.end - range.start + 1;
    res.writeHead(206, headers);
    pipeSafe(fs.createReadStream(absPath, { start: range.start, end: range.end }), res);
  } else {
    headers['Content-Length'] = size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    pipeSafe(fs.createReadStream(absPath), res);
  }
}

async function sendThumb(res, relPath) {
  const abs = resolveSafe(relPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw httpError(404, 'not found');
  const tName = thumbName(relPath);
  const tPath = path.join(THUMB_DIR, tName);
  const ts = await fsp.stat(tPath).catch(() => null);
  if (!ts) {
    // 缩略图尚未生成：回退原图
    return streamFile({ headers: {} }, res, abs);
  }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': ts.size,
    'Cache-Control': 'public, max-age=86400',
  });
  pipeSafe(fs.createReadStream(tPath), res);
}

async function moveToTrash(relPath) {
  const abs = resolveSafe(relPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw httpError(404, 'not found');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(abs);
  let target = path.join(TRASH_DIR, `${stamp}__${base}`);
  let i = 1;
  while (fs.existsSync(target)) target = path.join(TRASH_DIR, `${stamp}__${i++}__${base}`);
  await fsp.rename(abs, target);
  const originFile = path.join(DATA_DIR, 'trash-index.jsonl');
  await fsp.appendFile(originFile, JSON.stringify({ trash: target, origin: abs, at: Date.now() }) + '\n').catch(() => {});
  return { moved: target, origin: abs, size: st.size };
}

function json(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const PUBLIC_DIR = path.join(PROJECT, 'public');

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const abs = path.resolve(PUBLIC_DIR, '.' + rel);
  if (abs !== PUBLIC_DIR && !abs.startsWith(PUBLIC_DIR + path.sep)) throw httpError(403, 'forbidden');
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw httpError(404, 'not found');
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': st.size,
    'Cache-Control': path.basename(abs) === 'index.html' ? 'no-cache' : 'public, max-age=3600',
  });
  pipeSafe(fs.createReadStream(abs), res);
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = u.pathname;
    const q = u.searchParams;

    if (p.startsWith('/api/')) {
      if (p === '/api/stats') {
        const bound = server.address();
        return json(res, { root: ROOT, port: bound && typeof bound === 'object' ? bound.port : PORT, uptime: Math.round(process.uptime()) });
      }
      if (p === '/api/months') {
        loadUndated();
        const mtype = q.get('type') || 'image';
        const mdir = mtype === 'video' ? path.join(ROOT, 'video') : path.join(ROOT, 'picture');
        const mexts = mtype === 'video' ? VIDEO_EXT : IMAGE_EXT;
        const mitems = await walkFiltered(mdir, mtype === 'video' ? '/video' : '/picture', mexts);
        const months = [];
        let undatedFrom = -1;
        for (let i = 0; i < mitems.length; i++) {
          const it = mitems[i];
          if (it.undated) { if (undatedFrom < 0) undatedFrom = i; continue; }
          const d = new Date(it.mtime);
          const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
          const last = months[months.length - 1];
          if (!last || last.ym !== ym) months.push({ ym, offset: i, count: 1 });
          else last.count++;
        }
        return json(res, { months, total: mitems.length, undatedFrom });
      }
      if (p === '/api/import' && req.method === 'POST') {
        const rawName = q.get('name') || 'import.bin';
        const mtimeMs = Number(q.get('mtime') || Date.now());
        const isVideo = (q.get('type') || 'image') === 'video';
        const safeName = path.basename(String(rawName)).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 180) || 'import.bin';
        const destDir = isVideo ? path.join(ROOT, 'video', '手机导入') : path.join(ROOT, 'picture', '手机导入');
        await fsp.mkdir(destDir, { recursive: true });
        let target = path.join(destDir, safeName);
        const parsed = path.parse(safeName);
        let n = 1;
        while (fs.existsSync(target)) target = path.join(destDir, `${parsed.name}_${n++}${parsed.ext}`);
        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(target);
          req.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
          req.on('error', reject);
        });
        const ts = Number.isFinite(mtimeMs) && mtimeMs > 946684800000 ? mtimeMs / 1000 : Date.now() / 1000;
        await fsp.utimes(target, ts, ts).catch(() => {});
        const st = await fsp.stat(target).catch(() => ({ size: 0 }));
        return json(res, { ok: true, path: toRel(target), size: st.size, mtime: Math.round(ts * 1000) });
      }
      if (p === '/api/media') {
        loadUndated();
        const type = q.get('type') || 'image';
        const dir = type === 'video' ? path.join(ROOT, 'video') : path.join(ROOT, 'picture');
        const exts = type === 'video' ? VIDEO_EXT : IMAGE_EXT;
        const items = await walkFiltered(dir, type === 'video' ? '/video' : '/picture', exts);
        const offset = Math.max(0, Number(q.get('offset') || 0));
        const limit = Math.min(500, Math.max(1, Number(q.get('limit') || 120)));
        const slice = items.slice(offset, offset + limit);
        return json(res, {
          total: items.length,
          offset,
          limit,
          items: slice.map((it) => ({
            ...it,
            thumb: type === 'image' ? `/api/thumb?path=${encodeURIComponent(it.path)}` : null,
          })),
        });
      }
      if (p === '/api/list') {
        return json(res, await listDir(q.get('path') || '/'));
      }
      if (p === '/api/thumb') {
        return await sendThumb(res, q.get('path'));
      }
      if (p === '/api/file' || p === '/api/download') {
        const abs = resolveSafe(q.get('path'));
        return await streamFile(req, res, abs, { attachment: p === '/api/download' });
      }
      if (p === '/api/delete-batch' && req.method === 'POST') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c) => { body += c; if (body.length > 4e6) { try { req.destroy(); } catch {} } });
        req.on('end', async () => {
          let paths = [];
          try {
            const j = JSON.parse(body || '{}');
            paths = Array.isArray(j.paths) ? j.paths.filter((x) => typeof x === 'string') : [];
          } catch {
            return json(res, { ok: false, error: 'bad json' }, 400);
          }
          if (paths.length === 0) return json(res, { ok: false, error: 'empty paths' }, 400);
          if (paths.length > 2000) return json(res, { ok: false, error: 'too many' }, 400);
          const results = [];
          for (const rel of paths) {
            try {
              const r = await moveToTrash(rel);
              results.push({ ok: true, path: rel, moved: r.moved });
            } catch (e) {
              results.push({ ok: false, path: rel, error: e.message });
            }
          }
          return json(res, { ok: true, results });
        });
        return;
      }
      if (p === '/api/item' && req.method === 'DELETE') {
        const r = await moveToTrash(q.get('path'));
        return json(res, { ok: true, ...r });
      }
      if (p === '/api/filemeta') {
        const abs = resolveSafe(q.get('path'));
        const st = await fsp.stat(abs).catch(() => null);
        if (!st) throw httpError(404, 'not found');
        return json(res, { path: q.get('path'), size: st.size, mtime: Math.round(st.mtimeMs), ext: extOf(abs) });
      }
      throw httpError(404, 'unknown api');
    }

    return await serveStatic(req, res, p);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[ERR]', req.method, req.url, err);
    try {
      json(res, { error: err.message }, status);
    } catch { res.end(); }
  } finally {
    if (process.env.DEBUG) console.log(req.method, req.url, started ? `${Date.now() - started}ms` : '');
  }
});

server.listen(PORT, HOST, () => {
  const address = server.address();
  const shown = address && typeof address === 'object' ? address.address : HOST;
  const actualPort = address && typeof address === 'object' ? address.port : PORT;
  console.log(`mobile-viewer listening on http://${shown}:${actualPort}`);
  console.log(`root: ${ROOT}`);
  console.log(`thumbs: ${THUMB_DIR}`);
  console.log(`trash: ${TRASH_DIR}`);
});

// 兜底：任何漏网异常都不要让进程退出；响应流中断同理
process.on('uncaughtException', (err) => {
  console.error('[uncaught]', err && err.message ? err.message : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err && err.message ? err.message : err);
});
server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {}
});
