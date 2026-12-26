import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readRows, eventFor, providerName } from '../src/observer.mjs';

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
