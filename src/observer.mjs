import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const DEFAULT_PORT = 47821;
const active = ['running', 'waiting', 'starting', 'preparing'];
export function readRows(db, since = new Date(Date.now() - 60_000).toISOString()) {
  // A queued follow-up must not hide an already running turn.
  return db.prepare(`
    WITH latest AS (
      SELECT thread_id, MAX(ordinal) AS ordinal
      FROM orchestration_v2_projection_runs
      WHERE status <> 'queued'
      GROUP BY thread_id
    )
    SELECT r.run_id, r.thread_id, r.provider, r.status, r.completed_at,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests q
        WHERE q.thread_id = r.thread_id AND q.status = 'pending') AS pending
    FROM orchestration_v2_projection_runs r
    JOIN latest l ON r.thread_id = l.thread_id AND r.ordinal = l.ordinal
    WHERE (r.completed_at IS NULL AND r.status IN ('running','waiting','starting','preparing'))
       OR r.completed_at >= ?
  `).all(since);
}
export function providerName(provider) {
  return ({ codex: 'Codex', antigravity: 'Gemini', opencode: 'OpenCode' })[provider] ?? 'Agent';
}
export function eventFor(row) {
  const working = !row.completed_at && active.includes(row.status);
  const state = working ? (row.pending || row.status === 'waiting' ? 'needs_input' : 'running')
    : row.status === 'completed' ? 'ready'
    : /cancel|interrupt/i.test(row.status) ? 'idle' : 'blocked';
  const provider = providerName(row.provider);
  const message = {
    running: provider + ' is working',
    needs_input: provider + ' needs your input in T3',
    ready: provider + ' finished',
    blocked: provider + ' stopped with an error',
    idle: ''
  }[state];
  return { conversationId: 't3:' + row.thread_id, title: 'T3 / ' + provider, state,
    message, messageEn: message, toolPhase: state === 'running' ? 'thinking' : '' };
}
function quoteSqlIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}
const THREAD_TABLE_CANDIDATES = [
  'orchestration_v2_projection_threads',
  'orchestration_threads',
  'projection_threads',
  'threads'
];
export function readRecentThreads(db, limit = 15) {
  const lim = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 15;
  let tables;
  try {
    tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map(r => String(r.name || ''));
  } catch { return []; }
  let table = THREAD_TABLE_CANDIDATES.find(name => tables.includes(name));
  if (!table) return [];
  let columns;
  try {
    columns = db.prepare('PRAGMA table_info(' + quoteSqlIdent(table) + ')').all().map(c => String(c.name || ''));
  } catch { return []; }
  const pick = (...names) => names.find(name => columns.includes(name));
  const idCol = pick('thread_id', 'threadId', 'id');
  if (!idCol) return [];
  const titleCol = pick('title', 'name', 'display_name', 'displayName', 'thread_title');
  const providerCol = pick('provider', 'provider_id', 'providerId', 'agent');
  const statusCol = pick('status', 'state');
  const updatedCol = pick('updated_at', 'updatedAt', 'last_activity_at', 'lastActivityAt', 'created_at');
  const archivedAt = pick('archived_at', 'archivedAt');
  const archivedBool = pick('archived', 'is_archived', 'isArchived');
  const deletedAt = pick('deleted_at', 'deletedAt');
  const select = [
    quoteSqlIdent(idCol) + ' AS thread_id',
    (titleCol ? quoteSqlIdent(titleCol) : 'NULL') + ' AS title',
    (providerCol ? quoteSqlIdent(providerCol) : 'NULL') + ' AS provider',
    (statusCol ? quoteSqlIdent(statusCol) : 'NULL') + ' AS status',
    (updatedCol ? quoteSqlIdent(updatedCol) : 'NULL') + ' AS updated_at'
  ].join(', ');
  const where = [];
  if (archivedAt) where.push('(' + quoteSqlIdent(archivedAt) + ' IS NULL OR ' + quoteSqlIdent(archivedAt) + " = '' OR " + quoteSqlIdent(archivedAt) + ' = 0)');
  if (archivedBool) where.push('COALESCE(' + quoteSqlIdent(archivedBool) + ', 0) = 0');
  if (deletedAt) where.push('(' + quoteSqlIdent(deletedAt) + ' IS NULL OR ' + quoteSqlIdent(deletedAt) + " = '' OR " + quoteSqlIdent(deletedAt) + ' = 0)');
  const order = updatedCol ? ' ORDER BY ' + quoteSqlIdent(updatedCol) + ' DESC' : '';
  const sql = 'SELECT ' + select + ' FROM ' + quoteSqlIdent(table) +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') + order + ' LIMIT ?';
  let rows;
  try { rows = db.prepare(sql).all(lim); } catch { return []; }
  return rows.map(row => {
    const threadId = String(row.thread_id ?? '').trim();
    return {
      id: 't3:' + threadId,
      title: String(row.title ?? '').trim().slice(0, 200),
      provider: String(row.provider ?? '').trim().toLowerCase().slice(0, 40),
      status: String(row.status ?? '').trim().toLowerCase().slice(0, 40),
      updatedAt: row.updated_at == null ? '' : String(row.updated_at)
    };
  }).filter(item => item.id.length > 3);
}
function stateFromFile(file) {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
  try {
    db.exec('PRAGMA query_only=ON');
    return { rows: readRows(db), threads: readRecentThreads(db) };
  } finally { db.close(); }
}
function rowsFromFile(file) {
  return stateFromFile(file).rows;
}
export async function syncThreadsOnce({
  threads,
  lastSignature = null,
  send
}) {
  const list = Array.isArray(threads) ? threads : [];
  const signature = JSON.stringify(list);
  if (signature === lastSignature) return { signature: lastSignature, sent: false };
  const ok = await send('/t3-threads', { threads: list });
  return { signature: ok ? signature : lastSignature, sent: Boolean(ok) };
}
export const DEFAULT_REFRESH_MS = 4 * 60 * 1000;

export async function syncOnce({
  rows,
  seen,
  first = false,
  now = Date.now(),
  refreshMs = DEFAULT_REFRESH_MS,
  send
}) {
  const current = new Set(rows.map(r => r.thread_id));
  const sent = [];
  for (const row of rows) {
    const event = eventFor(row);
    const old = seen.get(row.thread_id);
    if (old?.run === row.run_id && old?.state === event.state) {
      if (event.state === 'running' && refreshMs > 0 && now - (old.lastSentAt ?? 0) >= refreshMs) {
        const refreshEvent = { ...event, refresh: true };
        if (await send('/state', refreshEvent)) {
          seen.set(row.thread_id, { run: row.run_id, state: event.state, lastSentAt: now });
          sent.push({ row, event: refreshEvent });
        }
      }
      continue;
    }
    if (first && row.completed_at) {
      seen.set(row.thread_id, { run: row.run_id, state: event.state, lastSentAt: now });
      continue;
    }
    if (await send('/state', event)) {
      seen.set(row.thread_id, { run: row.run_id, state: event.state, lastSentAt: now });
      sent.push({ row, event });
    }
  }
  for (const [thread, old] of seen) {
    if (current.has(thread)) continue;
    if (old.state === 'running' || old.state === 'needs_input' || old.state === 'blocked') {
      const idleEvent = { conversationId: 't3:' + thread, state: 'idle', message: '', messageEn: '' };
      if (!await send('/state', idleEvent)) continue;
      sent.push({ row: null, event: idleEvent });
    }
    seen.delete(thread);
  }
  return sent;
}

export function httpRequest(port, route, payload, { timeout = 1000 } = {}) {
  return new Promise(resolve => {
    const body = payload ? JSON.stringify(payload) : null;
    let settled = false;
    const done = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let r;
    try {
      r = http.request({
        hostname: '127.0.0.1', port, path: route,
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
        timeout
      }, res => {
        res.setEncoding('utf8');
        let text = '';
        res.on('data', chunk => {
          if (text.length < 8_000_000) text += chunk;
        });
        res.on('end', () => done({
          ok: res.statusCode === 200,
          statusCode: res.statusCode ?? null,
          body: text,
          received: true
        }));
        res.on('error', err => done({
          ok: false, statusCode: null, body: '', received: false, error: err?.code || 'response_error'
        }));
      });
    } catch (err) {
      done({ ok: false, statusCode: null, body: '', received: false, error: err?.code || 'request_error' });
      return;
    }
    r.on('error', err => done({
      ok: false, statusCode: null, body: '', received: false, error: err?.code || 'error'
    }));
    r.on('timeout', () => {
      r.destroy();
      done({ ok: false, statusCode: null, body: '', received: false, error: 'timeout' });
    });
    r.end(body ?? undefined);
  });
}
export async function request(port, route, payload) {
  return (await httpRequest(port, route, payload)).ok;
}

export async function readHealth(port, requestImpl = httpRequest) {
  const res = await requestImpl(port, '/health');
  const reachable = Boolean(res?.received);
  if (!res?.ok) return { reachable, healthy: false, data: null, statusCode: res?.statusCode ?? null };
  try {
    const data = JSON.parse(res.body);
    const healthy = Boolean(data && data.ok === true && data.running === true);
    return { reachable: true, healthy, data, statusCode: res.statusCode };
  } catch {
    return { reachable: true, healthy: false, data: null, statusCode: res.statusCode };
  }
}

export function healthMatches(health, expected = {}) {
  if (!health || typeof health !== 'object') return false;
  if (health.ok !== true || health.running !== true) return false;
  if (expected.instance !== undefined && health.instance !== expected.instance) return false;
  if (expected.pid !== undefined && Number(health.pid) !== Number(expected.pid)) return false;
  if (expected.port !== undefined && Number(health.port) !== Number(expected.port)) return false;
  return true;
}

export function isProcessAlive(pid, killImpl = process.kill) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    killImpl(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function parseObserverArgs(argv = [], env = process.env) {
  let port = Number(env.PET_PORT || DEFAULT_PORT);
  let instance = '';
  let pid = 0;
  const check = argv.includes('--check');
  const exitWithPet = argv.includes('--exit-with-pet');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && i + 1 < argv.length) port = Number(argv[++i]);
    else if (argv[i] === '--instance' && i + 1 < argv.length) instance = String(argv[++i]);
    else if (argv[i] === '--pid' && i + 1 < argv.length) pid = Number(argv[++i]);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PET_PORT');
  if (instance && (!Number.isInteger(pid) || pid < 1)) throw new Error('Invalid observer pid');
  if (pid && !instance) throw new Error('Missing observer instance');
  return { check, exitWithPet, port, instance, pid, bound: Boolean(instance) };
}

export function observerLeaseAddress(port) {
  if (process.platform === 'win32') return `\\\\.\\pipe\\t3-pet-bridge-observer-${port}`;
  return `\0t3-pet-bridge-observer-${port}`;
}

export async function acquireObserverLease(port, {
  retryMs = 5000,
  retryIntervalMs = 100,
  createServer = net.createServer
} = {}) {
  const address = observerLeaseAddress(port);
  const deadline = Date.now() + retryMs;
  while (true) {
    const server = createServer(socket => { try { socket.destroy(); } catch {} });
    try {
      await new Promise((resolve, reject) => {
        const onError = err => { server.removeListener('listening', onListening); reject(err); };
        const onListening = () => { server.removeListener('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(address);
      });
      server.on('error', () => {});
      return {
        address,
        close: () => new Promise(resolve => {
          try { server.close(() => resolve()); } catch { resolve(); }
        })
      };
    } catch (err) {
      try { server.close(); } catch {}
      if (err?.code !== 'EADDRINUSE' || Date.now() >= deadline) return null;
      await new Promise(resolve => setTimeout(resolve, retryIntervalMs));
    }
  }
}

async function main() {
  const file = process.env.T3_STATE_DB || path.join(os.homedir(), '.t3', 'userdata', 'statev2.sqlite');
  const options = parseObserverArgs(process.argv.slice(2), process.env);
  const { port, bound, instance, pid, check, exitWithPet } = options;
  const expected = bound ? { instance, pid, port } : {};
  const validProbe = probe => probe.healthy && healthMatches(probe.data, expected);
  const healthTimeoutRaw = Number(process.env.T3_PET_HEALTH_TIMEOUT_MS || 1000);
  const healthTimeoutMs = Number.isFinite(healthTimeoutRaw) && healthTimeoutRaw > 0 ? healthTimeoutRaw : 1000;
  const healthRequest = (p, route) => httpRequest(p, route, null, { timeout: healthTimeoutMs });
  if (check) {
    const rows = rowsFromFile(file);
    const counts = {};
    for (const row of rows) {
      const state = eventFor(row).state;
      counts[state] = (counts[state] || 0) + 1;
    }
    const probe = await readHealth(port, healthRequest);
    const healthy = validProbe(probe) && (!bound || isProcessAlive(pid));
    console.log(JSON.stringify({ database: 'readable', pet: healthy ? 'reachable' : 'unreachable', states: counts }, null, 2));
    process.exitCode = healthy ? 0 : 1;
    return;
  }
  const lease = await acquireObserverLease(port);
  if (!lease) {
    console.error('Another T3 Pet Bridge observer is already running for this port.');
    process.exitCode = 1;
    return;
  }
  try {
    const seen = new Map();
    let first = true;
    let threadsSignature = null;
    let previousHealth = null;
    let healthFailures = 0;
    let previousRead = null;
    console.log('T3 Pet Bridge | local status only | Ctrl+C to stop');
    while (true) {
      const probe = await readHealth(port, healthRequest);
      const alive = !bound || isProcessAlive(pid);
      const matchingHealth = probe.healthy && healthMatches(probe.data, expected);
      const valid = matchingHealth && alive;
      const definitelyGone = bound && (
        !alive ||
        (probe.reachable && !matchingHealth)
      );
      healthFailures = valid ? 0 : healthFailures + 1;
      if (bound) {
        if (definitelyGone) return;
      } else if (exitWithPet && healthFailures >= 3) {
        return;
      }
      if (valid !== previousHealth) {
        console.log(valid ? 'Pet connected' : 'Waiting for pet');
        previousHealth = valid;
        if (!valid) { seen.clear(); first = true; threadsSignature = null; }
      }
      if (valid) {
        let snapshot;
        try {
          snapshot = stateFromFile(file);
          if (previousRead !== true) console.log('T3 database readable');
          previousRead = true;
        } catch {
          if (previousRead !== false) console.log('T3 database unavailable or incompatible; retrying');
          previousRead = false;
          threadsSignature = null;
        }
        if (snapshot) {
          const sent = await syncOnce({
            rows: snapshot.rows,
            seen,
            first,
            now: Date.now(),
            send: (route, payload) => request(port, route, payload)
          });
          for (const item of sent) {
            if (item.row && !item.event.refresh) {
              console.log(providerName(item.row.provider) + ': ' + item.event.state);
            }
          }
          const threadSync = await syncThreadsOnce({
            threads: snapshot.threads,
            lastSignature: threadsSignature,
            send: (route, payload) => request(port, route, payload)
          });
          threadsSignature = threadSync.signature;
          first = false;
        }
      }
      let delayMs = 1000;
      if (bound && !valid) {
        const exponent = Math.min(Math.max(healthFailures - 1, 0), 4);
        delayMs = Math.min(2000, 200 * Math.pow(2, exponent));
      }
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  } finally {
    await lease.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => { console.error('Bridge could not start. Check Node, T3 and the configured paths.'); process.exitCode = 1; });
}
