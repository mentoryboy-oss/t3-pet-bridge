import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {request} from './observer.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtime=path.join(root,'runtime');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function start(){
  if(await request(47821,'/health'))throw new Error('A pet is already running. Quit it first; only one overlay can use the local port.');
  const env={...process.env,PATH:runtime+';'+(process.env.PATH||'')};
  const pet=spawn(path.join(root,'app','AntigravityPet.exe'),[],{cwd:root,env,detached:true,stdio:'ignore',windowsHide:false});
  pet.on('error',()=>{});
  pet.unref();
  for(let i=0;i<30;i++){
    if(await request(47821,'/health')){
      const observer=spawn(process.execPath,[path.join(root,'src','observer.mjs'),'--exit-with-pet'],{cwd:root,env,detached:true,stdio:'ignore',windowsHide:true});
      observer.unref();
      console.log('T3 Pet started.');
      return;
    }
    await pause(350);
  }
  throw new Error('Pet did not start. Check Windows dialog or .NET Framework installation.');
}
start().catch(e=>{console.error(e.message);process.exitCode=1;});
