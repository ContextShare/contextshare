import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Run the same command that Claude Code and OpenCode display. Jenkins mounts
// the core and Codex libraries read-only and all state lives in this fixture.
const run = promisify(execFile);
const base = '/api/v1/agent/context';
const adapters = {claude:randomUUID(),opencode:'ses_fixture1'};
type Adapter = keyof typeof adapters;
const revision = 'a'.repeat(64), rules = 'b'.repeat(64);
const token = (n:number) => 'pcpc_'+String(n).padStart(64,'0');
const expires = () => new Date(Date.now()+600_000).toISOString();

describe('shared context CLI for Claude Code and OpenCode', () => {
  let server:Server, dir:string, grants:number;
  const reads:Array<{url:string; token?:string; l1?:string; rules?:string}> = [];
  const errors:string[] = [];
  const stateFile = (adapter:Adapter) => join(dir,adapter,adapters[adapter]+'.json');
  const state = async (adapter:Adapter) => JSON.parse(await readFile(stateFile(adapter),'utf8'));

  beforeEach(async () => {
    dir=await mkdtemp(join(tmpdir(),'pcp-adapter-context-'));
    reads.length=errors.length=grants=0;
    server=createServer((req,res)=>{
      req.resume();
      const send = (value:unknown,status=200) => {
        res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
      };
      const url=req.url ?? '/';
      if (url==='/api/v1/plugin/lifecycle') return send({session_id:'home_session',task_id:'home'});
      if (url==='/api/v1/plugin/context-grants') return send({enabled:true,access_token:token(++grants),expires_at:expires()});
      if (!url.startsWith(base)) return send({},404);
      const l1=req.headers['x-pcp-l1-revision'] as string | undefined;
      const prior=req.headers['x-pcp-rules-revision'] as string | undefined;
      reads.push({url,token:req.headers.authorization,l1,rules:prior});
      const code=errors.shift();
      if (code) return send({code},403);
      if (req.headers['x-pcp-context-level']==='L1' || url.startsWith(base+'?level=L1')) {
        return send({level:'L1',task_id:'home',home_session_id:'home_session',
          revision,rules_revision:rules,unchanged:l1===revision,rules_unchanged:prior===rules,
          briefs:l1===revision ? [] : [{task_id:'home',description:'First task brief'}],sources:[],siblings:[],
          rules:prior===rules ? undefined : {status:'ready',text:'Published task rule'}});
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

  async function node(args:string[]) {
    const result=await run(process.execPath,args,{timeout:6_000,encoding:'utf8',
      env:{NODE_ENV:'test',PATH:process.env.PATH,PCP_INSTANCE_CONFIG:join(dir,'instance.json')}});
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toMatch(/pcpi_|pcpc_/);
    return result.stdout.trim();
  }
  function cli(adapter:Adapter,...args:string[]) {
    return node(['adapters/core/task-context-cli.mjs',adapter,adapters[adapter],...args]);
  }
  function hook(adapter:Adapter) {
    const input=JSON.stringify({adapter,id:adapters[adapter]});
    return node(['--input-type=module','--eval',
      "import {taskContext} from './adapters/core/task-context.mjs'; console.log(await taskContext("+input+") ?? '')"]);
  }

  it.each(['claude','opencode'] as const)('binds a first page and a cursor independently for %s', async adapter=>{
    const history=(...args:string[])=>cli(adapter,'history',...args);
    const source=base+'/sources/sid/messages?after=';
    expect(JSON.parse(await history('sid','--task','target')).url).toBe(source+'0&task_id=target');
    expect(JSON.parse(await history('--task=target','sid','20','frozen')).url).toBe(source+'20&snapshot=frozen&task_id=target');
    expect(JSON.parse(await history('sid','20','frozen','target')).url).toBe(source+'20&snapshot=frozen&task_id=target');
    expect(JSON.parse(await history('sid','0','','target')).url).toBe(source+'0&task_id=target');
    expect(JSON.parse(await history('sid')).url).toBe(source+'0');
    expect(grants).toBe(0);
  },15_000);

  it('pages discovery, task details, versions and long revisions independently',async()=>{
    const request = async (...args:string[]) => JSON.parse(await cli('opencode',...args)).url;
    expect(await request('level','L2')).toBe(base+'/tasks?level=L2&offset=0');
    expect(await request('level','L3','50')).toBe(base+'/tasks?level=L3&offset=50');
    expect(await request('task','target','10')).toBe(base+'/tasks/target?offset=10');
    expect(await request('versions','target','4')).toBe(base+'/tasks/target?versions=1&offset=4');
    expect(await request('revision','target','current')).toBe(base+'/tasks/target?revision=current');
    expect(await request('revision','target','before:tver_abc','4096')).toBe(base+'/tasks/target?revision=before%3Atver_abc&offset=4096');
  },15_000);

  it('refuses ambiguous task selectors and invalid offsets before contacting PCP',async()=>{
    for (const args of [
      ['history','sid','--task','a','--task','b'], ['history','sid','0','snap','c','--task','d'],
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
    expect(first).toContain('First task brief');
    expect(first).toContain('Published task rule');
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
    errors.push('CONTEXT_ACCOUNT_REQUIRED');
    await expect(cli('claude','task','target')).rejects.toMatchObject({code:1});
    expect(grants).toBe(0);
    errors.push('CONTEXT_SCOPE_CHANGED','CONTEXT_SCOPE_CHANGED');
    await expect(cli('claude','level','L3')).rejects.toMatchObject({code:1});
    expect(grants).toBe(1);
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
