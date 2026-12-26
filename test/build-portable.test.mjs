import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const buildScript = path.join(repoRoot, 'scripts', 'build-portable.ps1');
const patchPath = path.join(repoRoot, 'patches', 'upstream-t3.patch');
const REF = '8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d';
const tmpRoot = os.tmpdir();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function findUpstreamRoot() {
  const candidates = [
    process.env.T3_UPSTREAM_ROOT,
    path.join(repoRoot, 'upstream-pet')
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(path.join(candidate, '.git'))) continue;
      const r = spawnSync('git', ['-C', candidate, 'cat-file', '-t', REF], { encoding: 'utf8', windowsHide: true });
      if (r.status === 0 && r.stdout.trim() === 'commit') return candidate;
    } catch {}
  }
  return null;
}
const upstreamRoot = findUpstreamRoot();

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}
function writeLicense(root) {
  const file = path.join(root, 'Node.js.LICENSE.txt');
  fs.copyFileSync(path.join(repoRoot, 'LICENSE'), file);
  return file;
}
function runBuild({ upstream, nodeExe, license, outDir, script = buildScript }) {
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-UpstreamRoot', upstream, '-NodeExe', nodeExe,
    '-NodeLicense', license, '-OutDir', outDir
  ];
  return spawnSync('powershell.exe', args, {
    encoding: 'utf8', timeout: 180000, windowsHide: true, maxBuffer: 20 * 1024 * 1024
  });
}
function isolatedEnv(root, cliLog) {
  const home = path.join(root, 'home');
  const local = path.join(root, 'localappdata');
  const roaming = path.join(root, 'appdata');
  const temp = path.join(root, 'temp');
  const bin = path.join(root, 'bin');
  for (const dir of [home, local, roaming, temp, bin]) fs.mkdirSync(dir, { recursive: true });
  return {
    home, local, roaming, temp, bin,
    env: {
      ...process.env,
      USERPROFILE: home,
      HOME: home,
      LOCALAPPDATA: local,
      APPDATA: roaming,
      TEMP: temp,
      TMP: temp,
      T3_B4_LOG: cliLog,
      PATH: bin + path.delimiter + [
        path.join(process.env.windir || 'C:\\Windows', 'System32'),
        process.env.windir || 'C:\\Windows'
      ].join(';')
    }
  };
}
function writeFakeCli(bin, name) {
  fs.writeFileSync(path.join(bin, `${name}.cmd`),
    `@echo off\r\necho ${name}>>"%T3_B4_LOG%"\r\nexit /b 1\r\n`);
}

test('build-portable rejects an invalid Node binary and missing license before creating output', () => {
  const root = makeTemp('t3-pet-build-neg-');
  const dummyUpstream = upstreamRoot || path.join(root, 'dummy-upstream');
  if (!upstreamRoot) fs.mkdirSync(dummyUpstream, { recursive: true });
  const license = writeLicense(root);
  const outDir = path.join(root, 'out-invalid-node');
  const r = runBuild({
    upstream: dummyUpstream,
    nodeExe: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
    license,
    outDir
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /signature|signer|Node binary|NodeExe/i);
  assert.equal(fs.existsSync(outDir), false);

  const outDir2 = path.join(root, 'out-missing-license');
  const r2 = runBuild({
    upstream: dummyUpstream,
    nodeExe: process.execPath,
    license: path.join(root, 'missing-license.txt'),
    outDir: outDir2
  });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stdout + r2.stderr, /NodeLicense/);
  assert.equal(fs.existsSync(outDir2), false);

  const stubLicense = path.join(root, 'short-stub-license.txt');
  fs.writeFileSync(stubLicense, 'Node.js license fixture (49 bytes or so)\n');
  const outDir3 = path.join(root, 'out-short-license');
  const r3 = runBuild({
    upstream: dummyUpstream,
    nodeExe: process.execPath,
    license: stubLicense,
    outDir: outDir3
  });
  assert.notEqual(r3.status, 0);
  assert.match(r3.stdout + r3.stderr, /NodeLicense is too short|placeholder/i);
  assert.equal(fs.existsSync(outDir3), false);
});

test('build-portable script enforces strict signer, Node >= 22.13 sqlite and real license checks', () => {
  const script = fs.readFileSync(buildScript, 'utf8');
  assert.match(script, /CN=OpenJS Foundation/);
  assert.equal(script.includes('CN=[^,]*Node\\.js'), false);
  assert.match(script, /22\.13\.0/);
  assert.match(script, /require\('node:sqlite'\)/);
  assert.equal(script.includes('--experimental-sqlite'), false);
  assert.match(script, /Permission is hereby granted/);
  assert.match(script, /-lt 512/);
});

test('build-portable bundles all 8 pets, compiles EXE icon, and checks clean panel markers', () => {
  const script = fs.readFileSync(buildScript, 'utf8');
  const builtinPets = ['android-bugdroid', 'astro-bot', 'byte-ghost', 'cyber-fox', 'flutter-dash', 'pixel-dragon', 'shadow-cat', 'shiba-dog'];
  assert.ok(script.includes("'pets')"), 'archive parts must include whole pets directory');
  assert.equal(script.includes("'pets/shadow-cat'"), false);
  assert.equal(script.includes("'pets/cyber-fox'"), false);
  for (const pet of builtinPets) assert.ok(script.includes(pet), 'missing built-in pet marker ' + pet);
  assert.ok(script.includes('/win32icon:'));
  assert.ok(script.includes('System.Drawing.Bitmap'));
  assert.ok(script.includes('GetHicon') === false);
  assert.ok(script.includes('pet.json'));
  for (const marker of [
    'T3PetBridge_SingleInstance_', '/t3-threads', '/api/shutdown',
    'DestroyIcon(', 'ShutdownSettingsPanel();', "Forbid-Marker $panelHtmlFile 'Star & Unlock'",
    "Forbid-Marker $panelHtmlFile 'Wlaeg/antigravity-pet'", "Forbid-Marker $panelFile 'gh api'",
    'startPanelPetLivenessWatch', 'panel-server.json'
  ]) {
    assert.ok(script.includes(marker), 'missing build marker check: ' + marker);
  }
});

test('build-portable rejects a patch without required markers before compiling', { skip: !upstreamRoot }, () => {
  const root = makeTemp('t3-pet-build-marker-');
  const license = writeLicense(root);
  const fakeRoot = path.join(root, 'fake-root');
  fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(fakeRoot, 'patches'), { recursive: true });
  fs.copyFileSync(buildScript, path.join(fakeRoot, 'scripts', 'build-portable.ps1'));

  const patchWork = path.join(root, 'patch-work');
  fs.mkdirSync(patchWork, { recursive: true });
  const original = spawnSync('git', ['-C', upstreamRoot, 'show', REF + ':plugin.json'], { encoding: 'utf8' }).stdout;
  fs.writeFileSync(path.join(patchWork, 'plugin.json'), original);
  assert.equal(spawnSync('git', ['-C', patchWork, 'init', '--quiet'], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('git', ['-C', patchWork, 'config', 'user.email', 'fixture@example.invalid']).status, 0);
  assert.equal(spawnSync('git', ['-C', patchWork, 'config', 'user.name', 'Fixture']).status, 0);
  assert.equal(spawnSync('git', ['-C', patchWork, 'add', 'plugin.json']).status, 0);
  assert.equal(spawnSync('git', ['-C', patchWork, 'commit', '--quiet', '-m', 'base']).status, 0);
  fs.writeFileSync(path.join(patchWork, 'plugin.json'), original.replace('"version": "4.7.3"', '"version": "4.7.3-fixture"'));
  const harmlessPatch = spawnSync('git', ['-C', patchWork, 'diff'], { encoding: 'utf8' }).stdout;
  assert.ok(harmlessPatch.includes('plugin.json'));
  fs.writeFileSync(path.join(fakeRoot, 'patches', 'upstream-t3.patch'), harmlessPatch);

  const outDir = path.join(root, 'out-skipped-patch');
  const r = runBuild({
    upstream: upstreamRoot,
    nodeExe: process.execPath,
    license,
    outDir,
    script: path.join(fakeRoot, 'scripts', 'build-portable.ps1')
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /Required patch marker missing/i);
  assert.equal(fs.existsSync(path.join(outDir, 'T3-Pet-Bridge', 'app', 'AntigravityPet.exe')), false);
  assert.equal(fs.existsSync(path.join(outDir, 'T3-Pet-Bridge-Windows-x64.zip')), false);
});

test('positive isolated build inside a temp git repo produces clean zip, manifest, and runnable artifact', { skip: !upstreamRoot, timeout: 240000 }, async () => {
  const root = makeTemp('t3-pet-build-pos-');
  const outerRepo = path.join(root, 'outer-git-repo');
  fs.mkdirSync(outerRepo, { recursive: true });
  assert.equal(spawnSync('git', ['-C', outerRepo, 'init', '--quiet'], { encoding: 'utf8' }).status, 0);
  const outDir = path.join(outerRepo, 'dist', 'release-positive');
  const license = writeLicense(root);
  const build = runBuild({
    upstream: upstreamRoot,
    nodeExe: process.execPath,
    license,
    outDir
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  assert.match(build.stdout, /Built .*T3-Pet-Bridge-Windows-x64\.zip/);

  const bundle = path.join(outDir, 'T3-Pet-Bridge');
  const zipPath = path.join(outDir, 'T3-Pet-Bridge-Windows-x64.zip');
  const exePath = path.join(bundle, 'app', 'AntigravityPet.exe');
  const manifestPath = path.join(outDir, 'BUILD_MANIFEST.json');
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  assert.equal(fs.existsSync(zipPath), true);
  assert.equal(fs.existsSync(exePath), true);
  assert.equal(fs.existsSync(manifestPath), true);
  assert.equal(fs.existsSync(sumsPath), true);
  assert.equal(fs.existsSync(path.join(bundle, '.git')), false);
  const bundleEntries = fs.readdirSync(bundle, { recursive: true }).map(String);
  assert.equal(bundleEntries.some(entry => entry.split(/[\\/]/).includes('.git')), false);
  const zipEntries = spawnSync('tar.exe', ['-tf', zipPath], { encoding: 'utf8', windowsHide: true });
  assert.equal(zipEntries.status, 0, zipEntries.stderr);
  const entryNames = zipEntries.stdout.split(/\r?\n/).filter(Boolean);
  assert.equal(entryNames.some(name => name.split('/').includes('.git')), false);
  assert.ok(entryNames.includes('T3-Pet-Bridge/app/AntigravityPet.exe'));
  assert.ok(entryNames.includes('T3-Pet-Bridge/runtime/node.exe'));
  assert.ok(entryNames.includes('T3-Pet-Bridge/BUILD_MANIFEST.json') === false);
  for (const pet of ['android-bugdroid', 'astro-bot', 'byte-ghost', 'cyber-fox', 'flutter-dash', 'pixel-dragon', 'shadow-cat', 'shiba-dog']) {
    assert.ok(entryNames.includes('T3-Pet-Bridge/pets/' + pet + '/pet.json'), 'missing built-in pet in ZIP: ' + pet);
    assert.equal(fs.existsSync(path.join(bundle, 'pets', pet, 'pet.json')), true, 'missing built-in pet in bundle: ' + pet);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.upstreamRef, REF);
  assert.equal(manifest.nodeVersion, process.versions.node);
  assert.equal(manifest.nodeArchitecture, 'x64');
  assert.equal(manifest.nodeExeSha256, sha256(process.execPath));
  assert.equal(manifest.nodeLicenseSha256, sha256(path.join(repoRoot, 'LICENSE')));
  assert.equal(manifest.patchSha256, sha256(patchPath));
  assert.equal(manifest.antigravityPetExeSha256, sha256(exePath));
  assert.equal(manifest.zipSha256, sha256(zipPath));
  assert.equal(manifest.zip, 'T3-Pet-Bridge-Windows-x64.zip');
  assert.equal(fs.readFileSync(sumsPath, 'utf8').trim().split(/\s+/)[0], manifest.zipSha256);
  const bundledLicense = fs.readFileSync(path.join(bundle, 'licenses', 'Node.js.LICENSE'), 'utf8');
  assert.ok(Buffer.byteLength(bundledLicense) >= 512);
  assert.match(bundledLicense, /Permission is hereby granted/);
  assert.equal(bundledLicense, fs.readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8'));
  const zippedLicense = spawnSync('tar.exe', ['-xOf', zipPath, 'T3-Pet-Bridge/licenses/Node.js.LICENSE'], {
    encoding: 'utf8', windowsHide: true
  });
  assert.equal(zippedLicense.status, 0, zippedLicense.stderr);
  assert.equal(zippedLicense.stdout, bundledLicense);

  const builtPanel = fs.readFileSync(path.join(bundle, 'sidecars', 'panel', 'server.mjs'), 'utf8');
  const builtPanelHtml = fs.readFileSync(path.join(bundle, 'sidecars', 'panel', 'index.html'), 'utf8');
  const builtCs = fs.readFileSync(path.join(bundle, 'app', 'AntigravityPet.cs'), 'utf8');
  const builtWorker = fs.readFileSync(path.join(bundle, 'scripts', 'surprise-agent-worker.mjs'), 'utf8');
  assert.match(builtPanel, /t3-pet-bridge-panel/);
  assert.match(builtPanel, /Direct start is disabled in T3 Pet Bridge portable preview/);
  assert.match(builtPanel, /\/api\/shutdown/);
  assert.equal(builtPanel.includes('Wlaeg/antigravity-pet'), false);
  assert.equal(builtPanel.includes('gh api'), false);
  assert.match(builtPanelHtml, /<title>T3 Pet Bridge · Settings<\/title>/);
  assert.ok(builtPanelHtml.includes('<link rel="icon"'));
  for (const forbidden of ['Star & Unlock', 'Wlaeg/antigravity-pet', 'tab-updates', 'data-ctab="community"', 'data-acc="surprise"']) {
    assert.equal(builtPanelHtml.includes(forbidden), false, 'built panel html contains ' + forbidden);
  }
  assert.ok(builtCs.includes('T3PetBridge_SingleInstance_'));
  assert.ok(builtCs.includes('/t3-threads'));
  assert.ok(builtCs.includes('/api/shutdown'));
  assert.match(builtWorker, /disabled in T3 Pet Bridge/);
  assert.equal(builtWorker.includes('.antigravity-pet'), false);
  assert.equal(builtWorker.includes('execFile('), false);

  const iconProbe = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Icon]::ExtractAssociatedIcon('${exePath.replace(/'/g, "''")}'); if($null -eq $i){exit 2}; Write-Output ("{0}x{1}" -f $i.Width,$i.Height); $i.Dispose()`
  ], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  assert.equal(iconProbe.status, 0, iconProbe.stderr);
  assert.equal(iconProbe.stdout.trim(), '32x32');
  const bundlePs = bundle.replace(/'/g, "''");
  const trayScript = [
    'Add-Type -AssemblyName System.Drawing',
    `$bundle='${bundlePs}'`,
    `$asm=[System.Reflection.Assembly]::LoadFrom((Join-Path $bundle 'app\\AntigravityPet.exe'))`,
    `$pack=[AntigravityPet.PetPack]::new()`,
    `$pack.Id='cyber-fox'`,
    `$pack.FolderPath=(Join-Path $bundle 'pets\\cyber-fox')`,
    `$pack.SpriteVersion=3`,
    `$pack.SpritesheetPath=(Join-Path $bundle 'pets\\cyber-fox\\spritesheet.png')`,
    `$type=$asm.GetType('AntigravityPet.PetWindow')`,
    `$flags=[System.Reflection.BindingFlags]'NonPublic,Static'`,
    `$m=$type.GetMethod('CreatePetPackTrayIcon',$flags)`,
    `$a=[object[]]@($pack,[IntPtr]::Zero)`,
    `$icon=$m.Invoke($null,$a)`,
    `$ok=($icon -ne $null -and $icon.Width -eq 32 -and $icon.Height -eq 32 -and ([int64]$a[1]) -ne 0)`,
    `if([int64]$a[1] -ne 0){$type.GetMethod('DestroyIcon',$flags).Invoke($null,[object[]]@($a[1])) | Out-Null}`,
    `if($icon){$icon.Dispose()}`,
    `if($ok){Write-Output 'TRAY_ICON_32_OK'}else{exit 3}`
  ].join('; ');
  const trayProbe = spawnSync('powershell.exe', ['-NoProfile', '-Command', trayScript], {
    encoding: 'utf8', timeout: 20000, windowsHide: true
  });
  assert.equal(trayProbe.status, 0, trayProbe.stderr + trayProbe.stdout);
  assert.equal(trayProbe.stdout.trim(), 'TRAY_ICON_32_OK');

  // Headless artifact smoke: temp SQLite -> bundled observer -> loopback HTTP -> stub CLI dispatch.
  const smoke = isolatedEnv(root, path.join(root, 'smoke-cli.log'));
  const runtimeNode = path.join(bundle, 'runtime', 'node.exe');
  const observerPath = path.join(bundle, 'src', 'observer.mjs');
  const dispatchPath = path.join(bundle, 'src', 'dispatch.mjs');
  const threadId = '11111111-1111-4111-8111-111111111111';
  const stateDb = path.join(smoke.temp, 'state.sqlite');
  const db = new DatabaseSync(stateDb);
  try {
    db.exec(`CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, status TEXT, completed_at TEXT);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT);
      INSERT INTO orchestration_v2_projection_runs VALUES('run-e2e','${threadId}',1,'opencode','running',NULL);`);
  } finally { db.close(); }

  const received = [];
  let petPort = 0;
  const startPet = async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true, running: true, instance: 'e2e-instance',
          pid: process.pid, port: petPort
        }));
      } else if (req.url === '/state') {
        let raw = '';
        req.setEncoding('utf8');
        req.on('data', c => { raw += c; });
        req.on('end', () => {
          received.push(JSON.parse(raw));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        });
      } else {
        res.writeHead(404); res.end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    petPort = server.address().port;
    if (petPort === 47821) {
      await new Promise(resolve => server.close(resolve));
      return startPet();
    }
    return server;
  };
  const petServer = await startPet();
  const observer = spawn(runtimeNode, [
    observerPath, '--port', String(petPort), '--instance', 'e2e-instance',
    '--pid', String(process.pid), '--exit-with-pet'
  ], {
    env: { ...smoke.env, T3_STATE_DB: stateDb, PET_PORT: String(petPort) },
    stdio: 'ignore', windowsHide: true
  });
  try {
    const deadline = Date.now() + 5000;
    while (!received.length && Date.now() < deadline) await pause(50);
    assert.ok(received.length >= 1, 'observer did not deliver loopback /state event');
    assert.equal(received[0].conversationId, 't3:' + threadId);
    assert.equal(received[0].state, 'running');

    const cliBin = path.join(smoke.home, '.t3', 'bin');
    fs.mkdirSync(cliBin, { recursive: true });
    fs.writeFileSync(path.join(cliBin, 'fake.mjs'), `
const show = process.argv.includes('show');
const target = ${JSON.stringify(threadId)};
if (show) console.log(JSON.stringify({ thread: { id: target, link: 'https://app.t3.codes/threads/' + target } }));
else console.log(JSON.stringify({ messageId: 'stub-msg', delivery: 'started', thread: { id: target } }));
`);
    fs.writeFileSync(path.join(cliBin, 't3.cmd'), '@echo off\r\n"%T3_TEST_NODE%" "%~dp0fake.mjs" %*\r\n');
    const dispatchEnv = {
      ...smoke.env,
      T3_TEST_NODE: runtimeNode,
      T3_PET_DISPATCH_TIMEOUT_MS: '5000'
    };
    const show = spawnSync(runtimeNode, [dispatchPath, '--show', threadId], {
      env: dispatchEnv, encoding: 'utf8', timeout: 10000, windowsHide: true
    });
    assert.equal(show.status, 0, show.stderr);
    assert.deepEqual(JSON.parse(show.stdout), { link: 'https://app.t3.codes/threads/' + threadId });
    const send = spawnSync(runtimeNode, [dispatchPath, '--send', threadId], {
      env: dispatchEnv, input: 'stub message', encoding: 'utf8', timeout: 10000, windowsHide: true
    });
    assert.equal(send.status, 0, send.stderr);
    assert.deepEqual(JSON.parse(send.stdout), { delivery: 'started' });

    const disabledWorker = spawnSync(runtimeNode, [path.join(bundle, 'scripts', 'surprise-agent-worker.mjs')], {
      env: smoke.env, encoding: 'utf8', timeout: 5000, windowsHide: true
    });
    assert.equal(disabledWorker.status, 1);
    assert.match(disabledWorker.stderr, /Surprise Agent generation is disabled/);
    assert.equal(fs.existsSync(path.join(root, 'smoke-cli.log')), false);
    assert.equal(fs.existsSync(path.join(smoke.home, '.antigravity-pet')), false);
  } finally {
    if (observer.exitCode === null) {
      try { observer.kill(); } catch {}
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1500);
        observer.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (petServer.closeAllConnections) petServer.closeAllConnections();
    await new Promise(resolve => petServer.close(resolve));
  }
  console.log('B5_VERIFIED_ARTIFACT=' + zipPath);
});
