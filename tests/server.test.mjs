// End-to-end HTTP tests for mobile-viewer's zero-dependency server.
//
// Run with:  node --test tests/server.test.mjs
//
// The test starts server.js as a child process on an ephemeral port with a
// temporary MOBILE_ROOT and MOBILE_DATA_DIR. No real photos or local data are
// touched.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let tmp = '';
let mediaRoot = '';
let dataDir = '';
let child = null;
let base = '';
let stderr = '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function seed(rel, content, mtime) {
  const file = path.join(mediaRoot, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mtime) {
    const t = new Date(mtime);
    fs.utimesSync(file, t, t);
  }
  return file;
}

async function api(pathname, options = {}) {
  const init = { method: options.method || 'GET', headers: { ...(options.headers || {}) } };
  if (options.body !== undefined) init.body = options.body;
  const res = await fetch(base + pathname, init);
  const type = res.headers.get('content-type') || '';
  const body = type.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-viewer-test-'));
  mediaRoot = path.join(tmp, 'media');
  dataDir = path.join(tmp, 'data');
  for (const d of ['picture', 'video', 'document']) fs.mkdirSync(path.join(mediaRoot, d), { recursive: true });

  seed('picture/2025/a-old.jpg', 'OLD-IMAGE-BYTES', '2025-05-15T12:00:00Z');
  seed('picture/2026/b-new.jpg', 'NEW-IMAGE-BYTES', '2026-03-20T12:00:00Z');
  seed('picture/2026/c-mid.jpg', 'MID-IMAGE-BYTES', '2026-03-10T12:00:00Z');
  seed('picture/.ignored.jpg', 'HIDDEN', '2026-03-21T12:00:00Z');
  seed('picture/.hidden-dir/x.jpg', 'HIDDEN', '2026-03-21T12:00:00Z');
  seed('video/clip.mp4', Buffer.alloc(4096, 7), '2026-02-01T12:00:00Z');
  seed('document/notes.txt', 'hello mobile-viewer\n', '2026-01-01T12:00:00Z');
  fs.writeFileSync(path.join(tmp, 'outside.txt'), 'TOP-SECRET-OUTSIDE-ROOT');

  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', MOBILE_ROOT: mediaRoot, MOBILE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  const port = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server did not start in time. stdout=${out} stderr=${stderr}`)), 15000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const m = /listening on http:\/\/[^:]+:(\d+)/.exec(out);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early code=${code} stderr=${stderr}`)); });
  });
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  try { if (child) child.kill(); } catch { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ---------------------------------------------------------------- static

test('serves the single-page app and web manifest', async () => {
  const page = await api('/');
  assert.equal(page.status, 200);
  assert.match(String(page.headers.get('content-type')), /text\/html/);
  assert.match(page.body.toString('utf8'), /<!DOCTYPE html>/i);

  const manifest = await api('/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  const json = JSON.parse(manifest.body.toString('utf8'));
  assert.equal(json.short_name, '手机图库');
  assert.doesNotMatch(JSON.stringify(json), /D:\\|fishpool/i);

  const missing = await api('/not-here.html');
  assert.equal(missing.status, 404);
});

// ---------------------------------------------------------------- discovery

test('GET /api/stats reports the configured root and actual port', async () => {
  const r = await api('/api/stats');
  assert.equal(r.status, 200);
  assert.equal(r.body.root, mediaRoot);
  assert.equal(r.body.port, Number(new URL(base).port));
  assert.equal(typeof r.body.uptime, 'number');
});

test('GET /api/list browses directories and hides dotfiles', async () => {
  const root = await api('/api/list?path=/');
  assert.equal(root.status, 200);
  assert.equal(root.body.parent, null);
  assert.deepEqual(root.body.entries.map((e) => e.name).sort(), ['document', 'picture', 'video']);
  assert.ok(root.body.entries.every((e) => e.dir === true));

  const pic = await api('/api/list?path=/picture');
  assert.equal(pic.status, 200);
  const names = pic.body.entries.map((e) => e.name);
  assert.ok(names.includes('2026'));
  assert.ok(!names.includes('.ignored.jpg'), 'dotfiles are hidden');
  assert.ok(!names.includes('.hidden-dir'), 'hidden dirs are hidden');

  const doc = await api('/api/list?path=/document');
  assert.equal(doc.body.entries[0].name, 'notes.txt');
  assert.equal(doc.body.entries[0].dir, false);

  const notDir = await api('/api/list?path=/document/notes.txt');
  assert.equal(notDir.status, 404);
});

test('GET /api/media returns newest-first sorted images, paging and thumb URLs', async () => {
  const r = await api('/api/media?type=image&offset=0&limit=120');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 3, 'dotfiles must not be counted');
  assert.deepEqual(r.body.items.map((i) => i.name), ['b-new.jpg', 'c-mid.jpg', 'a-old.jpg']);
  assert.ok(r.body.items.every((i) => i.thumb.startsWith('/api/thumb?path=')));
  assert.equal(r.body.items[0].path, '/picture/2026/b-new.jpg');

  const page2 = await api('/api/media?type=image&offset=1&limit=1');
  assert.equal(page2.body.items.length, 1);
  assert.equal(page2.body.items[0].name, 'c-mid.jpg');
  assert.equal(page2.body.offset, 1);

  const video = await api('/api/media?type=video&offset=0&limit=10');
  assert.equal(video.body.total, 1);
  assert.equal(video.body.items[0].name, 'clip.mp4');
  assert.equal(video.body.items[0].thumb, null);
});

test('GET /api/months groups images by month and marks undated files', async () => {
  const r = await api('/api/months?type=image');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 3);
  assert.equal(r.body.undatedFrom, -1);
  assert.equal(r.body.months[0].ym, '2026-03');
  assert.equal(r.body.months[0].count, 2);
  assert.equal(r.body.months[0].offset, 0);
  assert.equal(r.body.months[1].count, 1);

  // undated.json is read relative to MOBILE_DATA_DIR and moves matching items to the end.
  fs.writeFileSync(path.join(dataDir, 'undated.json'), JSON.stringify(['/picture/2026/b-new.jpg']));
  const m = await api('/api/media?type=image&offset=0&limit=10');
  assert.equal(m.body.items[m.body.items.length - 1].name, 'b-new.jpg');
  assert.equal(m.body.items[m.body.items.length - 1].undated, true);
  const months = await api('/api/months?type=image');
  assert.ok(months.body.undatedFrom >= 0);
  fs.unlinkSync(path.join(dataDir, 'undated.json'));
});

// ---------------------------------------------------------------- file serving

test('GET /api/thumb falls back to the original image bytes when no cache exists', async () => {
  const r = await api('/api/thumb?path=%2Fpicture%2F2026%2Fb-new.jpg');
  assert.equal(r.status, 200);
  assert.equal(r.body.toString('utf8'), 'NEW-IMAGE-BYTES');
  const bad = await api('/api/thumb?path=%2Fpicture%2Fnope.jpg');
  assert.equal(bad.status, 404);
});

test('GET /api/file serves full content, supports byte ranges, and /api/download is an attachment', async () => {
  const full = await api('/api/file?path=%2Fvideo%2Fclip.mp4');
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.body.length, 4096);

  const part = await api('/api/file?path=%2Fvideo%2Fclip.mp4', { headers: { Range: 'bytes=10-59' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-59/4096');
  assert.equal(part.headers.get('content-length'), '50');
  assert.equal(part.body.length, 50);
  assert.ok(part.body.equals(Buffer.alloc(50, 7)));

  const suffix = await api('/api/file?path=%2Fvideo%2Fclip.mp4', { headers: { Range: 'bytes=-100' } });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 3996-4095/4096');

  const invalid = await api('/api/file?path=%2Fvideo%2Fclip.mp4', { headers: { Range: 'bytes=99999-' } });
  assert.equal(invalid.status, 416);

  const doc = await api('/api/download?path=%2Fdocument%2Fnotes.txt');
  assert.equal(doc.status, 200);
  assert.equal(doc.body.toString('utf8'), 'hello mobile-viewer\n');
  assert.match(doc.headers.get('content-disposition'), /attachment; filename\*=UTF-8''notes\.txt/);
});

test('missing and out-of-root paths are rejected', async () => {
  const missing = await api('/api/file');
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, 'missing path');

  for (const rel of ['/../outside.txt', '/picture/../../outside.txt', '..\\outside.txt', '/..']) {
    const r = await api('/api/file?path=' + encodeURIComponent(rel));
    assert.equal(r.status, 403, `expected 403 for ${rel}, got ${r.status}`);
    assert.equal(r.body.error, 'path out of root');
    assert.doesNotMatch(JSON.stringify(r.body), /TOP-SECRET/);
  }

  const unknown = await api('/api/does-not-exist');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'unknown api');
});

test('GET /api/filemeta returns size and extension', async () => {
  const r = await api('/api/filemeta?path=' + encodeURIComponent('/document/notes.txt'));
  assert.equal(r.status, 200);
  assert.equal(r.body.ext, '.txt');
  assert.equal(r.body.size, fs.statSync(path.join(mediaRoot, 'document/notes.txt')).size);
  const missing = await api('/api/filemeta?path=' + encodeURIComponent('/nope.txt'));
  assert.equal(missing.status, 404);
});

// ---------------------------------------------------------------- import

test('POST /api/import sanitizes the name, stores under 手机导入 and preserves mtime', async () => {
  const taken = Date.UTC(2025, 11, 1, 8, 30, 0);
  const r = await api('/api/import?name=' + encodeURIComponent('../../evil.jpg') + '&mtime=' + taken + '&type=image', {
    method: 'POST',
    body: Buffer.from('UPLOADED-IMAGE'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.path, '/picture/手机导入/evil.jpg');
  const saved = path.join(mediaRoot, 'picture', '手机导入', 'evil.jpg');
  assert.ok(fs.existsSync(saved), 'file stays inside picture/手机导入');
  assert.equal(fs.readFileSync(saved, 'utf8'), 'UPLOADED-IMAGE');
  assert.ok(Math.abs(fs.statSync(saved).mtimeMs - taken) < 2000, 'mtime preserved');

  const again = await api('/api/import?name=evil.jpg&mtime=' + taken + '&type=image', { method: 'POST', body: Buffer.from('SECOND') });
  assert.equal(again.body.path, '/picture/手机导入/evil_1.jpg');

  const vid = await api('/api/import?name=' + encodeURIComponent('clip copy.mov') + '&type=video', { method: 'POST', body: Buffer.from('video-bytes') });
  assert.equal(vid.status, 200);
  assert.match(vid.body.path, /^\/video\/手机导入\/clip copy/);
  assert.ok(fs.existsSync(path.join(mediaRoot, 'video', '手机导入', fs.readdirSync(path.join(mediaRoot, 'video', '手机导入'))[0])));
});

// ---------------------------------------------------------------- trash / delete

test('DELETE /api/item moves a file to the recoverable trash and appends to trash-index', async () => {
  seed('picture/delete-me.jpg', 'TO-DELETE', '2026-04-01T00:00:00Z');
  const r = await api('/api/item?path=' + encodeURIComponent('/picture/delete-me.jpg'), { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(!fs.existsSync(path.join(mediaRoot, 'picture', 'delete-me.jpg')), 'original is gone');
  assert.ok(r.body.moved.startsWith(dataDir), 'moved into data dir');
  assert.ok(fs.existsSync(r.body.moved));
  assert.equal(fs.readFileSync(r.body.moved, 'utf8'), 'TO-DELETE');

  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'trash-index.jsonl'), 'utf8').trim().split('\n').pop());
  assert.equal(record.origin, path.join(mediaRoot, 'picture', 'delete-me.jpg'));
  assert.equal(record.trash, r.body.moved);

  // Restore manually and confirm it is visible again.
  fs.copyFileSync(r.body.moved, record.origin);
  const list = await api('/api/list?path=/picture');
  assert.ok(list.body.entries.some((e) => e.name === 'delete-me.jpg'));
});

test('POST /api/delete-batch reports per-path results and moves existing files to trash', async () => {
  seed('document/batch1.txt', 'BATCH-1', '2026-04-01T00:00:00Z');
  seed('document/batch2.txt', 'BATCH-2', '2026-04-01T00:00:00Z');
  const r = await api('/api/delete-batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paths: ['/document/batch1.txt', '/document/batch2.txt', '/document/missing.txt'] }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.results.length, 3);
  assert.deepEqual(r.body.results.map((x) => x.ok), [true, true, false]);
  assert.ok(!fs.existsSync(path.join(mediaRoot, 'document', 'batch1.txt')));
  assert.ok(!fs.existsSync(path.join(mediaRoot, 'document', 'batch2.txt')));
  assert.ok(fs.existsSync(r.body.results[0].moved));
  assert.ok(r.body.results[0].moved.includes('batch1.txt'));

  const empty = await api('/api/delete-batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [] }) });
  assert.equal(empty.status, 400);
  const bad = await api('/api/delete-batch', { method: 'POST', body: 'not json' });
  assert.equal(bad.status, 400);
});

test('server remains alive and responsive after the test flow', async () => {
  await sleep(50);
  const r = await api('/api/stats');
  assert.equal(r.status, 200);
  assert.equal(child.exitCode, null, `server should still be running. stderr=${stderr}`);
});
