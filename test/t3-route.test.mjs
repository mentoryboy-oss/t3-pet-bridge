import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../src/T3Route.cs', import.meta.url));
const csc = path.join(process.env.windir || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-111111111111';
const C = 'aaaaaaaa-aaaa-aaaa-aaaa-bbbbbbbbcccc';

const driverSource = `using System;
using System.Text;
using AntigravityPet;
class Driver {
  static string Show(string value) {
    if (value == null) return "<null>";
    return value.Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ");
  }
  static int Main() {
    Console.InputEncoding = new UTF8Encoding(false);
    Console.OutputEncoding = new UTF8Encoding(false);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (line.Length == 0) continue;
      string[] p = line.Split('\\t');
      switch (p[0]) {
        case "isT3": Console.WriteLine(T3Route.IsT3Conversation(p.Length > 1 ? p[1] : "") ? "1" : "0"); break;
        case "thread": Console.WriteLine(Show(T3Route.T3ThreadId(p.Length > 1 ? p[1] : ""))); break;
        case "resolve": Console.WriteLine(Show(T3Route.ResolveOpenTarget(p.Length > 1 ? p[1] : "", p.Length > 2 ? p[2] : ""))); break;
        case "classify": Console.WriteLine(Show(T3Route.ClassifyOpenTarget(p.Length > 1 ? p[1] : "", p.Length > 2 ? p[2] : ""))); break;
        case "dismiss": Console.WriteLine(T3Route.ShouldDismissReminderOnClick(p.Length > 1 ? p[1] : "") ? "1" : "0"); break;
        case "current": Console.WriteLine(Show(T3Route.GetCurrentT3ConversationId(p.Length > 1 ? p[1] : "", p.Length > 2 ? p[2] : ""))); break;
        case "label": Console.WriteLine(Show(T3Route.GetQuickDispatchLabel(p.Length > 1 ? p[1] : "", p.Length > 2 ? p[2] : ""))); break;
        case "unique": {
          int n = (p.Length - 1) / 2;
          string[] titles = new string[n];
          string[] ids = new string[n];
          for (int i = 0; i < n; i++) {
            titles[i] = p[1 + 2 * i];
            ids[i] = p[2 + 2 * i];
          }
          Console.WriteLine(string.Join("\\t", T3Route.BuildUniqueLabels(titles, ids)));
          break;
        }
      }
    }
    return 0;
  }
}`;

test('T3 route rules match overlay decisions', { skip: process.platform !== 'win32' || !fs.existsSync(csc) }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-pet-route-'));
  const driver = path.join(dir, 'driver.cs');
  const exe = path.join(dir, 'driver.exe');
  fs.writeFileSync(driver, driverSource);
  try {
    const build = spawnSync(csc, ['/nologo', '/target:exe', '/out:' + exe, helper, driver], {
      encoding: 'utf8', timeout: 30000, windowsHide: true
    });
    assert.equal(build.status, 0, build.stdout + build.stderr);

    const run = (lines) => {
      const r = spawnSync(exe, [], { input: lines.join('\r\n') + '\r\n', encoding: 'utf8', timeout: 15000, windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      const out = r.stdout.replace(/\r/g, '').split('\n');
      if (out.length && out[out.length - 1] === '') out.pop();
      return out;
    };

    await t.test('accepts only T3 UUID and T3 MCP UUID IDs', () => {
      const out = run([
        'isT3\tt3:' + A,
        'isT3\tt3:mcp:' + B,
        'isT3\tT3:MCP:' + A.toUpperCase(),
        'isT3\t' + A,
        'isT3\tt3:not-a-uuid',
        'isT3\tt3:' + A + ' & echo x',
        'isT3\t t3:' + A + ' '
      ]);
      assert.deepEqual(out, ['1', '1', '1', '0', '0', '0', '1']);
    });

    await t.test('canonicalizes only validated T3 thread IDs for dispatch', () => {
      const out = run([
        'thread\tt3:' + A,
        'thread\tt3:MCP:' + B.toUpperCase(),
        'thread\tt3:mcp:' + A,
        'thread\t' + A,
        'thread\tt3:bad'
      ]);
      assert.deepEqual(out, [A, 'mcp:' + B, 'mcp:' + A, '<null>', '<null>']);
    });

    await t.test('resolves preview and empty targets before choosing T3 or upstream Antigravity', () => {
      const out = run([
        'resolve\tt3:' + A + '\t' + C,
        'resolve\t\tt3:' + B,
        'resolve\tpreview\tt3:' + A,
        'resolve\tpreview\tlegacy-antigravity-chat',
        'resolve\tlegacy-antigravity-chat\tt3:' + A,
        'resolve\t t3:' + A + ' \t'
      ]);
      assert.deepEqual(out, [
        't3:' + A,
        't3:' + B,
        't3:' + A,
        'legacy-antigravity-chat',
        'legacy-antigravity-chat',
        't3:' + A
      ]);
    });

    await t.test('routes exact T3 branches to T3, rejects malformed/service T3 IDs, and preserves Antigravity', () => {
      const out = run([
        'classify\tt3:' + A + '\t',
        'classify\tt3:mcp:' + B + '\tother-chat',
        'classify\t\tt3:' + B,
        'classify\tpreview\tt3:' + A,
        'classify\tt3-dispatch\tt3:' + A,
        'classify\tt3-dispatch\tlegacy-antigravity-chat',
        'classify\tt3:bad\tt3:' + A,
        'classify\tt3:' + A + '-suffix\t',
        'classify\tt3:mcp:not-a-uuid\t',
        'classify\tt3:\t',
        'classify\tpreview\tt3-dispatch',
        'classify\t' + C + '\t',
        'classify\tpreview\t' + C,
        'classify\tdefault\tt3:' + A,
        'classify\tlegacy-antigravity-chat\tt3:' + A
      ]);
      assert.deepEqual(out, [
        't3', 't3', 't3', 't3',
        'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore',
        'antigravity', 'antigravity', 'antigravity', 'antigravity'
      ]);
    });

    await t.test('bubble/card click dismisses only Ready/Blocked and never clears NeedsInput', () => {
      const out = run([
        'dismiss\tready',
        'dismiss\tblocked',
        'dismiss\tneeds_input',
        'dismiss\trunning',
        'dismiss\tbackground_running',
        'dismiss\tidle',
        'dismiss\t'
      ]);
      assert.deepEqual(out, ['1', '1', '0', '0', '0', '0', '0']);
    });

    await t.test('upstream patch never creates fake t3-dispatch task and uses T3Route classifiers', () => {
      const patchPath = fileURLToPath(new URL('../patches/upstream-t3.patch', import.meta.url));
      const patch = fs.readFileSync(patchPath, 'utf8');
      const helperSource = fs.readFileSync(helper, 'utf8');
      assert.equal(patch.includes('ReportTaskState("t3-dispatch"'), false);
      assert.equal(patch.includes('ShouldRouteToT3'), false);
      assert.equal(helperSource.includes('ShouldRouteToT3'), false);
      for (const used of [
        'T3Route.IsT3Conversation(', 'T3Route.T3ThreadId(', 'T3Route.ResolveOpenTarget(',
        'T3Route.ClassifyOpenTarget(', 'T3Route.ShouldDismissReminderOnClick(',
        'T3Route.GetCurrentT3ConversationId(', 'T3Route.BuildUniqueLabels('
      ]) {
        assert.ok(patch.includes(used), 'WPF must use ' + used);
      }
      assert.ok(patch.includes('T3Route.ClassifyOpenTarget('));
      assert.ok(patch.includes('T3Route.ShouldDismissReminderOnClick('));
    });

    await t.test('selects the current T3 chat for tray Open current T3 chat', () => {
      const out = run([
        'current\tt3:' + A + '\tt3:' + B,
        'current\tlegacy-antigravity-chat\tt3:' + B,
        'current\tpreview\tdefault',
        'current\tt3:mcp:' + B + '\tt3:' + A,
        'current\tt3:bad\tt3:mcp:' + C
      ]);
      assert.deepEqual(out, ['t3:' + A, 't3:' + B, '<null>', 't3:mcp:' + B, 't3:mcp:' + C]);
    });

    await t.test('Quick Dispatch labels uniquely identify chats and the selected target', () => {
      const out = run([
        'label\tT3 / OpenCode\tt3:mcp:' + A,
        'label\tT3 / Codex\tt3:' + A,
        'unique\tT3 / OpenCode\tt3:' + A + '\tT3 / OpenCode\tt3:' + B,
        'unique\tT3 / Gemini\tt3:' + A + '\tT3 / Gemini\tt3:mcp:' + A,
        'unique\tT3 / Gemini\tt3:' + A + '\tT3 / Gemini\tt3:' + A + '\tT3 / Gemini\tt3:' + A
      ]);
      assert.equal(out[0], 'T3 / OpenCode · mcp:11111111');
      assert.equal(out[1], 'T3 / Codex · 11111111');
      const sameTail = out[2].split('\t');
      assert.equal(sameTail.length, 2);
      assert.notEqual(sameTail[0], sameTail[1]);
      assert.equal(sameTail[0], 'T3 / OpenCode · 11111111');
      assert.ok(sameTail[1].includes('t3:' + B));
      const mcpAndDirect = out[3].split('\t');
      assert.deepEqual(mcpAndDirect, ['T3 / Gemini · 11111111', 'T3 / Gemini · mcp:11111111']);
      const duplicates = out[4].split('\t');
      assert.equal(new Set(duplicates).size, 3);
      assert.ok(duplicates[1].includes('t3:' + A));
      assert.ok(duplicates[2].endsWith('(2)'));
    });
  } finally {
    for (const file of [exe, driver]) {
      try { fs.unlinkSync(file); } catch {}
    }
    try { fs.rmdirSync(dir); } catch {}
  }
});

test('InvariantCulture parses dotted scale "1.35" on ru-RU Windows while legacy default parse fails', { skip: process.platform !== 'win32' || !fs.existsSync(csc) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-pet-culture-'));
  const driver = path.join(dir, 'culture-driver.cs');
  const exe = path.join(dir, 'culture-driver.exe');
  fs.writeFileSync(driver, `using System;
using System.Globalization;
class CultureDriver {
  static int Main() {
    CultureInfo.CurrentCulture = new CultureInfo("ru-RU");
    double legacy;
    bool legacyOk = double.TryParse("1.35", out legacy);
    double sc;
    bool invariantOk = double.TryParse("1.35", NumberStyles.Float, CultureInfo.InvariantCulture, out sc);
    Console.WriteLine(legacyOk ? "legacy=1" : "legacy=0");
    Console.WriteLine(invariantOk ? "invariant=1" : "invariant=0");
    Console.WriteLine(sc.ToString("0.00", CultureInfo.InvariantCulture));
    return invariantOk && Math.Abs(sc - 1.35) < 1e-9 ? 0 : 1;
  }
}`);
  try {
    const build = spawnSync(csc, ['/nologo', '/target:exe', '/out:' + exe, driver], {
      encoding: 'utf8', timeout: 30000, windowsHide: true
    });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const run = spawnSync(exe, [], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    assert.deepEqual(run.stdout.replace(/\r/g, '').trim().split('\n'), ['legacy=0', 'invariant=1', '1.35']);
  } finally {
    for (const file of [exe, driver]) {
      try { fs.unlinkSync(file); } catch {}
    }
    try { fs.rmdirSync(dir); } catch {}
  }
});
