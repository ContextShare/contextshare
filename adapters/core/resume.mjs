#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { lookup, resumeRemote } from './pcp-client.mjs';

export function nativeCommand(key, deviceId) {
  const [device, kind, id, ...extra] = key.split(':');
  if (!deviceId || device !== deviceId) throw Error('Native resume must run on the origin device; use SSH to that device or request a transcript handoff');
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!extra.length && uuid.test(id) && ['claude','codex'].includes(kind)) return [kind, kind === 'claude' ? '--resume' : 'resume', id];
  if (!extra.length && kind === 'opencode' && /^ses_[a-zA-Z0-9]+$/.test(id)) return ['opencode','--session',id];
  throw Error('Unsupported provider or native session ID');
}
async function main() {
  const {values:v} = parseArgs({options:{key:{type:'string'}, native:{type:'boolean'}, config:{type:'string'}, help:{type:'boolean'}}});
  if (v.help) { console.log('pcp-resume --key ORIGIN:PROVIDER:ID [--native] [--config FILE]'); return; }
  if (!v.key) throw Error('Specify --key. See --help for usage.');
  const file = v.config || join(homedir(),'.config/pcp/codex.json');
  const config = JSON.parse(await readFile(file,'utf8'));
  config.scopedToken = (await readFile(config.tokenFile || join(homedir(),'.config/pcp-operator/session-import.token'),'utf8')).trim();
  if (!config.scopedToken) throw Error('PCP token file is empty');
  if (v.native) {
    const [program,...args] = nativeCommand(v.key,config.deviceId);
    if (!(await lookup(config,v.key)).found) throw Error('Session not registered or not accessible on PCP');
    const child = spawn(program,args,{stdio:'inherit',shell:false});
    process.exitCode = await new Promise((resolve,reject)=>{ child.once('error',reject); child.once('exit',code=>resolve(code ?? 1)); });
    return;
  }
  const {transcript} = await resumeRemote(config,v.key);
  // Untrusted transcript text must not control the terminal.
  process.stdout.write(transcript.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e=>{ console.error(`Unable to resume session: ${e.message}`); process.exitCode=1; });
