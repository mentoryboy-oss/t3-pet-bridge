import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  readHealth,
  healthMatches,
  httpRequest,
  isProcessAlive,
  acquireObserverLease,
  parseObserverArgs
} from '../src/observer.mjs';
import { parsePetPort, verifyPetHealth, startBridge } from '../src/launch.mjs';

const observerScript = fileURLToPath(new URL('../src/observer.mjs', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const tmpRoot = path.join(os.tmpdir(), 'opencode');
fs.mkdirSync(tmpRoot, { recursive: true });

async function withServer(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}
function closeServer(server) {
  return new Promise(resolve => server.close(resolve));
}
async function waitFor(check, timeoutMs = 4000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await pause(stepMs);
  }
  return false;
}
function createStateDb() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 't3-pet-lifecycle-'));
  const dbPath = path.join(dir, 'state.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, status TEXT, completed_at TEXT);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT);
      INSERT INTO orchestration_v2_projection_runs
      VALUES('run-1','thread-lifecycle',1,'codex','running',NULL);`);
  } finally { db.close(); }
  return {
    dir,
    dbPath,
    cleanup() {
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        try { fs.unlinkSync(dbPath + suffix); } catch {}
      }
      try { fs.rmdirSync(dir); } catch {}
    }
  };
}
function spawnObserver(port, extraArgs, dbPath, extraEnv = {}) {
  return spawn(process.execPath, [observerScript, '--port', String(port), ...extraArgs], {
    env: { ...process.env, PET_PORT: String(port), T3_STATE_DB: dbPath, ...extraEnv },
    stdio: 'ignore',
    windowsHide: true
  });
}
function waitExit(child, timeoutMs = 5000) {
  return new Promise(resolve => {
    if (child.exitCode !== null) { resolve(child.exitCode); return; }
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
}
function killOwn(child) {
  if (child && child.exitCode === null) {
    try { child.kill(); } catch {}
  }
}

test('PET_PORT parsing is shared and validated', () => {
  assert.equal(parsePetPort({}), 47821);
  assert.equal(parsePetPort({ PET_PORT: '49123' }), 49123);
  assert.throws(() => parsePetPort({ PET_PORT: '0' }), /Invalid PET_PORT/);
  assert.throws(() => parsePetPort({ PET_PORT: 'abc' }), /Invalid PET_PORT/);
  const opts = parseObserverArgs(['--port', '49124', '--instance', 'inst-1', '--pid', '42', '--exit-with-pet'], {});
  assert.deepEqual(opts, { check: false, exitWithPet: true, port: 49124, instance: 'inst-1', pid: 42, bound: true });
  assert.throws(() => parseObserverArgs(['--instance', 'inst-1'], {}), /Invalid observer pid/);
  assert.throws(() => parseObserverArgs(['--pid', '42'], {}), /Missing observer instance/);
});

test('verified pet health rejects running=false, unrelated identity, non-JSON and dead process', async () => {
  let mode = 'running_false';
  const { server, port } = await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (mode === 'running_false') res.end('{"ok":true,"running":false}');
    else if (mode === 'wrong_instance') res.end(JSON.stringify({ ok: true, running: true, instance: 'other', pid: process.pid, port }));
    else if (mode === 'wrong_pid') res.end(JSON.stringify({ ok: true, running: true, instance: 'inst-a', pid: process.pid + 1, port }));
    else if (mode === 'wrong_port') res.end(JSON.stringify({ ok: true, running: true, instance: 'inst-a', pid: process.pid, port: port + 1 }));
    else if (mode === 'non_json') res.end('ok');
    else res.end(JSON.stringify({ ok: true, running: true, instance: 'inst-a', pid: process.pid, port }));
  });
  const expected = { instance: 'inst-a', pid: process.pid, port };
  const alive = () => true;
  try {
    for (const next of ['running_false', 'wrong_instance', 'wrong_pid', 'wrong_port', 'non_json']) {
      mode = next;
      const probe = await readHealth(port);
      assert.equal(verifyPetHealth(probe, expected, alive), false, next);
    }
    mode = 'match';
    const good = await readHealth(port);
    assert.equal(verifyPetHealth(good, expected, alive), true);
    assert.equal(healthMatches(good.data, expected), true);
    assert.equal(verifyPetHealth(good, expected, () => false), false);
    assert.equal(isProcessAlive(process.pid), true);
    assert.equal(isProcessAlive(99999999), false);
  } finally {
    await closeServer(server);
  }
  const down = await readHealth(port);
  assert.equal(down.reachable, false);
  assert.equal(verifyPetHealth(down, expected, alive), false);
});

test('observer lease excludes a duplicate observer and releases cleanly', async () => {
  const port = 20000 + (process.pid % 20000) + Math.floor(Math.random() * 1000);
  const first = await acquireObserverLease(port, { retryMs: 0 });
  assert.ok(first);
  const second = await acquireObserverLease(port, { retryMs: 150, retryIntervalMs: 30 });
  assert.equal(second, null);
  await first.close();
  const third = await acquireObserverLease(port, { retryMs: 150, retryIntervalMs: 30 });
  assert.ok(third);
  await third.close();
});

test('launcher refuses an occupied port without spawning or touching that process', async () => {
  const { server, port } = await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true,"running":false}');
  });
  let spawnCalls = 0;
  try {
    await assert.rejects(
      startBridge({
        port,
        spawnProcess: () => { spawnCalls++; throw new Error('must not spawn'); },
        probePort: p => readHealth(p)
      }),
      err => {
        assert.match(err.message, /already running|already in use/);
        assert.doesNotMatch(err.message, /\.NET Framework/);
        return true;
      }
    );
    assert.equal(spawnCalls, 0);
    assert.equal((await httpRequest(port, '/health')).ok, true);
  } finally {
    await closeServer(server);
  }
});

test('launcher brings an already running healthy pet to front without spawning observer', async () => {
  const controls = [];
  const { server, port } = await withServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, running: true, instance: 'inst-live', pid: process.pid, port }));
      } else if (req.url === '/control') {
        controls.push(body ? JSON.parse(body) : null);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404); res.end();
      }
    });
  });
  let spawnCalls = 0;
  try {
    const result = await startBridge({
      appRoot: 'C:\\fake-t3-pet',
      env: {},
      port,
      spawnProcess: () => { spawnCalls++; throw new Error('must not spawn'); },
      probePort: p => readHealth(p)
    });
    assert.equal(result.alreadyRunning, true);
    assert.equal(result.broughtToFront, true);
    assert.equal(result.port, port);
    assert.equal(spawnCalls, 0, 'second launch must not spawn another pet or observer');
    assert.deepEqual(controls, [{ action: 'show' }]);
  } finally {
    await closeServer(server);
  }
});

test('launcher starts observer only after exact instance/pid/port health is verified', async () => {
  const port = 47891;
  const instanceId = 'inst-start';
  const calls = [];
  const spawnProcess = (exe, args, options) => {
    const child = new EventEmitter();
    child.pid = calls.length === 0 ? 4242 : 5555;
    child.unref = () => { child.unreffed = true; };
    child.kill = () => { child.killed = true; };
    calls.push({ exe, args, options, child });
    return child;
  };
  let probes = 0;
  const probePort = async () => {
    probes++;
    if (probes === 1) return { reachable: false, healthy: false, data: null };
    return { reachable: true, healthy: true, data: { ok: true, running: true, instance: instanceId, pid: 4242, port } };
  };
  const result = await startBridge({
    appRoot: 'C:\\fake-t3-pet',
    env: { PATH: 'C:\\Windows' },
    port,
    instanceId,
    spawnProcess,
    probePort,
    aliveCheck: pid => pid === 4242,
    pauseFn: async () => {},
    attempts: 3
  });
  assert.equal(result.port, port);
  assert.equal(result.petPid, 4242);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].exe.endsWith(path.join('app', 'AntigravityPet.exe')));
  assert.deepEqual(calls[0].args, ['--port', String(port), '--instance', instanceId]);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].child.unreffed, true);
  assert.equal(calls[1].exe, process.execPath);
  assert.ok(calls[1].args[0].endsWith(path.join('src', 'observer.mjs')));
  assert.deepEqual(calls[1].args.slice(1), [
    '--port', String(port), '--instance', instanceId, '--pid', '4242', '--exit-with-pet'
  ]);
  assert.equal(calls[1].child.unreffed, true);
});

test('launcher never starts observer or leaves child alive when health stays invalid', async () => {
  const calls = [];
  const spawnProcess = (exe, args, options) => {
    const child = new EventEmitter();
    child.pid = 4242;
    child.unref = () => { child.unreffed = true; };
    child.kill = () => { child.killed = true; };
    calls.push({ exe, args, options, child });
    return child;
  };
  let probes = 0;
  const probePort = async () => {
    probes++;
    if (probes === 1) return { reachable: false, healthy: false, data: null };
    return { reachable: true, healthy: true, data: { ok: true, running: false, instance: 'inst-bad', pid: 4242, port: 47892 } };
  };
  await assert.rejects(startBridge({
    appRoot: 'C:\\fake-t3-pet',
    env: {},
    port: 47892,
    instanceId: 'inst-bad',
    spawnProcess,
    probePort,
    aliveCheck: () => true,
    pauseFn: async () => {},
    attempts: 2
  }), /Pet did not start/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].child.killed, true);
  assert.equal(calls[0].child.unreffed, undefined);
});

test('bound observer exits on identity replacement without sending state to unrelated process', async () => {
  const instanceId = 'inst-' + randomUUID();
  const dbFixture = createStateDb();
  let mode = 'match';
  let statePosts = 0;
  const { server, port } = await withServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (mode === 'match') {
        res.end(JSON.stringify({ ok: true, running: true, instance: instanceId, pid: process.pid, port }));
      } else {
        res.end(JSON.stringify({ ok: true, running: true, instance: 'other-process', pid: 999999, port }));
      }
    } else if (req.url === '/state') {
      statePosts++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404); res.end();
    }
  });
  const child = spawnObserver(port, ['--instance', instanceId, '--pid', String(process.pid), '--exit-with-pet'], dbFixture.dbPath);
  try {
    assert.equal(await waitFor(() => statePosts >= 1), true, 'initial sync should post');
    assert.equal(child.exitCode, null);
    mode = 'unrelated';
    const code = await waitExit(child, 4000);
    assert.equal(code, 0);
    const postsAtExit = statePosts;
    await pause(1200);
    assert.equal(statePosts, postsAtExit);
    assert.equal((await httpRequest(port, '/health')).ok, true);
    const lease = await acquireObserverLease(port, { retryMs: 200 });
    assert.ok(lease);
    await lease.close();
  } finally {
    killOwn(child);
    await waitExit(child, 1000);
    await closeServer(server);
    dbFixture.cleanup();
  }
});

test('second bound observer for the same port exits without duplicate events', async () => {
  const instanceId = 'inst-' + randomUUID();
  const dbFixture = createStateDb();
  let statePosts = 0;
  const { server, port } = await withServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, running: true, instance: instanceId, pid: process.pid, port }));
    } else if (req.url === '/state') {
      statePosts++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404); res.end();
    }
  });
  const args = ['--instance', instanceId, '--pid', String(process.pid), '--exit-with-pet'];
  const first = spawnObserver(port, args, dbFixture.dbPath);
  let second;
  try {
    assert.equal(await waitFor(() => statePosts >= 1), true, 'first observer should sync');
    const postsBeforeSecond = statePosts;
    second = spawnObserver(port, args, dbFixture.dbPath);
    const secondCode = await waitExit(second, 6500);
    assert.equal(secondCode, 1);
    await pause(300);
    assert.equal(statePosts, postsBeforeSecond);
    assert.equal(first.exitCode, null);
  } finally {
    killOwn(second);
    killOwn(first);
    await waitExit(second, 1000);
    await waitExit(first, 1000);
    await closeServer(server);
    dbFixture.cleanup();
  }
});

test('bound observer survives repeated /health timeouts while pid lives, then exits on identity change', async () => {
  const instanceId = 'inst-' + randomUUID();
  const dbFixture = createStateDb();
  let mode = 'match';
  let statePosts = 0;
  const { server, port } = await withServer((req, res) => {
    if (req.url === '/health') {
      if (mode === 'hang') return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (mode === 'mismatch') {
        res.end(JSON.stringify({ ok: true, running: true, instance: 'other-instance', pid: process.pid, port }));
      } else {
        res.end(JSON.stringify({ ok: true, running: true, instance: instanceId, pid: process.pid, port }));
      }
    } else if (req.url === '/state') {
      statePosts++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404); res.end();
    }
  });
  const child = spawnObserver(port, [
    '--instance', instanceId, '--pid', String(process.pid), '--exit-with-pet'
  ], dbFixture.dbPath, { T3_PET_HEALTH_TIMEOUT_MS: '150' });
  try {
    assert.equal(await waitFor(() => statePosts >= 1), true, 'initial delivery');
    const beforeHang = statePosts;
    mode = 'hang';
    // Long enough for >3 health timeouts plus backoff; old bound observer exited on #3.
    await pause(3300);
    assert.equal(child.exitCode, null, 'bound observer must stay alive while PID is alive and /health only times out');
    mode = 'match';
    assert.equal(await waitFor(() => statePosts > beforeHang, 5000), true, 'observer must resume delivery after /health recovers');
    assert.equal(child.exitCode, null);
    mode = 'mismatch';
    const code = await waitExit(child, 4000);
    assert.equal(code, 0, 'identity mismatch must exit bound observer');
  } finally {
    killOwn(child);
    await waitExit(child, 1000);
    if (server.closeAllConnections) server.closeAllConnections();
    await closeServer(server);
    dbFixture.cleanup();
  }
});

test('bound observer exits promptly when bound pid dies even while /health times out', async () => {
  const instanceId = 'inst-' + randomUUID();
  const dbFixture = createStateDb();
  const dummy = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 15000)'], {
    stdio: 'ignore', windowsHide: true
  });
  await pause(200);
  let mode = 'match';
  let statePosts = 0;
  const { server, port } = await withServer((req, res) => {
    if (req.url === '/health') {
      if (mode === 'hang') return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, running: true, instance: instanceId, pid: dummy.pid, port }));
    } else if (req.url === '/state') {
      statePosts++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404); res.end();
    }
  });
  const observer = spawnObserver(port, [
    '--instance', instanceId, '--pid', String(dummy.pid), '--exit-with-pet'
  ], dbFixture.dbPath, { T3_PET_HEALTH_TIMEOUT_MS: '150' });
  try {
    assert.equal(await waitFor(() => statePosts >= 1), true, 'initial delivery');
    mode = 'hang';
    killOwn(dummy);
    await waitExit(dummy, 2000);
    const code = await waitExit(observer, 3000);
    assert.equal(code, 0, 'dead bound PID must exit observer without waiting for /health');
  } finally {
    killOwn(observer);
    killOwn(dummy);
    await waitExit(observer, 1000);
    await waitExit(dummy, 1000);
    if (server.closeAllConnections) server.closeAllConnections();
    await closeServer(server);
    dbFixture.cleanup();
  }
});
