import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function threadId(value) {
  const id = String(value || '').replace(/^t3:/, '');
  if (!/^(?:mcp:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Unsupported T3 thread ID');
  return id;
}
export function safeResult(mode, text) {
  const j = JSON.parse(text);
  if (mode === '--show') {
    const link = new URL(j.thread?.link);
    if (link.protocol !== 'https:' || link.hostname !== 'app.t3.codes' || !link.pathname.startsWith('/threads/')) throw new Error('Unexpected T3 URL');
    return {link:link.href};
  }
  if (!j.messageId || !['queued','started'].includes(j.delivery)) throw new Error('T3 did not confirm delivery');
  return {delivery:j.delivery};
}
async function invoke(mode, id, message) {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const cli = path.join(os.homedir(), '.t3', 'bin', 't3.cmd');
  if (!fs.existsSync(cli)) throw new Error('T3 CLI not installed; open T3 Code first');
  const verb = mode === '--show' ? 'show' : 'send';
  const suffix = mode === '--show' ? '--json' : '- --json';
  // Only an allowlisted verb and strictly validated UUID enter cmd.exe.
  // The actual user message goes through UTF-8 stdin, never into shell syntax.
  const cmd = '""%T3_PET_CLI%" thread ' + verb + ' ' + id + ' ' + suffix + '"';
  return new Promise((resolve,reject) => {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d','/s','/c',cmd], {
      windowsVerbatimArguments:true, windowsHide:true, shell:false,
      env:{...process.env,T3_PET_CLI:cli}, stdio:['pipe','pipe','pipe']
    });
    let out='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { if(out.length<8_000_000) out+=chunk; });
    child.stderr.resume();
    child.on('error',reject);
    child.on('close',code => {
      if(code!==0) return reject(new Error('T3 CLI request failed'));
      try {resolve(safeResult(mode,out));}catch(e){reject(e);}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(mode==='--send' ? message + '\n' : undefined,'utf8');
  });
}
async function main(){
  const [mode,rawId]=process.argv.slice(2);
  if(!['--show','--send'].includes(mode)) throw new Error('Invalid operation');
  const id=threadId(rawId);
  let body='';
  if(mode==='--send'){
    for await(const chunk of process.stdin){body+=chunk;if(body.length>16000)throw new Error('Message too long');}
    body=body.trim();if(!body)throw new Error('Empty message');
  }
  console.log(JSON.stringify(await invoke(mode,id,body)));
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
