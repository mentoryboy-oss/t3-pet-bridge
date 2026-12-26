import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  const upstream = findUpstreamRoot();
  if (!upstream) return null;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't3-pet-patch-fix-'));
  for (const rel of [
    'app/AntigravityPet.cs',
    'scripts/surprise-agent-worker.mjs',
    'scripts/surprise-base.json',
    'sidecars/panel/index.html',
    'sidecars/panel/server.mjs'
  ]) {
    const shown = spawnSync('git', ['-C', upstream, 'show', UPSTREAM_REF + ':' + rel], {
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
    r = spawnSync('git', ['--git-dir=' + gitDir, 'apply', ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error('Patch did not apply to upstream snapshot: ' + (r.stderr || r.stdout));
  }
  return {
    cs: fs.readFileSync(path.join(root, 'app', 'AntigravityPet.cs'), 'utf8'),
    html: fs.readFileSync(path.join(root, 'sidecars', 'panel', 'index.html'), 'utf8')
  };
}

function extractMethodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'missing method ' + signature);
  const braceStart = source.indexOf('{', start);
  assert.notEqual(braceStart, -1, 'missing method body ' + signature);
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(braceStart, i + 1);
    }
  }
  throw new Error('unclosed method ' + signature);
}

function conditionBefore(body, token) {
  const idx = body.indexOf(token);
  assert.notEqual(idx, -1, 'missing ' + token);
  const before = body.slice(0, idx);
  const ifStart = before.lastIndexOf('if (');
  assert.notEqual(ifStart, -1, 'missing if condition before ' + token);
  const exprStart = ifStart + 4;
  let depth = 1;
  for (let i = exprStart; i < before.length; i++) {
    if (before[i] === '(') depth++;
    else if (before[i] === ')') {
      depth--;
      if (depth === 0) return before.slice(exprStart, i).trim();
    }
  }
  throw new Error('unclosed condition before ' + token);
}

const patchedSources = materializePatchedSources();

test('Settings probe no longer falls back to mismatched hardcoded panel port', () => {
  assert.equal(patch.includes('PingStandalonePanel(47823) ? 47822'), false);
  assert.equal(patch.includes('PingStandalonePanel(47823) ? 47823'), false);
  assert.match(patch, /^\+\s+private static bool PingStandalonePanel\(int port, int expectedPid, int expectedPetPort, string expectedPetInstance\)$/m);
  assert.match(patch, /^\+\s+int reportedPort = /m);
  assert.match(patch, /^\+\s+private static PanelServerInfo ReadStandalonePanelInfo/m);
  assert.match(patch, /^\+\s+string markerDir = System\.IO\.Path\.Combine\(/m);
});

test('overlay no longer closes itself when Antigravity exits', () => {
  assert.match(patch, /^-\s+if \(_config\.AutoStartOnBoot && !_isClosing\)$/m);
  assert.match(patch, /^-\s+if \(_agyMissingTicks >= 2\)$/m);
  assert.match(patch, /^-\s+Close\(\);$/m);
  assert.equal(/^\+\s+.*_agyMissingTicks/m.test(patch), false);
});

test('overlay exposes launcher instance and actual port for verified health', () => {
  assert.match(patch, /^\+\s+private static int PORT = 47821;$/m);
  assert.match(patch, /^\+\s+private static string InstanceId = "";$/m);
  assert.match(patch, /^\+\s+instance = InstanceId,$/m);
  assert.match(patch, /^\+\s+pid = CurrentProcessId,$/m);
  assert.match(patch, /^\+\s+port = PORT,$/m);
  assert.match(patch, /^\+\s+private static void ParseLaunchArgs\(string\[\] args\)$/m);
  assert.match(patch, /args\[i\] == "--port"/);
  assert.match(patch, /args\[i\] == "--instance"/);
});

test('panel marker is local, verified by pid/port, and bypass starts are disabled', () => {
  assert.match(patch, /^\+\s*const PANEL_MARKER_PATH = path\.join\(os\.homedir\(\), '\.t3-pet-bridge', 'panel-server\.json'\);$/m);
  assert.match(patch, /^\+\s*const PANEL_APP_ID = 't3-pet-bridge-panel';$/m);
  assert.match(patch, /^\+\s+private struct PanelServerInfo$/m);
  assert.match(patch, /^\+\s+private static bool PingStandalonePanel\(int port, int expectedPid, int expectedPetPort, string expectedPetInstance\)$/m);
  assert.match(patch, /^\+\s+reportedPort == port && reportedPid == expectedPid &&$/m);
  assert.match(patch, /^\+\s+reportedPetPort == expectedPetPort &&$/m);
  assert.match(patch, /^\+\s+private static PanelServerInfo ReadStandalonePanelInfo/m);
  assert.match(patch, /^\+\s+string markerDir = System\.IO\.Path\.Combine\(/m);
  assert.match(patch, /^\+\s*function portableLaunchDisabled\(/m);
  assert.match(patch, /return portableLaunchDisabled\(action, portableStartMessage\(\)\);/);
  assert.match(patch, /^\+\s+if \(b\) return portableLaunchDisabled\(action, portableAutoStartMessage\(\)\);$/m);
  assert.match(patch, /^-\s+void ensurePetLaunchedWithAgy\(\);$/m);
  assert.equal(/^\+\s+key\.SetValue\(/m.test(patch), false);
  assert.match(patch, /^\+\s+_config\.AutoStartOnBoot = false;$/m);
  assert.match(patch, /^-\s+execFile\('schtasks'/m);
  assert.equal(/^\+\s+.*reg\.exe/m.test(patch), false);
});

test('B6 menu targets are pinned and dispatch has bounded timeout/output', () => {
  assert.match(patch, /^\+\s+private void OpenTrayT3Chat\(\)$/m);
  assert.match(patch, /^\+\s+string t3Id = _trayOpenT3Item != null \? _trayOpenT3Item\.Tag as string : null;$/m);
  assert.match(patch, /^\+\s+if \(initialTargetIndex < 0 && t3Tasks\.Count == 1\) initialTargetIndex = 0;$/m);
  assert.match(patch, /Choose a T3 conversation before sending or opening\./);
  assert.equal(/^\+\s+if \(targets\.SelectedIndex < 0 && targets\.Items\.Count > 0\) targets\.SelectedIndex = 0;/m.test(patch), false);
  assert.match(patch, /^\+\s+if \(!proc\.WaitForExit\(30000\)\)$/m);
  assert.match(patch, /^\+\s+try \{ proc\.Kill\(\); \} catch \{ \}$/m);
  assert.match(patch, /T3 dispatch timed out/);
});

test('portable worker and panel marker include B4/B5 isolation regressions', () => {
  assert.match(patch, /diff --git a\/scripts\/surprise-agent-worker\.mjs b\/scripts\/surprise-agent-worker\.mjs/);
  const added = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'));
  assert.equal(added.some(line => line.includes('.antigravity-pet')), false);
  assert.equal(added.some(line => /tryCli\(['"](?:agy|gemini)/.test(line)), false);
  assert.match(patch, /^\+\s*const PANEL_MARKER_PATH = path\.join\(os\.homedir\(\), '\.t3-pet-bridge', 'panel-server\.json'\);$/m);
});

test('ordinal4 binds Settings panel to pet instance and rejects bare AntigravityPet.exe', () => {
  assert.match(patch, /^\+\s*const PET_INSTANCE = process\.env\.PET_INSTANCE \|\| '';$/m);
  assert.match(patch, /^\+\s*function petHealthMatchesInstance\(data\) \{/m);
  assert.match(patch, /^\+\s+if \(PET_INSTANCE && healthData && !petHealthMatchesInstance\(healthData\)\) \{/m);
  assert.match(patch, /^\+\s+instanceMismatch: true,$/m);
  assert.match(patch, /^\+\s+petInstance: PET_INSTANCE,$/m);
  assert.match(patch, /^\+\s+public int PetPort;$/m);
  assert.match(patch, /^\+\s+public string PetInstance;$/m);
  assert.match(patch, /^\+\s+if \(string\.IsNullOrWhiteSpace\(InstanceId\)\)$/m);
  assert.match(patch, /Start T3 Pet Bridge with Start-T3-Pet\.cmd/);
  assert.match(patch, /^\+\s+psiNode\.EnvironmentVariables\["PET_INSTANCE"\] = InstanceId;$/m);
  assert.match(patch, /^\+\s+psiNode\.EnvironmentVariables\["PET_PORT"\] = PORT\.ToString\(\);$/m);
  assert.match(patch, /reportedPetPort == expectedPetPort/);
  assert.match(patch, /reportedPetInstance, expectedPetInstance/);
});

test('ordinal4 refresh updates TTL timestamp without changing UpdatedAt tie-break', () => {
  assert.match(patch, /^\+\s+public DateTime LastRefreshAt;$/m);
  assert.match(patch, /^\+\s+existingTask\.LastRefreshAt = DateTime\.Now;$/m);
  assert.equal(/^\+\s+existingTask\.UpdatedAt = DateTime\.Now;/m.test(patch), false);
  assert.match(patch, /\(now - t\.LastRefreshAt\)\.TotalMinutes > 10/);
});

test('UX slice fixes idle threads, dark quick dispatch, panel cleanup, tray icon and port-scoped mutex', () => {
  const added = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'));
  const has = marker => added.some(line => line.includes(marker));
  assert.ok(has('T3PetBridge_SingleInstance_'));
  assert.equal(has('AntigravityPetSingleInstanceMutex'), false);
  assert.ok(has('path == "/t3-threads"'));
  assert.ok(has('_recentT3Threads'));
  assert.ok(has('GetT3DispatchTargets'));
  assert.ok(has('SizeToContent = SizeToContent.Height'));
  assert.ok(has('MinHeight = 220'));
  assert.ok(has("TargetType='ComboBox'"));
  assert.ok(has("TargetType='ComboBoxItem'"));
  assert.ok(has('#18181B'));
  assert.ok(has('targets.IsEnabled = targets.Items.Count > 0'));
  assert.equal(has('Height = 190'), false);
  assert.ok(has('DestroyIcon('));
  assert.ok(has('_trayIconHIcon'));
  assert.ok(has('RefreshTrayIconForCurrentPack'));
  assert.ok(has('if (_trayIcon == null)'));
  assert.ok(has('/api/shutdown'));
  assert.ok(has('ShutdownSettingsPanel();'));
  assert.ok(has('_settingsBrowserProcess'));
  assert.ok(has('window.close()'));
  assert.ok(has('startPanelPetLivenessWatch'));
  assert.equal(has("execFile('gh'"), false);
  assert.equal(has('Wlaeg/antigravity-pet'), false);
  assert.equal(has('Star & Unlock'), false);
  assert.equal(has('ShouldRouteToT3'), false);
});

test('v0.1.2 scale fix is culture-invariant, synchronous before /health, and keeps slider commit lock', () => {
  const added = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n');
  const invariantControl = 'if (double.TryParse(val, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out sc))';
  const invariantConfig = 'if (double.TryParse(data["scale"].ToString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out sc)) ApplyScale(sc, false);';
  assert.ok(added.includes(invariantControl), 'control scale must parse dotted decimals with InvariantCulture');
  assert.ok(added.includes(invariantConfig), 'config scale must parse dotted decimals with InvariantCulture');
  assert.equal(added.includes('if (double.TryParse(val, out sc))'), false);
  assert.equal(added.includes('if (double.TryParse(data["scale"].ToString(), out sc))'), false);
  assert.ok(added.includes('if (action == "scale")'));
  assert.ok(added.includes('if (!_isClosing && !Dispatcher.HasShutdownStarted)'));
  assert.ok(added.includes('Dispatcher.Invoke(() =>'));
  assert.ok(added.includes('ApplyScale(sc, true);'));
  assert.ok(added.includes('RebuildContextMenu();'));
  for (const marker of [
    'var _scaleCommitInFlight = false;',
    'if (!_scaleDragging && !_scaleCommitInFlight) {',
    '_scaleCommitInFlight = true;',
    "setOpt('scale', String(sc)).finally(function () { _scaleCommitInFlight = false; });",
    "setOpt('scale', '1').finally(function () { _scaleCommitInFlight = false; });",
    'onpointercancel="_scaleDragging=false"',
    'onblur="_scaleDragging=false"',
    "return apiCall('/api/apply', { action: action, value: value })"
  ]) {
    assert.ok(added.includes(marker), 'missing scale commit-lock marker: ' + marker);
  }
  assert.ok(patch.includes('\n-</div>\n\n <div class="toast" id="toast">Saved</div>'), 'extra closing div at end of tab markup must be removed');
  if (patchedSources) {
    assert.ok(patchedSources.cs.includes(invariantControl));
    assert.ok(patchedSources.cs.includes(invariantConfig));
    assert.ok(patchedSources.cs.includes('if (!_isClosing && !Dispatcher.HasShutdownStarted)'));
    assert.ok(patchedSources.html.includes('if (!_scaleDragging && !_scaleCommitInFlight) {'));
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(patchedSources.html);
    assert.ok(body, 'patched index.html must have a body');
    const openDivs = (body[1].match(/<div(?:\s|>)/g) || []).length;
    const closeDivs = (body[1].match(/<\/div>/g) || []).length;
    assert.equal(openDivs, closeDivs, 'body <div> open/close must be balanced in patched index.html');
  }
});

test('v0.1.2 dock menu keeps opposite side + Undock and rebuilds when drag changes edge', () => {
  const added = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n');
  assert.ok(added.includes('if (!string.Equals(_dockSide, "left", StringComparison.OrdinalIgnoreCase))'));
  assert.ok(added.includes('if (!string.Equals(_dockSide, "right", StringComparison.OrdinalIgnoreCase))'));
  assert.ok(added.includes('string previousDockSide = _dockSide;'));
  assert.ok(added.includes('if (!string.Equals(previousDockSide, _dockSide, StringComparison.OrdinalIgnoreCase))'));
  if (patchedSources) {
    const menuBody = extractMethodBody(patchedSources.cs, 'private void RebuildContextMenu()');
    const conditions = {
      dockLeft: conditionBefore(menuBody, 'MakeMenuItem(L("menu.dockLeft")'),
      dockRight: conditionBefore(menuBody, 'MakeMenuItem(L("menu.dockRight")'),
      undock: conditionBefore(menuBody, 'MakeMenuItem(L("menu.undock")')
    };
    assert.equal(conditions.dockLeft, '!string.Equals(_dockSide, "left", StringComparison.OrdinalIgnoreCase)');
    assert.equal(conditions.dockRight, '!string.Equals(_dockSide, "right", StringComparison.OrdinalIgnoreCase)');
    assert.equal(conditions.undock, '!string.IsNullOrEmpty(_dockSide)');
    const shownItems = side => {
      const out = [];
      if (side.toLowerCase() !== 'left') out.push('dockLeft');
      if (side.toLowerCase() !== 'right') out.push('dockRight');
      if (side.length > 0) out.push('undock');
      return out;
    };
    assert.deepEqual(shownItems('left'), ['dockRight', 'undock']);
    assert.deepEqual(shownItems('right'), ['dockLeft', 'undock']);
    assert.deepEqual(shownItems(''), ['dockLeft', 'dockRight']);
    assert.ok(!menuBody.includes('else\n            {\n                menu.Items.Add(MakeMenuItem(L("menu.dockLeft")'));
    const snapBody = extractMethodBody(patchedSources.cs, 'private void SnapToScreenEdgeIfNear()');
    assert.ok(snapBody.includes('string previousDockSide = _dockSide;'));
    assert.match(snapBody, /if \(!string\.Equals\(previousDockSide, _dockSide, StringComparison\.OrdinalIgnoreCase\)\)\s*\{\s*RebuildContextMenu\(\);\s*\}/);
  }
});
