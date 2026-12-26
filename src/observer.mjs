import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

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
function rowsFromFile(file) {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
  try {
    db.exec('PRAGMA query_only=ON');
    return readRows(db);
  } finally { db.close(); }
}
export function request(port, route, payload) {
  return new Promise(resolve => {
    const body = payload ? JSON.stringify(payload) : null;
    const r = http.request({
      hostname: '127.0.0.1', port, path: route,
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
      timeout: 1000
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode === 200)); });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end(body ?? undefined);
  });
}
async function main() {
  const file = process.env.T3_STATE_DB || path.join(os.homedir(), '.t3', 'userdata', 'statev2.sqlite');
  const port = Number(process.env.PET_PORT || 47821);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PET_PORT');
  if (process.argv.includes('--check')) {
    const rows = rowsFromFile(file);
    const counts = {};
    for (const row of rows) {
      const state = eventFor(row).state;
      counts[state] = (counts[state] || 0) + 1;
    }
    const healthy = await request(port, '/health');
    console.log(JSON.stringify({ database: 'readable', pet: healthy ? 'reachable' : 'unreachable', states: counts }, null, 2));
    process.exitCode = healthy ? 0 : 1;
    return;
  }
  const seen = new Map();
  let first = true;
  let previousHealth = null;
  let healthFailures = 0;
  let previousRead = null;
  console.log('T3 Pet Bridge | local status only | Ctrl+C to stop');
  while (true) {
    const healthy = await request(port, '/health');
    healthFailures = healthy ? 0 : healthFailures + 1;
    if (process.argv.includes('--exit-with-pet') && healthFailures >= 3) return;
    if (healthy !== previousHealth) {
      console.log(healthy ? 'Pet connected' : 'Waiting for pet');
      previousHealth = healthy;
      if (!healthy) { seen.clear(); first = true; }
    }
    if (healthy) {
      let rows;
      try {
        rows = rowsFromFile(file);
        if (previousRead !== true) console.log('T3 database readable');
        previousRead = true;
      } catch {
        if (previousRead !== false) console.log('T3 database unavailable or incompatible; retrying');
        previousRead = false;
      }
      if (rows) {
        const current = new Set(rows.map(r => r.thread_id));
        for (const row of rows) {
          const event = eventFor(row);
          const old = seen.get(row.thread_id);
          if (old?.run === row.run_id && old?.state === event.state) continue;
          if (first && row.completed_at) { seen.set(row.thread_id, { run: row.run_id, state: event.state }); continue; }
          if (await request(port, '/state', event)) {
            seen.set(row.thread_id, { run: row.run_id, state: event.state });
            console.log(providerName(row.provider) + ': ' + event.state);
          }
        }
        for (const [thread, old] of seen) {
          if (current.has(thread)) continue;
          if (old.state === 'running' || old.state === 'needs_input') {
            if (!await request(port, '/state', { conversationId: 't3:' + thread, state: 'idle', message: '', messageEn: '' })) continue;
          }
          seen.delete(thread);
        }
        first = false;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => { console.error('Bridge could not start. Check Node, T3 and the configured paths.'); process.exitCode = 1; });
}
