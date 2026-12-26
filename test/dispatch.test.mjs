import test from 'node:test';
import assert from 'node:assert/strict';
import { threadId, safeResult } from '../src/dispatch.mjs';
test('valid UUID and MCP thread ID',()=>{const id='12345678-1234-1234-1234-123456789abc';assert.equal(threadId('t3:mcp:'+id),'mcp:'+id);assert.equal(threadId(id),id);});
test('reject invalid thread IDs and shell characters',()=>{for(const id of ['&whoami','x %PATH%','foo','12345678-1234-1234-1234-123456789abc & echo x'])assert.throws(()=>threadId(id));});
test('show returns only a verified T3 link',()=>{assert.deepEqual(safeResult('--show',JSON.stringify({thread:{link:'https://app.t3.codes/threads/a/b',private:'secret'},messages:['private']})),{link:'https://app.t3.codes/threads/a/b'});assert.deepEqual(safeResult('--show',JSON.stringify({thread:{link:'https://app.t3.codes:443/threads/a/b'}})),{link:'https://app.t3.codes/threads/a/b'});for(const bad of ['https://evil.example/threads/a/b','https://user@app.t3.codes/threads/a/b','https://app.t3.codes:444/threads/a/b','http://app.t3.codes/threads/a/b','https://app.t3.codes/other/a/b'])assert.throws(()=>safeResult('--show',JSON.stringify({thread:{link:bad}})));});
test('queued delivery is distinct from started',()=>{assert.deepEqual(safeResult('--send',JSON.stringify({messageId:'synthetic',delivery:'queued'})),{delivery:'queued'});assert.throws(()=>safeResult('--send','{"delivery":"queued"}'));});

test('Windows native wrapper preserves UTF-8 prompt as stdin, not shell syntax', {skip:process.platform!=='win32'}, async()=>{
  const {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,rmdirSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const root=mkdtempSync(join(tmpdir(),'t3-pet fixture-'));
  const bin=join(root,'.t3','bin');
  mkdirSync(bin,{recursive:true});
  const message='Проверка & | < > %PATH% "quoted"';
  const id='12345678-1234-1234-1234-123456789abc';
  try {
    writeFileSync(join(bin,'t3.cmd'),'@echo off\r\n"%T3_TEST_NODE%" "%~dp0fake.mjs" %*\r\n');
    writeFileSync(join(bin,'fake.mjs'),`let body=''; for await(const c of process.stdin)body+=c;
      if(body.trim()!==${JSON.stringify(message)} || process.argv.slice(2).join(' ')!==${JSON.stringify('thread send '+id+' - --json')})process.exit(2);
      console.log(JSON.stringify({messageId:'synthetic',delivery:'queued'}));`);
    const r=spawnSync(process.execPath,['src/dispatch.mjs','--send',id],{
      env:{...process.env,USERPROFILE:root,T3_TEST_NODE:process.execPath},
      input:message,encoding:'utf8',timeout:10000,windowsHide:true
    });
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(JSON.parse(r.stdout),{delivery:'queued'});
  } finally {
    for(const name of ['t3.cmd','fake.mjs'])try{unlinkSync(join(bin,name));}catch{}
    for(const dir of [bin,join(root,'.t3'),root])try{rmdirSync(dir);}catch{}
  }
});
