import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tmpRoot = os.tmpdir();
const patchPath = fileURLToPath(new URL('../patches/upstream-t3.patch', import.meta.url));
const patch = fs.readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n');
const UPSTREAM_REF = '8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d';

function findUpstreamRoot() {
  const candidates = [
    process.env.T3_UPSTREAM_ROOT,
    fileURLToPath(new URL('../upstream-pet', import.meta.url))
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(path.join(candidate, '.git'))) continue;
      const r = spawnSync('git', ['-C', candidate, 'cat-file', '-t', UPSTREAM_REF], { encoding: 'utf8', windowsHide: true });
      if (r.status === 0 && r.stdout.trim() === 'commit') return candidate;
    } catch {}
  }
  return null;
}

function materializePatchedSources() {
  const upstreamRoot = findUpstreamRoot();
  if (!upstreamRoot) return null;
  const root = fs.mkdtempSync(path.join(tmpRoot, 't3-pet-patched-src-'));
  const files = [
    'app/AntigravityPet.cs',
    'scripts/surprise-agent-worker.mjs',
    'scripts/surprise-base.json',
    'sidecars/panel/index.html',
    'sidecars/panel/server.mjs'
  ];
  for (const rel of files) {
    const shown = spawnSync('git', ['-C', upstreamRoot, 'show', UPSTREAM_REF + ':' + rel], {
      encoding: 'buffer', maxBuffer: 20 * 1024 * 1024, windowsHide: true
    });
    if (shown.status !== 0) throw new Error('Could not extract upstream file ' + rel);
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, shown.stdout);
  }
  const gitDir = path.join(root, '.apply-git');
  fs.mkdirSync(gitDir, { recursive: true });
  let r = spawnSync('git', ['init', '--quiet', '--bare', gitDir], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('Could not create isolated apply context');
  for (const args of [['--check', patchPath], [patchPath]]) {
    r = spawnSync('git', ['--git-dir=' + gitDir, 'apply', ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true
    });
    if (r.status !== 0) throw new Error('Patch did not apply to upstream snapshot: ' + (r.stderr || r.stdout));
  }
  return root;
}

const patchedRoot = materializePatchedSources();
const workerSource = patchedRoot ? fs.readFileSync(path.join(patchedRoot, 'scripts', 'surprise-agent-worker.mjs'), 'utf8') : '';
const panelSource = patchedRoot ? fs.readFileSync(path.join(patchedRoot, 'sidecars', 'panel', 'server.mjs'), 'utf8') : '';
const panelHtmlSource = patchedRoot ? fs.readFileSync(path.join(patchedRoot, 'sidecars', 'panel', 'index.html'), 'utf8') : '';
const patchedWorkerPath = patchedRoot ? path.join(patchedRoot, 'scripts', 'surprise-agent-worker.mjs') : null;
const patchedBasePath = patchedRoot ? path.join(patchedRoot, 'scripts', 'surprise-base.json') : null;
const patchedPanelPath = patchedRoot ? path.join(patchedRoot, 'sidecars', 'panel', 'server.mjs') : null;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function makeRoot() {
  const root = fs.mkdtempSync(path.join(tmpRoot, 't3-pet-surprise-'));
  const dirs = {
    root,
    home: path.join(root, 'home'),
    localAppData: path.join(root, 'localappdata'),
    appData: path.join(root, 'appdata'),
    temp: path.join(root, 'temp'),
    bin: path.join(root, 'bin'),
    plugin: path.join(root, 'plugin'),
    panelDir: path.join(root, 'plugin', 'sidecars', 'panel'),
    scriptsDir: path.join(root, 'plugin', 'scripts')
  };
  for (const dir of Object.values(dirs)) {
    if (dir !== root) fs.mkdirSync(dir, { recursive: true });
  }
  return dirs;
}

function writeFakeCli(bin, name) {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, `${name}.cmd`),
      `@echo off\r\necho ${name}>>"%T3_B4_LOG%"\r\nexit /b 1\r\n`);
  } else {
    const file = path.join(bin, name);
    fs.writeFileSync(file, `#!/bin/sh\necho ${name} >> "$T3_B4_LOG"\nexit 1\n`, { mode: 0o755 });
  }
}

function isolatedEnv(dirs, logPath) {
  const systemPath = process.platform === 'win32'
    ? [path.join(process.env.windir || 'C:\\Windows', 'System32'), process.env.windir || 'C:\\Windows'].join(';')
    : '/usr/bin:/bin';
  return {
    ...process.env,
    USERPROFILE: dirs.home,
    HOME: dirs.home,
    LOCALAPPDATA: dirs.localAppData,
    APPDATA: dirs.appData,
    TEMP: dirs.temp,
    TMP: dirs.temp,
    T3_B4_LOG: logPath,
    PATH: dirs.bin + path.delimiter + systemPath
  };
}

function cleanup(files, dirs) {
  for (const file of files) {
    try { fs.unlinkSync(file); } catch {}
  }
  for (const dir of [...new Set(dirs)].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(dir); } catch {}
  }
}

function postJson(port, route, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: route,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(raw) }); }
        catch { reject(new Error('Invalid panel JSON: ' + raw)); }
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function getJson(port, route) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method: 'GET' }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(raw) }); }
        catch { reject(new Error('Invalid panel JSON: ' + raw)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function waitForPanel(child) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Panel startup timeout. stdout=' + out + ' stderr=' + err));
    }, 6000);
    const onData = chunk => {
      out += chunk;
      const match = out.match(/standalone listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', onData);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('Panel exited early with ' + code + ': ' + out + ' ' + err));
      }
    });
  });
}

function stopChild(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) { resolve(); return; }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve();
    }, 1500);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill(); } catch { clearTimeout(timer); resolve(); }
  });
}

function waitForExit(child, timeoutMs = 5000) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) { resolve(child ? child.exitCode : null); return; }
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
}

test('portable surprise worker/panel patch removes external profile and CLI paths', () => {
  assert.ok(patch.includes('diff --git a/scripts/surprise-agent-worker.mjs b/scripts/surprise-agent-worker.mjs'));
  assert.ok(patch.includes('diff --git a/sidecars/panel/index.html b/sidecars/panel/index.html'));
  const added = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'));
  const addedText = added.join('\n');
  if (patchedRoot) {
    for (const forbidden of ['.antigravity-pet', 'execFile', "'agy'", "'gemini'"]) {
      assert.equal(workerSource.includes(forbidden), false, 'worker must not contain ' + forbidden);
    }
    assert.ok(workerSource.includes('.t3-pet-bridge'));
    assert.ok(workerSource.includes('Surprise Agent generation is disabled in T3 Pet Bridge.'));
    for (const forbidden of [
      '.antigravity-pet', 'SURPRISE_WORKER_PATH', 'spawn(process.execPath',
      'ensureSurpriseGenerationStarted', 'surpriseWorkerRunning',
      'gh api', 'Wlaeg/antigravity-pet', 'ABACUS_NS', 'COMMUNITY_MANIFEST_URL', "execFile('gh'"
    ]) {
      assert.equal(panelSource.includes(forbidden), false, 'panel must not contain ' + forbidden);
    }
    assert.ok(panelSource.includes('surpriseGenerationDisabled'));
    assert.ok(panelSource.includes("status: 'disabled'"));
    assert.ok(panelSource.includes('Number(process.env.PET_PORT || 47821)'));
    assert.ok(panelSource.includes('/api/shutdown'));
    assert.ok(panelSource.includes('startPanelPetLivenessWatch'));
    assert.ok(panelHtmlSource.includes('<title>T3 Pet Bridge · Settings</title>'));
    assert.ok(panelHtmlSource.includes('<link rel="icon"'));
    for (const forbidden of [
      'Star & Unlock', 'Star &amp; Unlock', 'Wlaeg/antigravity-pet', 'tab-updates',
      'data-ctab="community"', 'data-acc="surprise"', 'accStarBar', 'loadGithubReleases'
    ]) {
      assert.equal(panelHtmlSource.includes(forbidden), false, 'panel html must not contain ' + forbidden);
    }
  } else {
    for (const forbidden of ['.antigravity-pet', /tryCli\(['"](?:agy|gemini)/]) {
      assert.equal(added.some(line => typeof forbidden === 'string' ? line.includes(forbidden) : forbidden.test(line)), false);
    }
    assert.ok(addedText.includes('Surprise Agent generation is disabled in T3 Pet Bridge.'));
    assert.ok(addedText.includes('/api/shutdown'));
    assert.ok(addedText.includes('T3 Pet Bridge · Settings'));
  }
  assert.equal(added.some(line => line.includes('.antigravity-pet')), false);
  assert.equal(added.some(line => /tryCli\(['"](?:agy|gemini)/.test(line)), false);
  assert.ok(addedText.includes('/api/shutdown'));
  assert.ok(addedText.includes('startPanelPetLivenessWatch'));
  assert.equal(addedText.includes('gh api'), false);
  assert.equal(addedText.includes('Wlaeg/antigravity-pet'), false);
  assert.equal(addedText.includes('Star & Unlock'), false);
});

test('disabled worker never calls agy/gemini or touches the foreign .antigravity-pet profile', () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('Surprise Agent generation is disabled in T3 Pet Bridge.'));
    assert.equal(patch.split('\n').filter(l => l.startsWith('+')).some(l => l.includes('.antigravity-pet')), false);
    return;
  }
  const dirs = makeRoot();
  const workerPath = path.join(dirs.scriptsDir, 'surprise-agent-worker.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const foreignDir = path.join(dirs.home, '.antigravity-pet', 'surprise-accessories');
  const foreignManifest = path.join(foreignDir, 'manifest.json');
  const foreignProgress = path.join(foreignDir, 'progress.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const controlLog = path.join(dirs.root, 'control.log');
  const workerLog = path.join(dirs.root, 'worker.log');
  const fakeAgy = path.join(dirs.bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  const fakeGemini = path.join(dirs.bin, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
  const files = [
    workerPath, basePath, foreignManifest, foreignProgress, controlLog, workerLog, fakeAgy, fakeGemini
  ];
  const allDirs = Object.values(dirs).concat([
    dirs.scriptsDir, path.join(dirs.home, '.antigravity-pet'), foreignDir, localDir
  ]);
  try {
    fs.copyFileSync(patchedWorkerPath, workerPath);
    fs.copyFileSync(patchedBasePath, basePath);
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(foreignManifest, '{"sentinel":"foreign-manifest"}');
    fs.writeFileSync(foreignProgress, '{"sentinel":"foreign-progress"}');
    writeFakeCli(dirs.bin, 'agy');
    writeFakeCli(dirs.bin, 'gemini');
    const baseHash = sha256(basePath);
    const foreignHash = sha256(foreignManifest);

    // Control: the fake PATH CLIs are discoverable and record invocations.
    const env = isolatedEnv(dirs, controlLog);
    spawnSync('agy', ['ask', '--no-tools', 'control'], { env, shell: true, encoding: 'utf8', windowsHide: true, timeout: 5000 });
    spawnSync('gemini', ['-p', 'control'], { env, shell: true, encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const control = fs.readFileSync(controlLog, 'utf8').trim().split(/\r?\n/);
    assert.deepEqual(control, ['agy', 'gemini']);

    const workerEnv = isolatedEnv(dirs, workerLog);
    for (const args of [[], ['--write-base-only']]) {
      const run = spawnSync(process.execPath, [workerPath, ...args], {
        cwd: dirs.scriptsDir,
        env: workerEnv,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000
      });
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, /Surprise Agent generation is disabled in T3 Pet Bridge/);
    }

    const api = spawnSync(process.execPath, [
      '--input-type=module', '-e',
      `import(${JSON.stringify(pathToFileURL(workerPath).href)}).then(async m => {` +
      `const base = m.ensureBaseAccessoriesFile();` +
      `const result = await m.runSurpriseAgentGeneration();` +
      `console.log(JSON.stringify({ base, result }));` +
      `});`
    ], { cwd: dirs.scriptsDir, env: workerEnv, encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(api.status, 0, api.stderr);
    const parsed = JSON.parse(api.stdout.trim().split(/\r?\n/).pop());
    assert.equal(parsed.base, false);
    assert.equal(parsed.result.ok, false);
    assert.equal(parsed.result.unavailable, true);
    assert.equal(parsed.result.disabled, true);

    assert.equal(fs.existsSync(workerLog), false, 'worker must not invoke fake CLIs');
    assert.equal(fs.existsSync(localDir), false, 'worker must not write local surprise files');
    assert.equal(sha256(basePath), baseHash, 'worker must not rewrite bundled base json');
    assert.equal(sha256(foreignManifest), foreignHash, 'foreign manifest must stay untouched');
    assert.deepEqual(fs.readFileSync(foreignManifest, 'utf8'), '{"sentinel":"foreign-manifest"}');
    assert.deepEqual(fs.readdirSync(foreignDir).sort(), ['manifest.json', 'progress.json']);
    assert.equal(fs.readFileSync(foreignProgress, 'utf8'), '{"sentinel":"foreign-progress"}');
  } finally {
    cleanup(files, allDirs);
  }
});

test('isolated panel API returns honest disabled surprise responses without CLI or foreign profile access', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('surpriseGenerationDisabled'));
    assert.ok(patch.includes('/api/shutdown'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const foreignDir = path.join(dirs.home, '.antigravity-pet', 'surprise-accessories');
  const foreignManifest = path.join(foreignDir, 'manifest.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const cliLog = path.join(dirs.root, 'panel-cli.log');
  const fakeAgy = path.join(dirs.bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  const fakeGemini = path.join(dirs.bin, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
  const configFile = path.join(dirs.localAppData, 'T3PetBridge', 'panel-server.json');
  const markerFile = path.join(localDir, 'panel-server.json');
  const petRequests = [];
  const petServer = http.createServer((req, res) => {
    petRequests.push(req.url);
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/health') {
      res.end(JSON.stringify({
        ok: true,
        running: true,
        instance: 'fixture',
        pid: process.pid,
        port: petServer.address().port,
        enabled: true,
        state: 'idle',
        skin: 'cyber-fox',
        displayName: 'CyberFox',
        visible: true,
        scale: 1,
        bubbleMode: 'always',
        bubbleStyle: 'simple',
        pinnedConversationId: '',
        readyTimeoutSec: 30,
        snapToAgy: false,
        hideOnFullscreen: true,
        bubbleApproval: false,
        accessory: 'none',
        accessoriesStarUnlocked: false,
        autoWalk: true,
        eyeFollow: true,
        boredomIdle: true,
        keyMouseInteract: true,
        topmost: true,
        autoStartOnBoot: false,
        checkUpdatesOnStartup: false,
        soundAlert: false,
        language: 'en',
        effectiveLanguage: 'en',
        activeTasks: 0,
        completedTasksCount: 200,
        toolCallsCount: 0,
        activeConversationId: '',
        lastConversationId: '',
        activeTitle: '',
        recentConversations: [],
        availablePets: []
      }));
    } else {
      res.end('{"ok":true}');
    }
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [
    panelPath, basePath, foreignManifest, cliLog, fakeAgy, fakeGemini, configFile, markerFile
  ];
  const allDirs = Object.values(dirs).concat([
    dirs.panelDir, dirs.scriptsDir, path.join(dirs.home, '.antigravity-pet'), foreignDir, localDir,
    path.join(dirs.localAppData, 'T3PetBridge')
  ]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    fs.mkdirSync(foreignDir, { recursive: true });
    const decoy = JSON.stringify({ version: 1, items: [{ id: 'foreign_only', slot: 'head' }, { id: 'foreign_two', slot: 'face' }] });
    fs.writeFileSync(foreignManifest, decoy);
    writeFakeCli(dirs.bin, 'agy');
    writeFakeCli(dirs.bin, 'gemini');
    const foreignHash = sha256(foreignManifest);
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const panelPort = await waitForPanel(panelChild);

    const statusRes = await postJson(panelPort, '/api/status', {});
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.surpriseGenerationDisabled, true);
    assert.equal(statusRes.json.surprisePackGenerated, false);
    assert.equal(statusRes.json.surpriseTotalCount, 20);
    assert.equal(statusRes.json.surpriseProgress.status, 'disabled');
    assert.equal(statusRes.json.surpriseProgress.disabled, true);
    assert.equal(statusRes.json.surpriseProgress.unavailable, true);
    assert.match(statusRes.json.surpriseProgress.labelEn, /disabled in T3 Pet Bridge/i);

    const selectRes = await postJson(panelPort, '/api/apply', { action: 'accessory', value: 'surprise' });
    assert.equal(selectRes.status, 200);
    assert.equal(selectRes.json.ok, false);
    assert.equal(selectRes.json.disabled, true);
    assert.equal(selectRes.json.unavailable, true);
    assert.equal(selectRes.json.accessory, 'surprise');
    assert.match(selectRes.json.error, /disabled in T3 Pet Bridge/i);
    assert.equal(selectRes.json.status.surpriseProgress.status, 'disabled');
    assert.equal(selectRes.json.status.surpriseGenerationDisabled, true);
    assert.equal(selectRes.json.status.surpriseTotalCount, 20);

    const rerollRes = await postJson(panelPort, '/api/apply', { action: 'rerollSurprise' });
    assert.equal(rerollRes.status, 200);
    assert.equal(rerollRes.json.ok, false);
    assert.equal(rerollRes.json.disabled, true);
    assert.equal(rerollRes.json.unavailable, true);
    assert.equal(rerollRes.json.status.surpriseProgress.status, 'disabled');

    assert.equal(panelChild.exitCode, null, 'panel must stay alive after disabled responses');
    assert.equal(fs.existsSync(cliLog), false, 'panel must not invoke fake CLIs');
    assert.equal(fs.existsSync(configFile), false, 'panel marker must not use shared config directory');
    assert.equal(fs.existsSync(markerFile), true, 'panel marker must live under .t3-pet-bridge');
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.equal(marker.app, 't3-pet-bridge-panel');
    assert.equal(marker.port, panelPort);
    assert.equal(marker.pid, panelChild.pid);
    assert.equal(marker.petPort, petPort);
    assert.equal(marker.petInstance, '');
    assert.deepEqual(fs.readdirSync(localDir), ['panel-server.json']);
    const ping = await getJson(panelPort, '/api/ping');
    assert.equal(ping.json.app, 't3-pet-bridge-panel');
    assert.equal(ping.json.port, panelPort);
    assert.equal(ping.json.pid, panelChild.pid);
    assert.equal(ping.json.petPort, petPort);
    assert.equal(ping.json.petInstance, '');
    assert.equal(sha256(foreignManifest), foreignHash);
    assert.equal(fs.readFileSync(foreignManifest, 'utf8'), decoy);
    assert.deepEqual(fs.readdirSync(foreignDir), ['manifest.json']);
    assert.ok(petRequests.includes('/health'));
    assert.ok(petRequests.every(url => url === '/health' || url === '/status'),
      'disabled actions must not call pet control/state endpoints: ' + petRequests.join(','));
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});

test('isolated panel refuses direct start and AutoStartOnBoot without spawning a bare overlay', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('portableLaunchDisabled'));
    assert.ok(patch.includes('Direct start is disabled in T3 Pet Bridge portable preview.'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const markerFile = path.join(localDir, 'panel-server.json');
  const cliLog = path.join(dirs.root, 'panel-start-cli.log');
  const fakeAgy = path.join(dirs.bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  const fakeGemini = path.join(dirs.bin, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
  const petRequests = [];
  const petServer = http.createServer((req, res) => {
    petRequests.push(req.url);
    req.resume();
    if (req.url === '/health') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
    }
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [panelPath, basePath, cliLog, fakeAgy, fakeGemini, markerFile];
  const allDirs = Object.values(dirs).concat([
    dirs.panelDir, dirs.scriptsDir, localDir, path.join(dirs.localAppData, 'T3PetBridge')
  ]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    writeFakeCli(dirs.bin, 'agy');
    writeFakeCli(dirs.bin, 'gemini');
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const panelPort = await waitForPanel(panelChild);
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.equal(marker.app, 't3-pet-bridge-panel');
    assert.equal(marker.port, panelPort);
    assert.equal(marker.pid, panelChild.pid);
    assert.equal(marker.petPort, petPort);
    assert.equal(marker.petInstance, '');
    const ping = await getJson(panelPort, '/api/ping');
    assert.equal(ping.json.petPort, petPort);
    assert.equal(ping.json.petInstance, '');

    for (const [payload, pattern] of [
      [{ action: 'start' }, /Direct start is disabled/],
      [{ action: 'show' }, /Direct start is disabled/],
      [{ action: 'toggle' }, /Direct start is disabled/],
      [{ action: 'testState', state: 'running' }, /Direct start is disabled/],
      [{ action: 'testUnlock', accessory: 'slot1' }, /Direct start is disabled/],
      [{ action: 'testAccessory', accessory: 'slot1' }, /Direct start is disabled/],
      [{ action: 'autoStartOnBoot', value: 'true' }, /AutoStartOnBoot is disabled/]
    ]) {
      const res = await postJson(panelPort, '/api/apply', payload);
      assert.equal(res.status, 200, JSON.stringify(payload));
      assert.equal(res.json.ok, false, JSON.stringify(payload));
      assert.equal(res.json.disabled, true, JSON.stringify(payload));
      assert.equal(res.json.unavailable, true, JSON.stringify(payload));
      assert.match(res.json.error, pattern);
      assert.match(res.json.error, /Start-T3-Pet\.cmd/);
    }
    assert.equal(panelChild.exitCode, null);
    assert.equal(fs.existsSync(cliLog), false);
    assert.equal(fs.existsSync(path.join(dirs.home, '.antigravity-pet')), false);
    assert.deepEqual(fs.readdirSync(localDir), ['panel-server.json']);
    assert.ok(petRequests.includes('/health'));
    assert.ok(petRequests.every(url => url === '/health' || url === '/status' || url === '/control'),
      'disabled start actions must not write state or spawn a pet');
    assert.equal(petRequests.includes('/control'), false);
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});

test('panel with PET_INSTANCE refuses foreign pet /control and controls only the matching instance', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('PET_INSTANCE'));
    assert.ok(patch.includes('instanceMismatch'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const markerFile = path.join(localDir, 'panel-server.json');
  const cliLog = path.join(dirs.root, 'instance-cli.log');
  const fakeAgy = path.join(dirs.bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  const fakeGemini = path.join(dirs.bin, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
  let healthInstance = 'inst-foreign';
  const petRequests = [];
  const controlRequests = [];
  const petServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      petRequests.push({ method: req.method, url: req.url });
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true, running: true, instance: healthInstance, pid: process.pid, port: petPort,
          enabled: true, state: 'idle', skin: 'cyber-fox', displayName: 'CyberFox',
          visible: true, scale: 1, bubbleMode: 'always', bubbleStyle: 'simple',
          pinnedConversationId: '', readyTimeoutSec: 30, snapToAgy: false,
          hideOnFullscreen: true, bubbleApproval: false, accessory: 'none',
          accessoriesStarUnlocked: false, autoWalk: true, eyeFollow: true,
          boredomIdle: true, keyMouseInteract: true, topmost: true,
          autoStartOnBoot: false, checkUpdatesOnStartup: false, soundAlert: false,
          language: 'en', effectiveLanguage: 'en', activeTasks: 0,
          completedTasksCount: 200, toolCallsCount: 0, activeConversationId: '',
          lastConversationId: '', activeTitle: '', recentConversations: [], availablePets: []
        }));
      } else if (req.url === '/control') {
        controlRequests.push(raw ? JSON.parse(raw) : null);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"ok":false}');
      }
    });
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [panelPath, basePath, cliLog, fakeAgy, fakeGemini, markerFile];
  const allDirs = Object.values(dirs).concat([
    dirs.panelDir, dirs.scriptsDir, localDir, path.join(dirs.localAppData, 'T3PetBridge')
  ]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    writeFakeCli(dirs.bin, 'agy');
    writeFakeCli(dirs.bin, 'gemini');
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0',
      PET_INSTANCE: 'inst-own'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const panelPort = await waitForPanel(panelChild);
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.equal(marker.petPort, petPort);
    assert.equal(marker.petInstance, 'inst-own');
    const ping = await getJson(panelPort, '/api/ping');
    assert.equal(ping.json.petPort, petPort);
    assert.equal(ping.json.petInstance, 'inst-own');

    const quitRes = await postJson(panelPort, '/api/apply', { action: 'quit' });
    assert.equal(quitRes.status, 200);
    assert.equal(quitRes.json.ok, false);
    assert.equal(quitRes.json.unavailable, true);
    assert.equal(quitRes.json.instanceMismatch, true);
    assert.match(quitRes.json.error, /does not match this settings panel/i);
    const hideRes = await postJson(panelPort, '/api/apply', { action: 'hide' });
    assert.equal(hideRes.json.ok, false);
    assert.equal(hideRes.json.instanceMismatch, true);
    const foreignStatus = await postJson(panelPort, '/api/status', {});
    assert.equal(foreignStatus.json.running, false);
    assert.equal(foreignStatus.json.instance, undefined);
    assert.equal(controlRequests.length, 0, 'foreign instance must receive no /control request');

    healthInstance = 'inst-own';
    const scaleRes = await postJson(panelPort, '/api/apply', { action: 'scale', value: '1.25' });
    assert.equal(scaleRes.status, 200);
    assert.equal(controlRequests.length, 1);
    assert.deepEqual(controlRequests[0], { action: 'scale', value: '1.25' });
    assert.equal(fs.existsSync(cliLog), false);
    assert.equal(fs.existsSync(path.join(dirs.home, '.antigravity-pet')), false);
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});

function healthPayload(instance, port) {
  return {
    ok: true, running: true, instance, pid: process.pid, port,
    enabled: true, state: 'idle', skin: 'cyber-fox', displayName: 'CyberFox',
    visible: true, scale: 1, bubbleMode: 'always', bubbleStyle: 'simple',
    pinnedConversationId: '', readyTimeoutSec: 30, snapToAgy: false,
    hideOnFullscreen: true, bubbleApproval: false, accessory: 'none',
    accessoriesStarUnlocked: false, autoWalk: true, eyeFollow: true,
    boredomIdle: true, keyMouseInteract: true, topmost: true,
    autoStartOnBoot: false, checkUpdatesOnStartup: false, soundAlert: false,
    language: 'en', effectiveLanguage: 'en', activeTasks: 0,
    completedTasksCount: 200, toolCallsCount: 0, activeConversationId: '',
    lastConversationId: '', activeTitle: '', recentConversations: [], availablePets: []
  };
}

test('panel /api/shutdown requires matching PET_INSTANCE and removes its marker', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('/api/shutdown'));
    assert.ok(patch.includes('panelShutdownAuthorized'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const markerFile = path.join(localDir, 'panel-server.json');
  const cliLog = path.join(dirs.root, 'shutdown-cli.log');
  const petRequests = [];
  const petServer = http.createServer((req, res) => {
    petRequests.push(req.url);
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(healthPayload('inst-own', petPort)));
    } else {
      req.resume();
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
    }
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [panelPath, basePath, cliLog, markerFile];
  const allDirs = Object.values(dirs).concat([dirs.panelDir, dirs.scriptsDir, localDir]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0',
      PET_INSTANCE: 'inst-own',
      T3_PET_PANEL_LIVENESS_MS: '10000'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    const panelPort = await waitForPanel(panelChild);
    assert.equal(fs.existsSync(markerFile), true);
    const wrong = await postJson(panelPort, '/api/shutdown', { petInstance: 'other' });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.json.ok, false);
    assert.equal(wrong.json.instanceMismatch, true);
    assert.equal(panelChild.exitCode, null);
    assert.equal(fs.existsSync(markerFile), true);

    const ok = await postJson(panelPort, '/api/shutdown', { petInstance: 'inst-own' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.shuttingDown, true);
    const code = await waitForExit(panelChild, 3000);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(markerFile), false, 'shutdown must remove panel-server.json');
    assert.equal(petRequests.every(url => url === '/health'), true);
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});

test('panel keeps all four bundled accessories available locally without GitHub star', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('isAccessoryUnlocked'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const markerFile = path.join(localDir, 'panel-server.json');
  const configFile = path.join(dirs.localAppData, 'T3PetBridge', 'config.json');
  const cliLog = path.join(dirs.root, 'accessory-cli.log');
  const petServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [panelPath, basePath, cliLog, markerFile, configFile];
  const allDirs = Object.values(dirs).concat([
    dirs.panelDir, dirs.scriptsDir, localDir, path.join(dirs.localAppData, 'T3PetBridge')
  ]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    const panelPort = await waitForPanel(panelChild);
    for (const slot of ['slot1', 'slot2', 'slot3', 'slot4']) {
      const res = await postJson(panelPort, '/api/apply', { action: 'accessory', value: slot });
      assert.equal(res.status, 200, slot);
      assert.notEqual(res.json.ok, false, slot + ' must not be rejected: ' + JSON.stringify(res.json));
      assert.equal(res.json.locked, undefined, slot + ' must not be locked');
      assert.equal(res.json.accessory, slot, slot);
      assert.equal(res.json.effectiveAccessory, slot, slot);
    }
    assert.equal(fs.existsSync(cliLog), false);
    assert.equal(fs.existsSync(markerFile), true);
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});

test('panel with PET_INSTANCE exits cleanly after its pet disappears twice', async () => {
  if (!patchedRoot) {
    assert.ok(patch.includes('startPanelPetLivenessWatch'));
    assert.ok(patch.includes('panelLivenessFailures >= 2'));
    return;
  }
  const dirs = makeRoot();
  const panelPath = path.join(dirs.panelDir, 'server.mjs');
  const basePath = path.join(dirs.scriptsDir, 'surprise-base.json');
  const localDir = path.join(dirs.home, '.t3-pet-bridge');
  const markerFile = path.join(localDir, 'panel-server.json');
  const cliLog = path.join(dirs.root, 'liveness-cli.log');
  let petAlive = true;
  const petServer = http.createServer((req, res) => {
    if (req.url === '/health' && petAlive) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(healthPayload('inst-own', petPort)));
    } else {
      req.resume();
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
    }
  });
  await new Promise(resolve => petServer.listen(0, '127.0.0.1', resolve));
  const petPort = petServer.address().port;
  let panelChild;
  const files = [panelPath, basePath, cliLog, markerFile];
  const allDirs = Object.values(dirs).concat([dirs.panelDir, dirs.scriptsDir, localDir]);
  try {
    fs.copyFileSync(patchedPanelPath, panelPath);
    fs.copyFileSync(patchedBasePath, basePath);
    const env = {
      ...isolatedEnv(dirs, cliLog),
      PET_PORT: String(petPort),
      PET_PANEL_PORT: '0',
      PET_INSTANCE: 'inst-own',
      T3_PET_PANEL_LIVENESS_MS: '120'
    };
    panelChild = spawn(process.execPath, [panelPath, '--standalone'], {
      cwd: dirs.panelDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    await waitForPanel(panelChild);
    assert.equal(fs.existsSync(markerFile), true);
    petAlive = false;
    const code = await waitForExit(panelChild, 4000);
    assert.equal(code, 0, 'panel must exit cleanly after two failed pet liveness checks');
    assert.equal(fs.existsSync(markerFile), false, 'auto-exit must remove panel-server.json');
  } finally {
    await stopChild(panelChild);
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
    cleanup(files, allDirs);
  }
});
