#!/usr/bin/env node
// Standalone client: browser pairing and explicit transcript batches, no editor plugin required.
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { deviceLogin } from '../lib/device-login.mjs';
import { load, call, locked, VERSION, CAPABILITIES, atomic, printTranscript } from '../lib/instance.mjs';
import { checkInWithRotation } from '../lib/rotation.mjs';
const {values:v,positionals} = parseArgs({allowPositionals:true,options:{base:{type:'string'},config:{type:'string'},file:{type:'string'},title:{type:'string'},'native-id':{type:'string'},session:{type:'string'},'no-browser':{type:'boolean'}}});
const file=v.config || join(homedir(),'.config/pcp/helper.json');
const command=positionals[0];
async function main() {
  if(command==='login') {
    if(!v.base)throw Error('PCP_ORIGIN_REQUIRED');
    await deviceLogin(v.base,file,{openBrowser:!v['no-browser']});return;
  }
  const cfg=await load(file);
  return locked(`${file}.sync.lock`,async()=>{
    const report={protocol:1,plugin_version:VERSION,agent_version:'standalone-helper',platform:process.platform,capabilities:CAPABILITIES,applied_revision:0,config_state:'pending',effective_model:null,diagnostics:[]};
    const checked=await checkInWithRotation(cfg,report);
    if(command==='resume') {
      if(!v.session)throw Error('SESSION_REQUIRED');
      const result=await call(cfg,'handoff',{session_id:v.session});
      if(!result.verified || result.session_id!==v.session)throw Error('RESUME_NOT_VERIFIED');
      printTranscript(result.transcript);return;
    }
    if(command!=='upload' || !v.file || (!v['native-id']&&!checked.session_id))throw Error('USE_LOGIN_UPLOAD_OR_RESUME');
    const text=await readFile(v.file,'utf8'),messages=JSON.parse(text);
    if(!Array.isArray(messages)||!messages.length||messages.length>20000)throw Error('EXPECTED_MESSAGE_ARRAY');
    const fingerprint=createHash('sha256').update(text).digest('hex');
    const base={fingerprint,title:v.title,...(checked.session_id?{session_id:checked.session_id}:{native_id:v['native-id']})};
    for(let i=0;i<messages.length;i+=100) {
      await call(cfg,'sync',{...base,messages:messages.slice(i,i+100)});
      console.info(`Transcript upload: ${Math.min(i+100,messages.length)}/${messages.length} messages acknowledged.`);
    }
    const result=await call(cfg,'sync',{...base,messages:[],expected_ids:messages.map(m=>m.external_id),expected_hash:createHash('sha256').update(JSON.stringify(messages.map(m=>[m.external_id,m.role,m.content]))).digest('hex')});
    if(!result.verified || createHash('sha256').update(await readFile(v.file,'utf8')).digest('hex')!==fingerprint)throw Error('TRANSCRIPT_CHANGED_OR_UNVERIFIED');
    await atomic(`${file}.receipt.json`,JSON.stringify({session_id:result.session_id,fingerprint,sync:result.sync}));
    console.info(`Transcript verified: ${result.session_id}. Receipt saved beside the helper configuration.`);
  });
}
main().catch(e=>{console.error(`Unable to synchronize: standalone helper / ${command || 'command'} - ${e.message}`);process.exitCode=1;});
