import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeResult, invoke, killChildTree } from '../src/dispatch.mjs';

const dispatchScript = fileURLToPath(new URL('../src/dispatch.mjs', import.meta.url));
const tmpRoot = path.join(os.tmpdir(), 'opencode');
fs.mkdirSync(tmpRoot, { recursive: true });
const ID = '11111111-1111-1111-1111-111111111111';
const MCP_ID = 'mcp:' + ID;
const OTHER = '22222222-2222-2222-2222-222222222222';

function fixture() {
  const root = fs.mkdtempSync(path.join(tmpRoot, 't3-pet-dispatch-'));
  const bin = path.join(root, '.t3', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const logPath = path.join(root, 'calls.log');
  const pidPath = path.join(root, 'child.pid');
  fs.writeFileSync(path.join(bin, 'fake.mjs'), `
import fs from 'node:fs';
const log = process.env.T3_FAKE_LOG;
if (log) fs.appendFileSync(log, (process.env.T3_FAKE_MODE || '') + '\\n');
if (process.env.T3_FAKE_PID) fs.writeFileSync(process.env.T3_FAKE_PID, String(process.pid));
const mode = process.env.T3_FAKE_MODE;
if (mode === 'sleep') {
  setTimeout(() => { console.log(JSON.stringify({ messageId: 'm', delivery: 'queued' })); }, 5000);
} else if (mode === 'huge') {
  process.stdout.write(JSON.stringify({ messageId: 'm', delivery: 'queued', pad: 'x'.repeat(4000) }));
} else if (mode === 'foreign_show') {
  console.log(JSON.stringify({ thread: { id: ${JSON.stringify(OTHER)}, link: 'https://app.t3.codes/threads/${OTHER}' } }));
} else if (mode === 'good_show') {
  const rawId = process.argv[process.argv.length - 2];
  const prefix = rawId.startsWith('mcp:') ? 'mcp:' : '';
  console.log(JSON.stringify({ thread: { id: prefix + rawId.replace(/^mcp:/, ''), link: 'https://app.t3.codes/threads/' + prefix + rawId.replace(/^mcp:/, '') } }));
} else if (mode === 'foreign_send') {
  console.log(JSON.stringify({ messageId: 'm', delivery: 'queued', thread: { id: ${JSON.stringify(OTHER)} } }));
} else {
  console.log(JSON.stringify({ messageId: 'm', delivery: 'queued' }));
}
`);
  fs.writeFileSync(path.join(bin, 't3.cmd'), '@echo off\r\n"%T3_TEST_NODE%" "%~dp0fake.mjs" %*\r\n');
  const files = [path.join(bin, 't3.cmd'), path.join(bin, 'fake.mjs'), logPath, pidPath];
  const dirs = [bin, path.join(root, '.t3'), root];
  return {
    root, logPath, pidPath,
    env(extra = {}) {
      return { ...process.env, USERPROFILE: root, HOME: root, T3_TEST_NODE: process.execPath, ...extra };
    },
    cleanup() {
      for (const file of files) { try { fs.unlinkSync(file); } catch {} }
      for (const dir of dirs) { try { fs.rmdirSync(dir); } catch {} }
    }
  };
}

test('safeResult verifies thread.id and link ID against the requested target', () => {
  const good = JSON.stringify({ thread: { id: ID, link: 'https://app.t3.codes/threads/' + ID } });
  assert.deepEqual(safeResult('--show', good, ID), { link: 'https://app.t3.codes/threads/' + ID });
  const goodMcp = JSON.stringify({ thread: { id: MCP_ID, link: 'https://app.t3.codes/threads/' + MCP_ID } });
  assert.equal(safeResult('--show', goodMcp, MCP_ID).link, 'https://app.t3.codes/threads/' + MCP_ID);
  assert.throws(
    () => safeResult('--show', JSON.stringify({ thread: { id: OTHER, link: 'https://app.t3.codes/threads/' + ID } }), ID),
    /thread ID mismatch/i
  );
  assert.throws(
    () => safeResult('--show', JSON.stringify({ thread: { link: 'https://app.t3.codes/threads/' + OTHER } }), ID),
    /link thread ID mismatch/i
  );
  assert.throws(
    () => safeResult('--show', JSON.stringify({ thread: { link: 'https://app.t3.codes/threads/opaque/' + OTHER } }), ID),
    /link thread ID mismatch/i
  );
  assert.throws(
    () => safeResult('--show', JSON.stringify({ thread: { link: 'https://app.t3.codes/threads/' + ID + '/' + OTHER } }), ID),
    /link thread ID mismatch/i
  );
  assert.throws(
    () => safeResult('--send', JSON.stringify({ messageId: 'm', delivery: 'queued', thread: { id: OTHER } }), ID),
    /thread ID mismatch/i
  );
  assert.throws(
    () => safeResult('--show', JSON.stringify({ thread: { id: ID, link: 'https://evil.example/threads/' + ID } }), ID),
    /Unexpected T3 URL/
  );
});

test('killChildTree falls back to SIGKILL when taskkill errors or exits nonzero', () => {
  const makeChild = () => ({
    pid: 4242,
    stdin: { destroyed: false, destroy() { this.destroyed = true; } },
    killed: null,
    kill(signal) { this.killed = signal; }
  });
  const child1 = makeChild();
  killChildTree(child1, { platform: 'win32', spawnSyncImpl: () => ({ status: 1, error: null }) });
  assert.equal(child1.killed, 'SIGKILL');
  const child2 = makeChild();
  killChildTree(child2, { platform: 'win32', spawnSyncImpl: () => ({ status: null, error: new Error('spawn failed') }) });
  assert.equal(child2.killed, 'SIGKILL');
  const child3 = makeChild();
  let taskkillCalled = false;
  killChildTree(child3, {
    platform: 'win32',
    spawnSyncImpl: () => { taskkillCalled = true; return { status: 0, error: null }; }
  });
  assert.equal(taskkillCalled, true);
  assert.equal(child3.killed, null);
});

test('dispatch CLI times out, kills its child tree, and never retries --send', { skip: process.platform !== 'win32' }, () => {
  const fx = fixture();
  try {
    const env = fx.env({
      T3_PET_DISPATCH_TIMEOUT_MS: '400',
      T3_FAKE_MODE: 'sleep',
      T3_FAKE_LOG: fx.logPath,
      T3_FAKE_PID: fx.pidPath
    });
    const started = Date.now();
    const r = spawnSync(process.execPath, [dispatchScript, '--send', ID], {
      env, input: 'hello', encoding: 'utf8', timeout: 8000, windowsHide: true
    });
    const elapsed = Date.now() - started;
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /timed out/i);
    assert.ok(elapsed < 4000, 'timeout must not wait for the sleeping CLI: ' + elapsed);
    assert.deepEqual(fs.readFileSync(fx.logPath, 'utf8').trim().split(/\r?\n/), ['sleep']);
    const childPid = Number(fs.readFileSync(fx.pidPath, 'utf8'));
    let alive = true;
    try { process.kill(childPid, 0); } catch { alive = false; }
    assert.equal(alive, false, 'timed-out CLI child must be terminated');
  } finally {
    fx.cleanup();
  }
});

test('dispatch CLI rejects oversized stdout explicitly instead of parsing truncated JSON', { skip: process.platform !== 'win32' }, () => {
  const fx = fixture();
  try {
    const env = fx.env({
      T3_PET_DISPATCH_TIMEOUT_MS: '3000',
      T3_PET_DISPATCH_MAX_OUTPUT_BYTES: '512',
      T3_FAKE_MODE: 'huge',
      T3_FAKE_LOG: fx.logPath
    });
    const r = spawnSync(process.execPath, [dispatchScript, '--send', ID], {
      env, input: 'hello', encoding: 'utf8', timeout: 8000, windowsHide: true
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /response too large/i);
    assert.doesNotMatch(r.stderr, /Unterminated string/i);
    assert.deepEqual(fs.readFileSync(fx.logPath, 'utf8').trim().split(/\r?\n/), ['huge']);
  } finally {
    fx.cleanup();
  }
});

test('dispatch CLI rejects foreign thread IDs in show and send responses', { skip: process.platform !== 'win32' }, () => {
  const fx = fixture();
  try {
    for (const [mode, fakeMode] of [['--show', 'foreign_show'], ['--send', 'foreign_send']]) {
      const env = fx.env({ T3_PET_DISPATCH_TIMEOUT_MS: '3000', T3_FAKE_MODE: fakeMode, T3_FAKE_LOG: fx.logPath });
      const r = spawnSync(process.execPath, [dispatchScript, mode, ID], {
        env, input: mode === '--send' ? 'hello' : undefined, encoding: 'utf8', timeout: 8000, windowsHide: true
      });
      assert.notEqual(r.status, 0, mode);
      assert.match(r.stderr, /thread ID mismatch/i, mode);
    }
    const goodEnv = fx.env({ T3_PET_DISPATCH_TIMEOUT_MS: '3000', T3_FAKE_MODE: 'good_show' });
    const good = spawnSync(process.execPath, [dispatchScript, '--show', ID], {
      env: goodEnv, encoding: 'utf8', timeout: 8000, windowsHide: true
    });
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(JSON.parse(good.stdout), { link: 'https://app.t3.codes/threads/' + ID });
  } finally {
    fx.cleanup();
  }
});

test('invoke accepts explicit timeout/output options for programmatic callers', { skip: process.platform !== 'win32' }, async () => {
  const fx = fixture();
  const previous = { T3_TEST_NODE: process.env.T3_TEST_NODE, T3_FAKE_MODE: process.env.T3_FAKE_MODE };
  try {
    process.env.T3_TEST_NODE = process.execPath;
    process.env.T3_FAKE_MODE = 'ok';
    const result = await invoke('--send', ID, 'hello', {
      cliPath: path.join(fx.root, '.t3', 'bin', 't3.cmd'),
      timeoutMs: 3000,
      maxOutputBytes: 4096
    });
    assert.deepEqual(result, { delivery: 'queued' });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fx.cleanup();
  }
});
