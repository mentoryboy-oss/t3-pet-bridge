import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  readRows, eventFor, providerName, syncOnce, request, DEFAULT_REFRESH_MS,
  readRecentThreads, syncThreadsOnce
} from '../src/observer.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE orchestration_v2_projection_runs (
    run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, status TEXT, completed_at TEXT);
    CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT);`);
  return db;
}
function add(db, id, thread, ordinal, provider, status, done = null) {
  db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES(?,?,?,?,?,?)')
    .run(id, thread, ordinal, provider, status, done);
}
test('queued follow-up does not hide active run', () => {
  const db = fixture(); try {
    add(db,'1','alpha',1,'opencode','running');
    add(db,'2','alpha',2,'opencode','queued');
    assert.equal(readRows(db)[0].run_id, '1');
    assert.equal(eventFor(readRows(db)[0]).state,'running');
  } finally { db.close(); }
});
test('pending runtime request maps to needs input', () => {
  const db = fixture(); try {
    add(db,'1','alpha',1,'codex','running');
    db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('alpha','pending')");
    assert.equal(eventFor(readRows(db)[0]).state,'needs_input');
  } finally { db.close(); }
});
test('queued-only threads are not falsely running', () => {
  const db = fixture(); try { add(db,'2','beta',1,'opencode','queued'); assert.equal(readRows(db).length,0); }
  finally { db.close(); }
});
test('completed events expire and cancelled events are idle', () => {
  const db = fixture(); try {
    add(db,'1','old',1,'codex','completed','2020-01-01T00:00:00Z');
    add(db,'2','new',1,'antigravity','completed','2026-12-26T17:00:00Z');
    add(db,'3','cancel',1,'opencode','interrupted','2026-12-26T17:00:00Z');
    const events = readRows(db,'2026-12-26T16:59:00Z').map(eventFor);
    assert.deepEqual(events.map(x=>x.state).sort(),['idle','ready']);
  } finally { db.close(); }
});
test('provider mapping and conservative unknown fallback', () => {
  assert.equal(providerName('codex'),'Codex');
  assert.equal(providerName('antigravity'),'Gemini');
  assert.equal(providerName('opencode'),'OpenCode');
  assert.equal(providerName('unknown'),'Agent');
});
test('failed and waiting statuses map to pet states', () => {
  assert.equal(eventFor({thread_id:'x',provider:'codex',status:'failed',completed_at:'now'}).state,'blocked');
  assert.equal(eventFor({thread_id:'x',provider:'opencode',status:'waiting'}).state,'needs_input');
});
test('payload includes no input or prompt data', () => {
  const ev = eventFor({thread_id:'synthetic',provider:'codex',status:'running',payload_json:'PRIVATE EXAMPLE'});
  assert.equal(JSON.stringify(ev).includes('PRIVATE EXAMPLE'),false);
});

test('long-running task (>10 min) refreshes without duplicate spam', async () => {
  const db = fixture();
  const seen = new Map();
  const sent = [];
  const send = async (route, payload) => { sent.push({ route, payload }); return true; };
  try {
    add(db, 'run-1', 'thread-long', 1, 'opencode', 'running');
    const rows = readRows(db, '2026-12-26T17:00:00.000Z');
    const t0 = 1_700_000_000_000;
    await syncOnce({ rows, seen, first: true, now: t0, refreshMs: DEFAULT_REFRESH_MS, send });
    await syncOnce({ rows, seen, first: false, now: t0 + 60_000, refreshMs: DEFAULT_REFRESH_MS, send });
    await syncOnce({ rows, seen, first: false, now: t0 + 3 * 60_000, refreshMs: DEFAULT_REFRESH_MS, send });
    await syncOnce({ rows, seen, first: false, now: t0 + 4 * 60_000, refreshMs: DEFAULT_REFRESH_MS, send });
    await syncOnce({ rows, seen, first: false, now: t0 + 8 * 60_000, refreshMs: DEFAULT_REFRESH_MS, send });
    await syncOnce({ rows, seen, first: false, now: t0 + 11 * 60_000, refreshMs: DEFAULT_REFRESH_MS, send });

    assert.equal(sent.length, 3);
    assert.equal(sent[0].payload.state, 'running');
    assert.equal(sent[0].payload.refresh, undefined);
    assert.equal(sent[1].payload.state, 'running');
    assert.equal(sent[1].payload.refresh, true);
    assert.equal(sent[2].payload.state, 'running');
    assert.equal(sent[2].payload.refresh, true);
  } finally { db.close(); }
});

test('two pending requests clear independently per resolved event', async () => {
  const db = fixture();
  const seen = new Map();
  const sent = [];
  const send = async (route, payload) => { sent.push(payload); return true; };
  try {
    add(db, 'r1', 'thread-a', 1, 'codex', 'running');
    add(db, 'r2', 'thread-b', 1, 'opencode', 'running');
    db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('thread-a','pending'),('thread-b','pending')");

    await syncOnce({ rows: readRows(db), seen, first: true, now: 1000, send });
    assert.deepEqual(
      sent.map(e => [e.conversationId, e.state]).sort(),
      [['t3:thread-a', 'needs_input'], ['t3:thread-b', 'needs_input']]
    );

    sent.length = 0;
    db.exec("UPDATE orchestration_v2_projection_runtime_requests SET status='resolved' WHERE thread_id='thread-a'");
    await syncOnce({ rows: readRows(db), seen, first: false, now: 2000, send });
    assert.deepEqual(sent.map(e => [e.conversationId, e.state]), [['t3:thread-a', 'running']]);
    assert.equal(seen.get('thread-b')?.state, 'needs_input');
  } finally { db.close(); }
});

test('expired blocked task emits idle so it cannot override active running task', async () => {
  const db = fixture();
  const seen = new Map();
  const sent = [];
  const send = async (route, payload) => { sent.push(payload); return true; };
  try {
    add(db, 'r-fail', 'thread-fail', 1, 'codex', 'failed', '2026-12-26T17:00:00.000Z');
    add(db, 'r-live', 'thread-live', 1, 'opencode', 'running', null);

    await syncOnce({ rows: readRows(db, '2026-12-26T16:59:30.000Z'), seen, first: false, now: 1000, send });
    assert.deepEqual(
      sent.map(e => [e.conversationId, e.state]).sort(),
      [['t3:thread-fail', 'blocked'], ['t3:thread-live', 'running']]
    );

    sent.length = 0;
    await syncOnce({ rows: readRows(db, '2026-12-26T17:01:01.000Z'), seen, first: false, now: 62000, send });
    assert.deepEqual(sent.map(e => [e.conversationId, e.state]), [['t3:thread-fail', 'idle']]);
    assert.equal(seen.has('thread-fail'), false);
    assert.equal(seen.get('thread-live')?.state, 'running');
  } finally { db.close(); }
});

test('recent T3 threads include idle/completed chats without messages and skip archived', () => {
  const db = fixture();
  try {
    db.exec(`CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT, title TEXT, provider TEXT, status TEXT, updated_at TEXT,
      archived_at TEXT, last_message TEXT);`);
    const ins = db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,?,?,?,?)');
    for (let i = 1; i <= 17; i++) {
      const n = String(i).padStart(2, '0');
      ins.run('thread-' + n, 'Title ' + n, i % 2 ? 'opencode' : 'codex', 'completed',
        '2026-12-27T00:00:' + n + 'Z', null, 'PRIVATE THREAD TEXT');
    }
    ins.run('archived-thread', 'Archived', 'codex', 'completed', '2026-12-27T00:00:59Z',
      '2026-12-27T00:01:00Z', 'PRIVATE THREAD TEXT');
    const recent = readRecentThreads(db);
    assert.equal(recent.length, 15);
    assert.equal(recent[0].id, 't3:thread-17');
    assert.equal(recent.some(t => t.id === 't3:archived-thread'), false);
    assert.deepEqual(Object.keys(recent[0]).sort(), ['id', 'provider', 'status', 'title', 'updatedAt']);
    assert.equal(JSON.stringify(recent).includes('PRIVATE THREAD TEXT'), false);
  } finally { db.close(); }
});

test('syncThreadsOnce posts compact thread list once per change without /state spam', async () => {
  const sent = [];
  const send = async (route, payload) => { sent.push({ route, payload }); return true; };
  const threads = [{ id: 't3:11111111-1111-1111-1111-111111111111', title: 'Idle chat', provider: 'codex', status: 'completed', updatedAt: '2026-12-27T00:00:00Z' }];
  const first = await syncThreadsOnce({ threads, lastSignature: null, send });
  assert.equal(first.sent, true);
  const second = await syncThreadsOnce({ threads, lastSignature: first.signature, send });
  assert.equal(second.sent, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].route, '/t3-threads');
  assert.deepEqual(sent[0].payload, { threads });
});

test('observer loopback delivers idle threads on /t3-threads without state spam', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode', 't3-pet-observer-threads-'));
  const dbPath = path.join(dir, 'state.sqlite');
  const db = new DatabaseSync(dbPath);
  const instance = 'inst-threads-test';
  const statePosts = [];
  const threadPosts = [];
  let port = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, running: true, instance, pid: process.pid, port }));
      } else if (req.url === '/state') {
        statePosts.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } else if (req.url === '/t3-threads') {
        threadPosts.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404); res.end();
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  const threadId = '22222222-2222-2222-2222-222222222222';
  try {
    db.exec(`CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, status TEXT, completed_at TEXT);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT);
      CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT, title TEXT, provider TEXT, status TEXT, updated_at TEXT, archived_at TEXT, last_message TEXT);`);
    const now = new Date().toISOString();
    db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES(?,?,?,?,?,?)')
      .run('run-idle', threadId, 1, 'opencode', 'completed', now);
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,?,?,?,?)')
      .run(threadId, 'Calm idle chat', 'opencode', 'completed', now, null, 'SECRET MESSAGE BODY');
  } finally { db.close(); }
  const observerPath = fileURLToPath(new URL('../src/observer.mjs', import.meta.url));
  const child = spawn(process.execPath, [
    observerPath, '--port', String(port), '--instance', instance,
    '--pid', String(process.pid), '--exit-with-pet'
  ], {
    env: { ...process.env, T3_STATE_DB: dbPath, PET_PORT: String(port), T3_PET_HEALTH_TIMEOUT_MS: '500' },
    stdio: 'ignore', windowsHide: true
  });
  const pause = ms => new Promise(r => setTimeout(r, ms));
  try {
    const deadline = Date.now() + 5000;
    while (threadPosts.length === 0 && Date.now() < deadline) await pause(40);
    assert.ok(threadPosts.length >= 1, 'observer did not post /t3-threads');
    await pause(1250);
    assert.equal(statePosts.length, 0, 'idle completed chat must not spam /state');
    assert.equal(threadPosts.length, 1, 'unchanged thread list must not spam /t3-threads');
    assert.equal(threadPosts[0].threads.length, 1);
    assert.deepEqual(threadPosts[0].threads[0], {
      id: 't3:' + threadId,
      title: 'Calm idle chat',
      provider: 'opencode',
      status: 'completed',
      updatedAt: threadPosts[0].threads[0].updatedAt
    });
    assert.equal(JSON.stringify(threadPosts).includes('SECRET MESSAGE BODY'), false);
  } finally {
    if (child.exitCode === null) {
      try { child.kill(); } catch {}
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1500);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      try { fs.unlinkSync(dbPath + suffix); } catch {}
    }
    try { fs.rmdirSync(dir); } catch {}
  }
});

test('isolated loopback HTTP entry point delivers sync events without touching live pet port', async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const db = fixture();
  const seen = new Map();
  try {
    add(db, 'r1', '11111111-1111-1111-1111-111111111111', 1, 'antigravity', 'running');
    const okHealth = await request(port, '/health');
    assert.equal(okHealth, true);
    await syncOnce({
      rows: readRows(db),
      seen,
      first: false,
      now: 1000,
      send: (route, payload) => request(port, route, payload)
    });
    assert.equal(received.length, 2);
    assert.equal(received[0].url, '/health');
    assert.equal(received[1].url, '/state');
    assert.equal(received[1].body.conversationId, 't3:11111111-1111-1111-1111-111111111111');
    assert.equal(received[1].body.state, 'running');
  } finally {
    db.close();
    await new Promise(resolve => server.close(resolve));
  }
});
