#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { VERSION, CAPABILITIES, load, atomic, origin, defaultConfig, json, call, diagnostic } from '../lib/instance.mjs';
import { cycle, watch } from '../lib/poll.mjs';
import { track } from '../lib/transcript.mjs';
import { configureRecovery } from '../lib/discovery.mjs';
import { configureStats } from '../lib/stats-sync.mjs';

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { config: {type:'string'}, output:{type:'string'}, key:{type:'string'}, base:{type:'string'}, 'no-browser':{type:'boolean'} } });
  const command = positionals[0], file = values.config || defaultConfig;
  if (command === 'bind' || command === 'login') {
    let base = values.base || process.env.PCP_URL;
    if (!base) base = (await json(join(process.env.HOME || '', '.config/pcp/codex.json'), {})).baseUrl;
    if (!base && process.stdin.isTTY) { const ui=createInterface({input:process.stdin,output:process.stdout});base=await ui.question('PCP HTTPS origin: ');ui.close(); }
    if (!base) throw Error('BIND_NEEDS_PCP_ORIGIN');
    const {bind}=await import('../lib/bind.mjs');
    await bind(base,file,{openBrowser:!values['no-browser']});
    await load(file);
    const child=spawn(process.execPath,[process.argv[1],'watch','--config',file],{detached:true,stdio:'ignore',windowsHide:true});child.unref();
    return;
  }
  if (command === 'enroll') {
    let input;
    if (process.stdin.isTTY) {
      let muted = false;
      const output = new Writable({write(chunk, encoding, done) { if (!muted) process.stdout.write(chunk, encoding); done(); }});
      const ui = createInterface({input:process.stdin,output,terminal:true});
      const baseUrl = await ui.question('PCP HTTPS origin: ');
      // Credential is entered locally; do not put it in shell command history.
      process.stdout.write('Instance credential from Settings (hidden): '); muted = true;
      const token = await ui.question(''); muted = false; ui.close(); process.stdout.write('\n'); input = {baseUrl,token};
    } else { let text='';for await (const chunk of process.stdin) text += chunk; input=JSON.parse(text); }
    origin(input.baseUrl);
    if (!/^pcpi_[a-f0-9]{64}$/.test(input.token || '')) throw Error('INSTANCE_CREDENTIAL_REJECTED');
    await call(input, 'check-in', {protocol:1,plugin_version:VERSION,agent_version:'enrollment',platform:process.platform,
      capabilities:CAPABILITIES,applied_revision:0,config_state:'pending',effective_model:null,diagnostics:[]});
    const previous = await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if (previous) await atomic(`${file}.backup-${Date.now()}`,previous);
    await atomic(file,JSON.stringify(input));
    await cycle(await load(file));
    console.info('PCP instance connected; settings applied. Run watch for continuous synchronization.');return;
  }
  const cfg = await load(file);
  if (command === 'stats') {
    if (positionals.length !== 2) throw Error('STATS_NEEDS_ON_OFF_OR_STATUS');
    const enabled = await configureStats(cfg, positionals[1]);
    console.info(`PCP session stats: ${enabled ? 'on' : 'off'}.`);return;
  }
  if (command === 'doctor') {
    const {diagnose}=await import('../lib/doctor.mjs');
    console.info(JSON.stringify(await diagnose(cfg,positionals[1]||process.env.CODEX_THREAD_ID)));return;
  }
  if (command === 'recover-workspace') {
    await configureRecovery(cfg,positionals[1]);
    console.info(`PCP workspace recovery: ${positionals[1]}.`);return;
  }
  if (command === 'watch') return watch(cfg);
  if (command === 'watch-hook') {
    // Only the detached child can negotiate a marketplace handoff. A manual
    // watch command honors the installer target without changing it.
    const {selectWatchTarget}=await import('../lib/watch-target.mjs');
    if (await selectWatchTarget(cfg,VERSION,{fromHook:true}) !== 'ready') return;
    // A long-running replacement can span a normal credential rotation.
    const current=await load(file);
    if (current.stateDir===cfg.stateDir && current.baseUrl===cfg.baseUrl) return watch(current);
    return;
  }
  if (command === 'once') { if (await cycle(cfg) === undefined) throw Error('CHECKIN_BUSY_RETRY'); console.info('PCP check-in completed.');return; }
  if (command === 'hook') {
    let text=''; for await (const chunk of process.stdin) text += chunk;
    const hook=JSON.parse(text); if (hook.transcript_path) await track(cfg,hook);
    await cycle(cfg);return;
  }
  if (command === 'handoff') {
    if (!values.key || !values.output) throw Error('HANDOFF_NEEDS_KEY_AND_NEW_OUTPUT_FILE');
    try {
      const result = await call(cfg,'handoff',{source_key:values.key});
      if (!result.verified || !result.transcript || result.source_key !== values.key) throw Error('HANDOFF_UNVERIFIED');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(values.output, result.transcript, {mode:0o600,flag:'wx'});
      console.info('Verified recorded context saved. Start a new local session with this file; native state remains on the source.');return;
    } catch (e) { await diagnostic(cfg,'HANDOFF_UNVERIFIED'); throw e; }
  }
  if (command === 'status') { const settings = await json(join(cfg.stateDir,'settings.json'),null); console.info(JSON.stringify({version:VERSION,revision:settings?.revision,diagnostics:await json(join(cfg.stateDir,'diagnostics.json'),[])}));return; }
  throw Error('Use bind, enroll, once, watch, hook, status, stats on|off|status, doctor THREAD_ID, recover-workspace on|off, or handoff --key SOURCE --output NEW_FILE');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(()=>{
  console.error('PCP synchronization incomplete: Codex plugin / local check-in - configuration, authentication, or transcript verification failed; inspect instance diagnostics.');process.exitCode=1;
});
