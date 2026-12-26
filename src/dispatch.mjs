import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULT_TIMEOUT_MS = 25000;
export const DEFAULT_MAX_OUTPUT_BYTES = 8_000_000;

export function threadId(value) {
  const id = String(value || '').replace(/^t3:/i, '');
  if (!/^(?:mcp:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Unsupported T3 thread ID');
  return id;
}
function canonicalId(value) {
  try { return threadId(value).toLowerCase(); }
  catch { return null; }
}
function verifyLink(link, expectedId) {
  if (link.protocol !== 'https:' || link.hostname !== 'app.t3.codes' ||
      (link.port && link.port !== '443') || link.username || link.password ||
      !link.pathname.startsWith('/threads/')) throw new Error('Unexpected T3 URL');
  if (expectedId) {
    const rest = decodeURIComponent(link.pathname).slice('/threads/'.length);
    const first = rest.split('/')[0] || '';
    const candidate = canonicalId(first);
    if (!candidate || candidate !== expectedId) throw new Error('T3 link thread ID mismatch');
    const restIds = rest.match(/(?:mcp:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
    for (const raw of restIds) {
      if (canonicalId(raw) !== expectedId) throw new Error('T3 link thread ID mismatch');
    }
  }
  return link;
}
export function safeResult(mode, text, expectedThreadId = null) {
  const j = JSON.parse(text);
  if (!j || typeof j !== 'object') throw new Error('Unexpected T3 CLI response');
  const expected = expectedThreadId ? canonicalId(expectedThreadId) : null;
  if (expectedThreadId && !expected) throw new Error('Unsupported T3 thread ID');
  const thread = j.thread && typeof j.thread === 'object' ? j.thread : null;
  if (thread && thread.id !== undefined && thread.id !== null && String(thread.id).trim() !== '') {
    const actual = canonicalId(thread.id);
    if (!actual || (expected && actual !== expected)) throw new Error('T3 thread ID mismatch');
  }
  const link = thread && thread.link ? verifyLink(new URL(thread.link), expected) : null;
  if (mode === '--show') {
    if (!link) throw new Error('Unexpected T3 URL');
    return { link: link.href };
  }
  if (!j.messageId || !['queued', 'started'].includes(j.delivery)) throw new Error('T3 did not confirm delivery');
  return { delivery: j.delivery };
}
export function killChildTree(child, options = {}) {
  if (!child) return;
  const platform = options.platform || process.platform;
  const runSync = options.spawnSyncImpl || spawnSync;
  try { child.stdin.destroy(); } catch {}
  if (platform === 'win32' && child.pid) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    try {
      const result = runSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore', timeout: 5000
      });
      if (result && !result.error && result.status === 0) return;
    } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}
export async function invoke(mode, id, message, options = {}) {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const canonical = threadId(id);
  const timeoutMs = Number(options.timeoutMs ?? process.env.T3_PET_DISPATCH_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const maxOutputBytes = Number(options.maxOutputBytes ?? process.env.T3_PET_DISPATCH_MAX_OUTPUT_BYTES ?? DEFAULT_MAX_OUTPUT_BYTES);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid T3 CLI timeout');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes <= 0) throw new Error('Invalid T3 CLI output limit');
  const cli = options.cliPath || path.join(os.homedir(), '.t3', 'bin', 't3.cmd');
  if (!fs.existsSync(cli)) throw new Error('T3 CLI not installed; open T3 Code first');
  const verb = mode === '--show' ? 'show' : 'send';
  const suffix = mode === '--show' ? '--json' : '- --json';
  // Only an allowlisted verb and strictly validated UUID enter cmd.exe.
  // The actual user message goes through UTF-8 stdin, never into shell syntax.
  const cmd = '""%T3_PET_CLI%" thread ' + verb + ' ' + canonical + ' ' + suffix + '"';
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd], {
        windowsVerbatimArguments: true, windowsHide: true, shell: false,
        env: { ...process.env, T3_PET_CLI: cli }, stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      reject(err);
      return;
    }
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    let timer = null;
    const finishError = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChildTree(child);
      reject(err);
    };
    timer = setTimeout(() => finishError(new Error('T3 CLI request timed out')), timeoutMs);
    child.stdout.on('data', chunk => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxOutputBytes) {
        finishError(new Error('T3 CLI response too large'));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.resume();
    child.on('error', err => finishError(err));
    child.on('close', code => {
      if (settled) return;
      if (code !== 0) return finishError(new Error('T3 CLI request failed'));
      try {
        const output = Buffer.concat(chunks).toString('utf8');
        const result = safeResult(mode, output, canonical);
        settled = true;
        clearTimeout(timer);
        resolve(result);
      } catch (err) {
        finishError(err);
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(mode === '--send' ? message + '\n' : undefined, 'utf8');
  });
}
async function main() {
  const [mode, rawId] = process.argv.slice(2);
  if (!['--show', '--send'].includes(mode)) throw new Error('Invalid operation');
  const id = threadId(rawId);
  let body = '';
  if (mode === '--send') {
    for await (const chunk of process.stdin) {
      body += chunk;
      if (body.length > 16000) throw new Error('Message too long');
    }
    body = body.trim();
    if (!body) throw new Error('Empty message');
  }
  console.log(JSON.stringify(await invoke(mode, id, body)));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
