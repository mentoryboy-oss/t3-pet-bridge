import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readHealth, healthMatches, isProcessAlive, httpRequest} from './observer.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pause = ms => new Promise(r => setTimeout(r, ms));

export function parsePetPort(env = process.env) {
  const port = Number(env.PET_PORT || 47821);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PET_PORT');
  return port;
}

export function verifyPetHealth(probe, expected, aliveCheck = isProcessAlive) {
  return Boolean(
    probe?.healthy &&
    healthMatches(probe.data, expected) &&
    aliveCheck(expected.pid)
  );
}

export async function startBridge({
  appRoot = root,
  env = process.env,
  spawnProcess = spawn,
  pauseFn = pause,
  attempts = 30,
  delayMs = 350,
  instanceId = randomUUID(),
  port = parsePetPort(env),
  probePort = async p => readHealth(p),
  aliveCheck = isProcessAlive
} = {}) {
  const existing = await probePort(port);
  if (existing.reachable) {
    if (existing.healthy) {
      const shown = await httpRequest(port, '/control', {action: 'show'});
      if (!shown.ok) throw new Error('A pet is already running on port ' + port + ', but could not be brought to front. Quit it first.');
      return {port, alreadyRunning: true, broughtToFront: true};
    }
    throw new Error('Local port ' + port + ' is already in use by another process. Quit it first; only one overlay can use the local port.');
  }
  const runtime = path.join(appRoot, 'runtime');
  const childEnv = {...env, PATH: runtime + ';' + (env.PATH || '')};
  const pet = spawnProcess(path.join(appRoot, 'app', 'AntigravityPet.exe'), [
    '--port', String(port),
    '--instance', instanceId
  ], {cwd: appRoot, env: childEnv, detached: true, stdio: 'ignore', windowsHide: false});
  let exited = false;
  let spawnError = null;
  pet.on('error', err => { spawnError = err; exited = true; });
  pet.on('exit', () => { exited = true; });
  const expected = {instance: instanceId, pid: pet.pid, port};
  let ready = false;
  for (let i = 0; i < attempts; i++) {
    if (exited || spawnError) break;
    if (verifyPetHealth(await probePort(port), expected, aliveCheck)) {
      ready = true;
      break;
    }
    await pauseFn(delayMs);
  }
  if (!ready) {
    if (!exited) {
      try { pet.kill(); } catch {}
    }
    throw new Error('Pet did not start. Check Windows dialog or .NET Framework installation.');
  }
  pet.unref();
  const observer = spawnProcess(process.execPath, [
    path.join(appRoot, 'src', 'observer.mjs'),
    '--port', String(port),
    '--instance', instanceId,
    '--pid', String(pet.pid),
    '--exit-with-pet'
  ], {cwd: appRoot, env: childEnv, detached: true, stdio: 'ignore', windowsHide: true});
  observer.on('error', () => {});
  observer.unref();
  return {port, instanceId, petPid: pet.pid, pet, observer};
}

async function main() {
  const started = await startBridge();
  if (started.alreadyRunning) {
    console.log('T3 Pet Bridge is already running; brought existing pet to front.');
    return started;
  }
  console.log('T3 Pet started.');
  return started;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
