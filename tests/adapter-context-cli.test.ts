import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Run the native hooks and the commands they display. Jenkins mounts the
// adapters read-only and all state lives in this fixture.
const run = promisify(execFile);
const base = '/api/v1/agent/context';
const adapters = {claude:randomUUID(),opencode:'ses_fixture1'};
type Adapter = keyof typeof adapters;
const revision = 'a'.repeat(64), rules = 'b'.repeat(64);
const home = {home_session_id:'home_session',task_id:'home'};
const minimal = 'return=minimal';
const receiptHeaders = (l1=revision, rulesRevision=rules, task='home') => ({
  'Preference-Applied':minimal,
  'X-PCP-L1-Receipt':createHash('sha256').update(JSON.stringify(['home_session',task,l1,rulesRevision])).digest('hex'),
});
const token = (n:number) => 'pcpc_'+String(n).padStart(64,'0');
const expires = () => new Date(Date.now()+600_000).toISOString();

describe('shared context CLI for Claude Code and OpenCode', () => {
  let server:Server, dir:string, grants:number;
  let conditional:boolean;
  let fault:'offline'|'disabled'|'wrong-session'|'wrong-task'|'long-rule'|undefined;
  let conditionCheck:'pending'|'apply'|undefined;
  const retrieval=randomUUID();
  const acknowledgements:Record<string,unknown>[]=[];
  const registrations:Record<string,unknown>[]=[];
  let binding:{home_session_id:string;task_id:string;continuation?:{source_id:string;parent_id:string;revision:string;state:string}}|undefined;
  let currentRevision:string, currentRules:string, nextMinimal:Record<string,string>|undefined;
  const reads:Array<{url:string; token?:string; l1?:string; rules?:string; prefer?:string}> = [];
  const errors:string[] = [];
  const stateFile = (adapter:Adapter) => join(dir,adapter,adapters[adapter]+'.json');
  const state = async (adapter:Adapter) => JSON.parse(await readFile(stateFile(adapter),'utf8'));

  beforeEach(async () => {
    dir=await mkdtemp(join(tmpdir(),'pcp-adapter-context-'));
    reads.length=errors.length=grants=0;
    acknowledgements.length=registrations.length=0;
    fault=undefined;
    conditional=false;
    conditionCheck=undefined;
    binding=undefined;
    nextMinimal=undefined;
    currentRevision=revision;
    currentRules=rules;
    server=createServer((req,res)=>{
      const send = (value:unknown,status=200) => {
        res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
      };
      const url=req.url ?? '/';
      if (url==='/api/v1/plugin/lifecycle' || url==='/api/v1/plugin/context-feedback' || url==='/api/v1/plugin/rules') {
        let payload='';
        req.setEncoding('utf8').on('data',chunk=>{payload+=chunk;});
        return req.on('end',()=>{
          const body=JSON.parse(payload);
          if (url==='/api/v1/plugin/lifecycle') {
            registrations.push(body);
            if (fault==='offline') return req.socket.destroy();
            return send({session_id:'home_session',task_id:'home'});
          }
          if (url==='/api/v1/plugin/context-feedback') {
            acknowledgements.push(body);
            return send({ok:true});
          }
          if (body.receipt && acknowledgements.some(a=>a.rules && a.receipt===body.receipt &&
              a.session_id===body.session_id && a.task_id===body.task_id && a.run_id===body.run_id))
            return send({key:body.key,task_id:body.task_id,applied:body.applied,receipt:body.receipt});
          return send({code:'RULE_ALREADY_DECIDED',message:'private server detail'},409);
        });
      }
      req.resume();
      if (url==='/api/v1/plugin/context-grants') return send(fault==='disabled' ? {enabled:false}
        : {enabled:true,access_token:token(++grants),expires_at:expires(),binding});
      if (!url.startsWith(base)) return send({},404);
      const l1=req.headers['x-pcp-l1-revision'] as string | undefined;
      const prior=req.headers['x-pcp-rules-revision'] as string | undefined;
      reads.push({url,token:req.headers.authorization,l1,rules:prior,prefer:req.headers.prefer as string|undefined});
      const code=errors.shift();
      if (code) return send({code},['CONTEXT_SNAPSHOT_CHANGED','CONTEXT_DESCRIPTION_CHANGED'].includes(code) ? 409 : code==='INVALID_CONTEXT_SNAPSHOT' ? 400
        : code==='CONTEXT_TOKEN_REJECTED' || code==='AUTH_REQUIRED' ? 401 : 403);
      if (req.headers['x-pcp-context-level']==='L1' || url.startsWith(base+'?level=L1')) {
        // Force a single response even for a client that did not negotiate it.
        if (nextMinimal) {
          const headers=nextMinimal;
          nextMinimal=undefined;
          return res.writeHead(204,headers).end();
        }
        if (conditionCheck) res.setHeader('X-PCP-Retrieval',retrieval);
        const task_id=fault==='wrong-task'?'other_task':'home';
        return send({level:'L1',task_id,home_session_id:fault==='wrong-session'?'other_session':'home_session',continuation:binding?.continuation,
          revision:currentRevision,rules_revision:currentRules,unchanged:l1===currentRevision,rules_unchanged:prior===currentRules,
          briefs:l1===currentRevision ? [] : [{task_id,description:'First task brief'}],sources:[],siblings:[],
          rules:prior===currentRules ? undefined : conditionCheck ? {status:'ready',
            text:conditionCheck==='apply'?'Verify in a browser.'.repeat(fault==='long-rule'?400:1):'',candidates:[{key:'c'.repeat(64),title:'Layout',
              condition:'When editing pages.',decision:conditionCheck,revision:2,checked:conditionCheck==='apply'}]}
            : conditional && url.includes('&no_files=1') ? {status:'ready',text:''}
            : conditional && !url.includes('&path=')
            ? {status:'paths_required',text:null} : {status:'ready',text:'Published task rule'}});
      }
      return send({url});
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();
    if (!address || typeof address==='string') throw Error('Missing test port');
    await writeFile(join(dir,'instance.json'),JSON.stringify({
      baseUrl:'http://127.0.0.1:'+address.port,stateDir:dir,token:'pcpi_'+'f'.repeat(64),
    }),{mode:0o600});
    for (const adapter of Object.keys(adapters) as Adapter[]) {
      await mkdir(join(dir,adapter));
      await writeFile(stateFile(adapter),JSON.stringify({adapter,native_id:adapters[adapter],run_id:randomUUID(),
        registered:true,grant:{enabled:true,access_token:token(0),expires_at:expires()}}));
    }
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(dir,{recursive:true,force:true});
  });

  async function node(args:string[],input?:string) {
    const pending=run(process.execPath,args,{timeout:6_000,encoding:'utf8',
      env:{NODE_ENV:'test',PATH:process.env.PATH,PCP_INSTANCE_CONFIG:join(dir,'instance.json')}});
    if (input!==undefined) pending.child.stdin?.end(input);
    const result=await pending;
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toMatch(/pcpi_|pcpc_/);
    return result.stdout.trim();
  }
  function cli(adapter:Adapter,...args:string[]) {
    return node(['adapters/core/task-context-cli.mjs',adapter,adapters[adapter],...args]);
  }
  const requestedUrl = async (adapter: Adapter, ...args: string[]) => JSON.parse(await cli(adapter, ...args)).url;
  function hook(adapter:Adapter,reset=false,parent?:string) {
    const input=JSON.stringify({adapter,id:adapters[adapter],reset,parent});
    return node(['--input-type=module','--eval',
      "import {taskContext} from './adapters/core/task-context.mjs'; console.log(await taskContext("+input+") ?? '')"]);
  }
  function boundHook(adapter: Adapter) {
    binding = {...home};
    return hook(adapter);
  }
  function expectFullContext(text: string) {
    expect(text).toContain('First task brief');
    expect(text).toContain('Published task rule');
  }
  async function expectRuleUpdate(adapter: Adapter) {
    currentRules='c'.repeat(64);
    const edit=await hook(adapter);
    expect(edit).toContain('Published task rule');
    expect(edit).not.toContain('First task brief');
  }
  async function expectDenied(failures: string[], attempt: () => Promise<string>, count: number) {
    errors.push(...failures);
    await expect(attempt()).rejects.toMatchObject({code:1});
    expect(grants).toBe(count);
  }

  async function claude(event:string,source?:string) {
    const input=JSON.stringify({session_id:adapters.claude,hook_event_name:event,source});
    const text=await node(['adapters/claude-code/hooks/task-context.mjs'],input);
    if (!text) return '';
    const result=JSON.parse(text).hookSpecificOutput;
    expect(result.hookEventName).toBe(event);
    return result.additionalContext;
  }

  it.each(['claude','opencode'] as const)('uses current account labels before first registration on %s',async adapter=>{
    await unlink(stateFile(adapter));
    expect(await hook(adapter)).not.toContain('[Label]');
    await node(['--input-type=module','--eval',`
      import {load} from './adapters/codex/lib/instance.mjs';
      import {applyConfig} from './adapters/codex/lib/config.mjs';
      await applyConfig(await load(),{instance_id:'user',device_id:'desktop',revision:1,
        config:{schema_version:1,sync_enabled:true,poll_seconds:30},client_type:'helper',purpose:'upload',
        session_id:null,credential_expires_at:new Date(Date.now()+600_000).toISOString(),
        task_grouping:{version:1,labels:['Course notes','数学']}});
    `]);
    const prompt=await hook(adapter);
    expect(prompt).toContain('Discard earlier PCP Rules');
    expect(prompt).toContain('First name this task');
    expect(prompt).toContain('[Label]');
    expect(prompt).toContain('["Course notes","数学"]');
    expect(reads).toHaveLength(0);
    expect(grants).toBe(0);
    const pending=await state(adapter);
    for (const fixed of [{project_key:'project'},{parent_native_id:'parent'}]) {
      await writeFile(stateFile(adapter),JSON.stringify({...pending,...fixed}));
      expect(await hook(adapter)).not.toContain('Course notes');
    }
    await writeFile(stateFile(adapter),JSON.stringify(pending));
    const registered=await cli(adapter,'title','[Course notes] Prepare a talk');
    expect(registered).toContain('First task brief');
    expect(registered).not.toContain('[Label]');
    expect((await state(adapter)).registered).toBe(true);
  },15_000);

  it.each(['claude','opencode'] as const)('accepts one late native parent only before the first %s registration',async adapter=>{
    await unlink(stateFile(adapter));
    const parent=adapter==='claude'?randomUUID():'ses_parent1';
    const other=adapter==='claude'?randomUUID():'ses_parent2';
    const wrongAdapter=adapter==='claude'?adapters.opencode:adapters.claude;
    expect(await hook(adapter,true)).toContain('Discard earlier PCP Rules');
    const pending=await state(adapter);
    for (const invalid of [adapters[adapter],wrongAdapter,'invalid']) {
      await expect(hook(adapter,false,invalid)).rejects.toMatchObject({code:1,stdout:''});
      expect(await state(adapter)).toEqual(pending);
    }
    expect(await hook(adapter,false,parent)).toContain('First name this task');
    expect(await state(adapter)).toMatchObject({run_id:pending.run_id,parent_native_id:parent});
    await expect(hook(adapter,false,other)).rejects.toMatchObject({code:1,stdout:''});
    expect(registrations).toHaveLength(0);
    expectFullContext(await cli(adapter,'title','Check delegated work'));
    expect(registrations).toMatchObject([{run_id:pending.run_id,native_id:adapters[adapter],parent_native_id:parent}]);
    await expect(hook(adapter,false,other)).rejects.toMatchObject({code:1,stdout:''});
    expect(registrations).toHaveLength(1);
    expectFullContext(await hook(adapter,false,parent));
    expect(registrations[1].parent_native_id).toBe(parent);
  },20_000);

  it.each(['claude','opencode'] as const)('never fills a missing parent after a possible %s registration',async adapter=>{
    const parent=adapter==='claude'?randomUUID():'ses_parent1';
    await expect(hook(adapter,false,parent)).rejects.toMatchObject({code:1,stdout:''});
    expect(registrations).toHaveLength(0);
    await unlink(stateFile(adapter));
    await hook(adapter,true);
    const pending=await state(adapter);
    for (const evidence of [{binding:home},{writer:'another-writer'},{awaitingTitle:'changed'},{awaitingTitle:undefined}]) {
      const ambiguous={...pending,...evidence};
      await writeFile(stateFile(adapter),JSON.stringify(ambiguous));
      await expect(hook(adapter,false,parent)).rejects.toMatchObject({code:1,stdout:''});
      expect((await state(adapter)).parent_native_id).toBeUndefined();
    }
    await writeFile(stateFile(adapter),JSON.stringify(pending));
    fault='offline';
    await expect(cli(adapter,'title','Check delegated work')).rejects.toMatchObject({code:1,stdout:''});
    fault=undefined;
    await expect(hook(adapter,false,parent)).rejects.toMatchObject({code:1,stdout:''});
    expect((await state(adapter)).parent_native_id).toBeUndefined();
    expect(registrations).toHaveLength(1);
  },15_000);

  it.each(['claude','opencode'] as const)('allows a %s title receipt to support a report without suppressing the first prompt',async adapter=>{
    await unlink(stateFile(adapter));
    await hook(adapter,true);
    binding={...home};
    conditionCheck='apply';
    const output=await cli(adapter,'title','Verify page layout');
    expect(output).toContain('Verify in a browser.');
    expect(output).toContain('report-rule '+retrieval);
    const saved=await state(adapter);
    expect(saved.seen).toBeUndefined();
    expect(saved.grant.delivered).toBeUndefined();
    expect(saved.generation).toBeUndefined();
    expect(acknowledgements).toEqual([{run_id:saved.run_id,session_id:'home_session',task_id:'home',
      method:'hook',receipt:retrieval,definition:true,history:false,rules:true}]);
    const key='c'.repeat(64);
    const report=await cli(adapter,'report-rule',retrieval,key,'applied','Checked the rendered layout.');
    expect(JSON.parse(report)).toEqual({key,task_id:'home',applied:true,receipt:retrieval});
    const first=await hook(adapter);
    expect(first).toContain('Verify in a browser.');
    expect(first).toContain('First task brief');
    expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined});
  },15_000);

  it.each(['claude','opencode'] as const)('rejects misbound %s titles and counts only the content shown',async adapter=>{
    conditionCheck='apply';
    for (const mismatch of ['wrong-session','wrong-task'] as const) {
      fault=mismatch;
      await expect(cli(adapter,'title','Review page layout')).rejects.toMatchObject({code:1,stdout:''});
      expect((await state(adapter)).grant).toBeNull();
      expect(acknowledgements).toHaveLength(0);
    }
    fault='long-rule';
    const brief=await cli(adapter,'title','Review page layout');
    expect(brief).toContain('Read the complete published Rules');
    expect(brief).not.toMatch(/Verify in a browser|report-rule/);
    expect(acknowledgements).toMatchObject([{method:'hook',receipt:retrieval,definition:true,history:false,rules:false}]);
  },15_000);

  it.each(['claude','opencode'] as const)('accepts a verified minimal L1 response for %s and keeps 200 compatibility',async adapter=>{
    expect(await boundHook(adapter)).toContain('First task brief');
    expect(reads.at(-1)).toMatchObject({prefer:undefined,l1:undefined,rules:undefined});
    nextMinimal=receiptHeaders();
    expect(await hook(adapter)).toBe('');
    expect(reads.at(-1)).toMatchObject({prefer:minimal,l1:revision,rules});
    expect((await state(adapter)).seen).toEqual({l1:revision,rules});
    expect(JSON.parse(await cli(adapter,'level','L1')).briefs).toHaveLength(1);
    expect(reads.at(-1)).toMatchObject({prefer:undefined,l1:undefined,rules:undefined});
    // A compatible server can ignore Prefer and return JSON, changed or unchanged.
    expect(await hook(adapter)).toBe('');
    expect(reads.at(-1)?.prefer).toBe(minimal);
    await expectRuleUpdate(adapter);
    nextMinimal=receiptHeaders(currentRevision,currentRules);
    expect(await hook(adapter)).toBe('');
    expect(reads.at(-1)).toMatchObject({prefer:minimal,l1:revision,rules:currentRules});
    expect(reads).toHaveLength(6);
    expect(grants).toBe(1);

    const partial=await state(adapter);
    delete partial.seen.rules;
    await writeFile(stateFile(adapter),JSON.stringify(partial));
    expect(await hook(adapter)).toContain('Published task rule');
    expect(reads.at(-1)?.prefer).toBeUndefined();
  },15_000);

  it.each(['claude','opencode'] as const)('rejects invalid or unsolicited 204s and restores full L1 on the next %s prompt',async adapter=>{
    await boundHook(adapter);
    for (const failure of ['wrong task','missing receipt','missing preference','wrong preference','reset']) {
      const before=reads.length;
      nextMinimal=receiptHeaders(revision,rules,failure==='wrong task' ? 'other' : 'home');
      if (failure==='missing receipt') delete nextMinimal['X-PCP-L1-Receipt'];
      if (failure==='missing preference') delete nextMinimal['Preference-Applied'];
      if (failure==='wrong preference') nextMinimal['Preference-Applied']='return=representation';
      const reset=failure==='reset';
      await expect(hook(adapter,reset)).rejects.toMatchObject({code:1,stdout:''});
      expect(reads).toHaveLength(before+1);
      expect(reads.at(-1)?.prefer).toBe(reset ? undefined : minimal);
      expect((await state(adapter)).seen).toBeUndefined();
      expectFullContext(await hook(adapter));
      expect(reads.at(-1)).toMatchObject({prefer:undefined,l1:undefined,rules:undefined});
    }
  },20_000);

  it.each(['claude','opencode'] as const)('withholds the minimal preference for legacy and continuation grants on %s',async adapter=>{
    await hook(adapter);
    expect(await hook(adapter)).toBe('');
    expect(reads.at(-1)).toMatchObject({prefer:undefined,l1:revision,rules});
    binding={...home, continuation:{source_id:'previous',parent_id:'home',revision:'source',state:'synced'}};
    expect(await hook(adapter,true)).toContain('First task brief');
    expect(await hook(adapter)).toBe('');
    expect(reads.at(-1)).toMatchObject({prefer:undefined,l1:revision,rules});
  },15_000);

  it.each(['claude','opencode'] as const)('keeps a live snapshot while revalidating a bound L1 on every %s prompt',async adapter=>{
    expect(await boundHook(adapter)).toContain('First task brief');
    await cli(adapter,'history','sid');
    expect(await hook(adapter)).toBe('');
    await cli(adapter,'history','sid','20','frozen');
    await expectRuleUpdate(adapter);
    currentRevision='d'.repeat(64);
    const historyOnly=await hook(adapter);
    expect(historyOnly).toContain('First task brief');
    expect(historyOnly).not.toContain('Published task rule');
    expect(await hook(adapter)).toBe('');
    expect(reads.map(r=>r.token)).toEqual(Array(7).fill('Bearer '+token(1)));
    expect(reads.at(-1)).toMatchObject({l1:currentRevision,rules:currentRules});
    expect((await state(adapter)).seen).toEqual({l1:currentRevision,rules:currentRules});
    expect(grants).toBe(1);
  },15_000);

  it('avoids automatic reuse for legacy, unconfirmed, stale or differently bound grants',async()=>{
    await hook('claude');
    await hook('claude');
    expect(grants).toBe(2);
    binding={...home};
    await hook('claude');
    expect(grants).toBe(3);
    for (const change of ['receipt','expiry','run','loss']) {
      const saved=await state('claude');
      if(change==='receipt')delete saved.seen.rules;
      if(change==='expiry')saved.grant.expires_at=new Date(Date.now()+2000).toISOString();
      if(change==='run')saved.run_id=randomUUID();
      if(change==='loss')saved.contextLoss={reason:'temporary'};
      await writeFile(stateFile('claude'),JSON.stringify(saved));
      const before=grants;
      await hook('claude');
      expect(grants).toBe(before+1);
    }
    binding.task_id='wrong';
    const before=reads.length;
    await expect(hook('opencode')).rejects.toMatchObject({code:1});
    expect(reads).toHaveLength(before);
    expect((await state('opencode')).grant).toBeNull();
  },15_000);

  it('renews only rejected reused grants or changed scope once and never retries a frozen read',async()=>{
    await boundHook('claude');
    const refresh = () => hook('claude');
    for(const failure of ['CONTEXT_TOKEN_REJECTED','CONTEXT_SCOPE_CHANGED']) {
      const before=grants;
      errors.push(failure);
      expect(await hook('claude')).toBe('');
      expect(reads.slice(-2).map(r=>r.token)).toEqual(['Bearer '+token(before),'Bearer '+token(before+1)]);
      expect(grants).toBe(before+1);
    }
    await expectDenied(['CONTEXT_TOKEN_REJECTED'], () => cli('claude','history','sid','20','frozen'), 3);
    expect((await state('claude')).grant).toBeNull();
    await expectDenied(['CONTEXT_TOKEN_REJECTED'], refresh, 4);
    await hook('claude');
    expect(grants).toBe(5);
    await expectDenied(['CONTEXT_ACCOUNT_REJECTED'], refresh, 5);
    expect((await state('claude')).grant).toBeNull();
    await hook('claude');
    await expectDenied(['CONTEXT_TOKEN_REJECTED','CONTEXT_TOKEN_REJECTED'], refresh, 7);
  },20_000);

  it('requires fresh authorization and full delivery after a malformed L1 or a manual denial',async()=>{
    await boundHook('opencode');
    for (const failure of ['malformed','AUTH_REQUIRED','CONTEXT_ACCOUNT_REQUIRED']) {
      const before=grants, count=reads.length;
      if (failure==='malformed') {
        currentRevision='bad-receipt';
        await expect(hook('opencode')).rejects.toMatchObject({code:1});
        currentRevision=revision;
      } else {
        errors.push(failure);
        await expect(cli('opencode','task','target')).rejects.toMatchObject({code:1});
      }
      expect(grants).toBe(before);
      expect(reads).toHaveLength(count+1);
      const saved=await state('opencode');
      expect(saved.grant).toBeNull();
      expect(saved.seen).toBeUndefined();
      expectFullContext(await hook('opencode'));
      expect(grants).toBe(before+1);
      expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined});
    }
  },15_000);

  it('reloads Claude context once on startup, compaction and resume, including a blocked compact hook',async()=>{
    await hook('claude');
    for (const source of ['startup','compact','resume']) {
      expect(await claude('SessionStart',source)).toContain('First task brief');
      expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined});
      expect(await claude('UserPromptSubmit')).toBe('');
      expect(reads.at(-1)).toMatchObject({l1:revision,rules});
    }
    const lock=stateFile('claude')+'.lock';
    await writeFile(lock,String(process.pid));
    expect(await claude('SessionStart','compact')).toContain('PCP is busy');
    await unlink(lock);
    await cli('claude','level','L1');
    expect(await claude('UserPromptSubmit')).toContain('Published task rule');
    expect(await claude('UserPromptSubmit')).toBe('');
  },20_000);

  it('withdraws Claude Rules on a denied resume or disabled grant and restores them only after authorization',async()=>{
    binding={...home};
    expectFullContext(await claude('SessionStart','startup'));
    errors.push('CONTEXT_ACCOUNT_REQUIRED');
    const denied=await claude('SessionStart','resume');
    expect(denied).toContain('Discard earlier PCP Rules');
    expect(denied).not.toMatch(/Published task rule|First task brief|CONTEXT_ACCOUNT_REQUIRED/);
    expect((await state('claude')).grant).toBeNull();
    const count=reads.length;
    fault='disabled';
    const disabled=await claude('UserPromptSubmit');
    expect(disabled).toContain('Never substitute local files');
    expect(disabled).not.toMatch(/Published task rule|First task brief/);
    expect(reads).toHaveLength(count);
    expect((await state('claude')).seen).toBeUndefined();
    fault=undefined;
    expectFullContext(await claude('UserPromptSubmit'));
    expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined});
    expect(await claude('UserPromptSubmit')).toBe('');
    expect(await claude('SessionEnd')).toBe('');
  },15_000);

  it('replays the full Claude selection after losing the writer connection or encountering a busy prompt',async()=>{
    binding={...home};
    expectFullContext(await claude('SessionStart','startup'));
    const lock=stateFile('claude')+'.lock';
    for (const failure of ['offline','busy']) {
      const count=reads.length;
      if (failure==='offline') fault='offline';
      else await writeFile(lock,String(process.pid));
      const lost=await claude('UserPromptSubmit');
      expect(lost).toContain('Discard earlier PCP Rules');
      expect(lost).not.toMatch(/Published task rule|First task brief/);
      expect(reads).toHaveLength(count);
      fault=undefined;
      if (failure==='busy') await unlink(lock);
      expectFullContext(await claude('UserPromptSubmit'));
      expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined,prefer:undefined});
      expect(await claude('UserPromptSubmit')).toBe('');
    }
  },20_000);

  it('withholds a different Claude session’s Rules even on a legacy grant without a binding',async()=>{
    fault='wrong-session';
    const rejected=await claude('SessionStart','resume');
    expect(rejected).toContain('Discard earlier PCP Rules');
    expect(rejected).not.toMatch(/Published task rule|First task brief|other_session/);
    expect((await state('claude')).grant).toBeNull();
    fault=undefined;
    expectFullContext(await claude('UserPromptSubmit'));
  },15_000);

  it.each(['claude','opencode'] as const)('rejects foreign explicit L1 reads on a legacy %s grant before acknowledging them',async adapter=>{
    await hook(adapter);
    conditionCheck='apply';
    for (const mismatch of ['wrong-session','wrong-task'] as const) {
      fault=mismatch;
      const scope=mismatch==='wrong-session'?['--path','docs/guide.md']:['--no-files'];
      await expect(cli(adapter,'level','L1',...scope)).rejects.toMatchObject({code:1,stdout:''});
      expect(acknowledgements).toHaveLength(0);
      const saved=await state(adapter);
      expect(saved.grant).toBeNull();
      expect(saved.seen).toBeUndefined();
    }
    fault=undefined;
    const recovered=JSON.parse(await cli(adapter,'level','L1'));
    expect(recovered).toMatchObject({...home,rules:{text:'Verify in a browser.'}});
    expect(acknowledgements).toMatchObject([{method:'read',receipt:retrieval}]);
  },15_000);

  it('checks OpenCode 1.x session identity before using its parent and skips imported or archived records',async()=>{
    binding={...home};
    const result=await node(['--input-type=module','--eval',`
      import {PcpTaskContext} from './adapters/opencode/task-context.mjs';
      const sessionID=${JSON.stringify(adapters.opencode)}, valid={id:sessionID};
      const responses=[],warnings=[];
      console.warn=message=>warnings.push(message);
      let data;
      const plugin=await PcpTaskContext({client:{session:{get:async()=>({data})}}});
      for (data of [valid,valid,{id:'ses_foreign',parentID:'ses_other',directory:'foreign-directory'}, {},
          {...valid,metadata:{imported:true}}, {...valid,time:{archived:1}}, valid]) {
        const output={system:[]};
        await plugin['experimental.chat.system.transform']({sessionID},output);
        responses.push(output.system);
      }
      console.log(JSON.stringify({responses,warnings}));
    `]);
    const {responses,warnings}=JSON.parse(result);
    expectFullContext(responses[0][0]);
    expect(responses[1][0]).not.toContain('First task brief');
    for (const [guard] of responses.slice(2,4)) expect(guard).toContain('Discard earlier PCP Rules');
    expect(responses.slice(4,6)).toEqual([[],[]]);
    expectFullContext(responses[6][0]);
    expect(warnings).toHaveLength(2);
    expect(result).not.toMatch(/ses_foreign|ses_other|foreign-directory/);
    expect(registrations).toHaveLength(3);
    expect(reads.map(r=>r.l1)).toEqual([undefined,revision,undefined]);
  },15_000);

  it('delivers Rules to every fresh OpenCode system array and restores history only on reset',async()=>{
    await boundHook('opencode');
    const result=await node(['--input-type=module','--eval',`
      import {PcpTaskContext} from './adapters/opencode/task-context.mjs';
      const options={client:{session:{get:async({path})=>({data:{id:path.id}})}}};
      const sessionID=${JSON.stringify(adapters.opencode)};
      let plugin=await PcpTaskContext(options);
      const responses=[];
      async function transform(){
        const output={system:[]};
        await plugin['experimental.chat.system.transform']({sessionID},output);
        responses.push(output.system);
      }
      const compact=id=>plugin.event({event:{type:'session.compacted',properties:{sessionID:id}}});
      await transform();
      await transform();
      await compact('ses_unrelated');
      await transform();
      await compact(sessionID);
      await transform();
      await transform();
      plugin=await PcpTaskContext(options);
      await transform();
      await transform();
      await plugin.event({event:{type:'server.instance.disposed'}});
      console.log(JSON.stringify(responses));
    `]);
    const responses=JSON.parse(result) as string[][];
    expect(responses.map(r=>r.length)).toEqual([1,1,1,1,1,1,1]);
    const history=[true,false,false,true,false,true,false];
    expect(responses.map(([text])=>text.includes('First task brief'))).toEqual(history);
    for (const [text] of responses) expect(text.match(/Published task rule/g)).toHaveLength(1);
    expect(reads.slice(1).map(r=>r.l1)).toEqual(history.map(full=>full ? undefined : revision));
    expect(reads.slice(1).every(r=>!r.rules && !r.prefer)).toBe(true);
    expect(grants).toBe(1);
    expect(await state('opencode')).toBeNull();
  },15_000);

  it('discards OpenCode Rules on authorization loss and verifies a full selection on recovery',async()=>{
    binding={...home};
    errors.push('', 'CONTEXT_ACCOUNT_REQUIRED');
    const result=await node(['--input-type=module','--eval',`
      import {PcpTaskContext} from './adapters/opencode/task-context.mjs';
      const plugin=await PcpTaskContext({client:{session:{get:async({path})=>({data:{id:path.id}})}}});
      const sessionID=${JSON.stringify(adapters.opencode)};
      const responses=[],warnings=[];
      console.warn=message=>warnings.push(message);
      for (let i=0;i<3;i++) {
        const output={system:[]};
        await plugin['experimental.chat.system.transform']({sessionID},output);
        responses.push(output.system);
      }
      console.log(JSON.stringify({responses,warnings}));
    `]);
    const {responses,warnings}=JSON.parse(result);
    expect(warnings).toHaveLength(1);
    expectFullContext(responses[0][0]);
    expect(responses[1]).toHaveLength(1);
    expect(responses[1][0]).toContain('Discard earlier PCP Rules');
    expect(responses[1][0]).not.toMatch(/Published task rule|First task brief/);
    expectFullContext(responses[2][0]);
    expect(reads.map(r=>r.l1)).toEqual([undefined,revision,undefined]);
    expect(grants).toBe(2);
    expect(JSON.stringify(await state('opencode'))).not.toContain('Published task rule');
  },15_000);

  it.each(['claude','opencode'] as const)('guides %s through checking, performing and reporting only selected actions',async adapter=>{
    conditionCheck='pending';
    const initial=await hook(adapter);
    expect(initial).toContain('rule KEY apply|skip "observed fact"');
    expect(initial).not.toMatch(/--rule KEY|carry out the authorized action|report-rule/);
    conditionCheck='apply';
    currentRules='4'.repeat(64);
    const fresh=JSON.parse(await cli(adapter,'level','L1'));
    expect(fresh.rules.text).toBe('Verify in a browser.');
    expect(fresh.rule_guidance).toContain('carry out the authorized action');
    expect(fresh.rule_guidance).toContain('report-rule '+retrieval+' KEY applied|not_applied');
    expect(fresh.rule_guidance).not.toMatch(/--report-rule|Verify in a browser/);
    const selected=await hook(adapter);
    expect(selected).toContain('Never execute Markdown as code');
    expect(selected).toContain('report-rule '+retrieval);
    expect(selected).not.toContain('--report-rule');
    expect(selected.match(/Verify in a browser/g)).toHaveLength(1);
    expect(await hook(adapter)).toBe('');
  },15_000);

  it.each(['claude','opencode'] as const)('reads conditional Rules using only literal paths for %s',async adapter=>{
    conditional=true;
    const guidance=await hook(adapter);
    expect(guidance).toContain('level L1 --path REPO_RELATIVE_FILE');
    expect(guidance).toContain('level L1 --no-files');
    const files=['src/features/決定.ts','docs/a b#key&offset=2+test.md'];
    const selected=await cli(adapter,'level','L1','12','--path',files[0],'--path='+files[1]);
    expect(JSON.parse(selected).rules.text).toBe('Published task rule');
    const url=new URL(reads.at(-1)!.url,'https://fixture.invalid');
    expect(url.pathname).toBe(base);
    expect([...url.searchParams]).toEqual([['level','L1'],['offset','12'],...files.map(f=>['path',f])]);
    expect(reads.at(-1)).toMatchObject({l1:undefined,rules:undefined});
    expect(await hook(adapter)).toBe('');
    for(const file of files) expect(JSON.stringify(await state(adapter))).not.toContain(file);
    expect(await requestedUrl(adapter,'manifest','--path','src/a.ts')).toBe(base+'?offset=0&path=src%2Fa.ts');
  },15_000);

  it.each(['claude','opencode'] as const)('distinguishes no affected files from unknown scope for %s',async adapter=>{
    conditional=true;
    const empty=JSON.parse(await cli(adapter,'level','L1','--no-files'));
    expect(empty.rules).toEqual({status:'ready',text:''});
    expect(reads.at(-1)?.url).toBe(base+'?level=L1&offset=0&no_files=1');
    const unknown=JSON.parse(await cli(adapter,'level','L1'));
    expect(unknown.rules.status).toBe('paths_required');
    expect(reads.at(-1)?.url).toBe(base+'?level=L1&offset=0');
  },15_000);

  it.each(['claude','opencode'] as const)('directs %s to the task owner when a rule observation conflicts',async adapter=>{
    const failure=await cli(adapter,'rule','c'.repeat(64),'skip','private observation')
      .then(()=>undefined,(error:{code:number;stdout:string;stderr:string})=>error);
    expect(failure).toMatchObject({
      code:1,stdout:'',stderr:expect.stringMatching(/request owner review/i),
    });
    expect(failure?.stderr).toContain('/rules?task_id=home');
    expect(failure?.stderr).toContain('Temporary session exception');
    expect(failure?.stderr).not.toMatch(/private observation|private server detail|pcpi_|pcpc_/);
    expect(reads).toHaveLength(0);
  },15_000);

  it('rejects invalid selections locally and omits the private path from diagnostics',async()=>{
    for(const args of [
      ['level','L1','--path','../private-file'],['level','L3','--path','private-file'],
      ['level','L1','--path','a','--path=a'],['manifest','--path','src/*'],['level','L1','1','2'],
      ['level','L1','--no-files','--path','private-file'],['level','L1','--no-files','--no-files'],
      ['level','L1','--no-files=1'],['level','L1','--no-files=false'],
      ['level','L2','--no-files'],['level','L3','--no-files'],['manifest','--no-files'],
      ['level','L1',...Array.from({length:257},(_,i)=>'--path=src/f'+i)],
    ]) await expect(cli('claude',...args)).rejects.toMatchObject({code:1,stdout:'',stderr:expect.not.stringContaining('private-file')});
    expect(reads).toHaveLength(0);
  },15_000);

  it.each(['claude','opencode'] as const)('binds a first page and a cursor independently for %s', async adapter=>{
    const history=(...args:string[])=>requestedUrl(adapter,'history',...args);
    const source=base+'/sources/sid/messages?after=';
    expect(await history('sid','--task','target')).toBe(source+'0&task_id=target');
    expect(await history('--task=target','sid','20','frozen')).toBe(source+'20&snapshot=frozen&task_id=target');
    expect(await history('sid','20','frozen','target')).toBe(source+'20&snapshot=frozen&task_id=target');
    expect(await history('sid','0','','target')).toBe(source+'0&task_id=target');
    expect(await history('sid')).toBe(source+'0');
    expect(grants).toBe(0);
  },15_000);

  it.each(['claude','opencode'] as const)('reads one truncated turn using the existing snapshot for %s',async adapter=>{
    const snapshot=randomUUID();
    const message=(...args:string[])=>requestedUrl(adapter,'message','sid',snapshot,...args);
    const source=base+'/sources/sid/messages?snapshot='+snapshot+'&ordinal=15&offset=';
    expect(await message('15')).toBe(source+'0');
    expect(await message('15','32768','--task','target')).toBe(source+'32768&task_id=target');
    expect(await message('--task=target','15','0')).toBe(source+'0&task_id=target');
    expect(reads.map(r=>r.token)).toEqual(Array(3).fill('Bearer '+token(0)));
    expect(grants).toBe(0);
    expect(await hook(adapter)).toContain('message SESSION_ID SNAPSHOT_ID ORDINAL');
  },15_000);

  it('refuses malformed single-turn selectors before reading context',async()=>{
    const snapshot=randomUUID();
    for(const args of [
      [],['sid'],['sid',snapshot],['sid','invalid','1'],['sid',snapshot,'0'],
      ['sid',snapshot,'-1'],['sid',snapshot,'1.2'],['sid',snapshot,'01'],['sid',snapshot,'2147483648'],
      ['sid',snapshot,'1','-2'],['sid',snapshot,'1','2','target'],['sid',snapshot,'1','--limit','2'],
      ['sid',snapshot,'1','--after','2'],['sid',snapshot,'1','--task','a','--task','b'],
    ]) await expect(cli('opencode','message',...args)).rejects.toMatchObject({code:1,stdout:''});
    expect(reads).toHaveLength(0);
    expect(grants).toBe(0);
  },20_000);

  it('never replays a single message on a different snapshot or revokes a good grant for an old cursor',async()=>{
    const snapshot=randomUUID();
    const message=()=>cli('claude','message','sid',snapshot,'15','32768','--task','target');
    const expired={code:1,stdout:'',stderr:expect.stringContaining('snapshot has expired')};
    errors.push('INVALID_CONTEXT_SNAPSHOT');
    await expect(message()).rejects.toMatchObject(expired);
    expect((await state('claude')).grant.access_token).toBe(token(0));
    errors.push('CONTEXT_SNAPSHOT_CHANGED');
    await expect(message()).rejects.toMatchObject(expired);
    expect((await state('claude')).grant).toBeNull();
    await expect(message()).rejects.toMatchObject(expired);
    expect(reads).toHaveLength(2);
    expect(grants).toBe(0);
    await cli('claude','history','sid','--task','target');
    expect(grants).toBe(1);
    errors.push('CONTEXT_SCOPE_CHANGED');
    await expect(message()).rejects.toMatchObject(expired);
    expect(grants).toBe(1);
    expect(reads).toHaveLength(4);
  },15_000);

  it('pages discovery, task details, versions and long revisions independently',async()=>{
    const request = (...args: string[]) => requestedUrl('opencode', ...args);
    expect(await request('level','L2')).toBe(base+'/tasks?level=L2&offset=0');
    expect(await request('level','L3','50')).toBe(base+'/tasks?level=L3&offset=50');
    expect(await request('task','target','10')).toBe(base+'/tasks/target?offset=10');
    expect(await request('versions','target','4')).toBe(base+'/tasks/target?versions=1&offset=4');
    expect(await request('revision','target','current')).toBe(base+'/tasks/target?revision=current');
    expect(await request('revision','target','before:tver_abc','4096')).toBe(base+'/tasks/target?revision=before%3Atver_abc&offset=4096');
  },15_000);

  it('uses stable cursors for list and detail pages without a numeric offset',async()=>{
    const cursor='-a_b'+'a'.repeat(24);
    for(const [command,path] of [
      [['level','L2'],'?level=L2&'],[['level','L3'],'?level=L3&'],[['task','target'],'/target?'],
      [['versions','target'],'/target?versions=1&'],[['revision','target','current'],'/target?revision=current&'],
    ] as const) {
      expect(await requestedUrl('claude',...command,'--cursor='+cursor)).toBe(base+'/tasks'+path+'cursor='+cursor);
    }
  },15_000);

  it('reports a changed live description without disabling other reads',async()=>{
    await cli('claude','task','target');
    errors.push('CONTEXT_DESCRIPTION_CHANGED');
    await expect(cli('claude','revision','target','current','--cursor='+'b'.repeat(28)))
      .rejects.toMatchObject({stderr:expect.stringContaining('The task description changed')});
    await cli('claude','versions','target');
    expect(grants).toBe(0);
    expect(reads.map(r=>r.token)).toEqual(Array(3).fill('Bearer '+token(0)));
  },15_000);

  it('refuses ambiguous task selectors and invalid offsets before contacting PCP',async()=>{
    for (const args of [
      ['history','sid','--task','a','--task','b'], ['history','sid','0','snap','c','--task','d'],
      ['level','L3','50','--cursor='+'x'.repeat(24)],['task','target','12','--cursor='+'y'.repeat(24)],
      ['revision','target','current','--cursor=short'],['level','L1','--cursor='+'a'.repeat(30)],
      ['history','sid','--task'], ['versions','target','-1'], ['revision','target'], ['revision','target','current','1.1'], ['title'],
    ]) await expect(cli('claude',...args)).rejects.toMatchObject({code:1});
    expect(reads).toHaveLength(0);
    expect(grants).toBe(0);
  },15_000);

  it('retries one changed scope and preserves automatic receipts across manual reads',async()=>{
    errors.push('CONTEXT_SCOPE_CHANGED');
    await cli('claude','task','target');
    expect(reads.map(r=>r.token)).toEqual(['Bearer '+token(0),'Bearer '+token(1)]);
    expect(reads.map(r=>r.url)).toEqual(Array(2).fill(base+'/tasks/target?offset=0'));
    expect(grants).toBe(1);
    await cli('claude','level','L1');
    expect((await state('claude')).seen).toBeUndefined();
    const first=await hook('claude');
    expectFullContext(first);
    expect(first).toContain('--task TASK_ID');
    expect(first).toContain('revision TASK_ID REVISION_ID [offset]');
    await cli('claude','versions','target');
    expect(await hook('claude')).toBe('');
    expect(reads.at(-1)).toMatchObject({l1:revision,rules});
  },15_000);

  it('never retries a snapshot or an ordinary denial and caps changed-scope recovery',async()=>{
    errors.push('CONTEXT_SCOPE_CHANGED');
    await expect(cli('opencode','history','sid','20','page','--task','target'))
      .rejects.toMatchObject({code:1,stderr:expect.stringContaining('snapshot has expired')});
    expect(reads).toHaveLength(1);
    expect(grants).toBe(0);
    expect((await state('opencode')).grant).toBeNull();
    await expectDenied(['CONTEXT_ACCOUNT_REQUIRED'], () => cli('claude','task','target'), 0);
    expect((await state('claude')).grant).toBeNull();
    await expectDenied(['CONTEXT_SCOPE_CHANGED','CONTEXT_SCOPE_CHANGED'], () => cli('claude','level','L3'), 2);
    expect(reads).toHaveLength(4);
  },15_000);

  it('makes a busy hook visible and defers its first L1 receipt until delivery',async()=>{
    const lock=stateFile('opencode')+'.lock';
    await writeFile(lock,String(process.pid));
    expect(await hook('opencode')).toContain('PCP is busy');
    expect(reads).toHaveLength(0);
    await unlink(lock);
    expect(await cli('opencode','title','Record fixture events')).toContain('First task brief');
    expect((await state('opencode')).seen).toBeUndefined();
    expect(await hook('opencode')).toContain('Published task rule');
    expect(await hook('opencode')).toBe('');
  },15_000);
});
