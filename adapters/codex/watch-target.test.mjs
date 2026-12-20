import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json, load } from './lib/instance.mjs';
import { ensureInstalledWatcher, selectWatchTarget } from './lib/watch-target.mjs';

async function fixture(t, old = '0.4.13', version = '0.4.14') {
  const stateDir = await mkdtemp(join(tmpdir(), 'pcp-watch-upgrade-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const lock = join(stateDir, 'watch.lock');
  const target = join(stateDir, 'watch-version.json');
  if (old) await atomic(target, JSON.stringify(old));
  const f = { stateDir, lock, target, elapsed: 0, owners: [], notices: 0 };
  f.switch = overrides => selectWatchTarget({ stateDir }, version, {
    timeout: 2_500, now: () => f.elapsed,
    alive: pid => { f.owners.push(pid); return true; },
    onWait: () => { f.notices++; },
    sleep: async ms => {
      assert.equal(await json(target), version);
      f.elapsed += ms;
      await f.afterTick?.();
    },
    ...overrides,
  });
  return f;
}

async function marketplace(f, version) {
  const root = join(f.stateDir,'marketplace');
  const name = 'personal-context-protocol';
  await atomic(join(root,'.agents','plugins','marketplace.json'),JSON.stringify({
    name,plugins:[{name:'contextshare',source:{source:'local',path:'./adapters/codex'}}],
  }));
  await atomic(join(root,'adapters','codex','.codex-plugin','plugin.json'),JSON.stringify({name:'contextshare',version}));
  return [{name,root}];
}

test('an enrolled upgrade waits for the previous watcher to release its own lock on every platform', async t => {
  const f = await fixture(t);
  await atomic(f.lock, '417');
  f.afterTick = async () => {
    assert.equal(await readFile(f.lock, 'utf8'), '417');
    if (f.elapsed >= 2_000) await unlink(f.lock); // synthetic watcher exits
  };
  assert.equal(await f.switch(), 'ready');
  assert.equal(f.notices, 1);
  assert.deepEqual(f.owners, [417, 417]);
  assert.equal(f.elapsed, 2_000);
  assert.equal(await json(f.target), '0.4.14');
});

test('an unmarked existing marketplace upgrade does not wait for or probe the replacement PID', async t => {
  const f = await fixture(t, null);
  await atomic(f.lock, '417');
  f.afterTick = () => atomic(f.lock, '912');
  assert.equal(await f.switch({ marketplaceChanged: true }), 'ready');
  assert.deepEqual(f.owners, [417]);
  assert.equal(await readFile(f.lock, 'utf8'), '912');
});

test('an unchanged target and a missing watcher require no wait', async t => {
  const f = await fixture(t,'0.4.14');
  await atomic(f.lock, '417');
  assert.equal(await f.switch(), 'ready');
  assert.equal(await f.switch({ marketplaceChanged: true }), 'ready');
  assert.equal(await readFile(f.lock, 'utf8'), '417');
  assert.deepEqual(f.owners, []);
  assert.equal(f.notices, 0);
  const absent = await fixture(t);
  assert.equal(await absent.switch(), 'ready');
  assert.deepEqual(absent.owners, []);
  await assert.rejects(readFile(absent.lock), { code: 'ENOENT' });
});

test('a registered marketplace hook advances a missing or old target without touching a running session',async t=>{
  for (const previous of [null,'0.4.9','0.4.19']) {
    const f=await fixture(t,previous,'0.4.20');
    const listing=await marketplace(f,'0.4.20');
    let probes=0;
    const run=()=>f.switch({fromHook:true,list:async()=>{probes++;return listing;}});
    const session=join(f.stateDir,'lifecycle','active.json');
    await atomic(session,JSON.stringify({status:'active',runId:'keep-this-run'}));
    await atomic(f.lock,'417');
    f.afterTick=async()=>{
      assert.equal(await readFile(f.lock,'utf8'),'417');
      await unlink(f.lock);
    };
    assert.equal(await run(),'ready');
    assert.equal(await json(f.target),'0.4.20');
    assert.equal(await run(),'ready');
    assert.equal(probes,1);
    assert.deepEqual(f.owners,[417]);
    assert.deepEqual(await json(session),{status:'active',runId:'keep-this-run'});
  }
});

test('cached hooks cannot reverse an explicit downgrade, race a second installer or replace a newer selection',async t=>{
  const f=await fixture(t,'0.4.20','0.4.19');
  assert.equal(await f.switch(),'ready'); // Explicit installer rollback.
  const cached=list=>selectWatchTarget(f,'0.4.20',{fromHook:true,list});
  const old=await marketplace(f,'0.4.19');
  assert.equal(await cached(async()=>old),'superseded');
  const newer=await marketplace(f,'0.4.20');
  assert.equal(await cached(async()=>{
    // Even writing the same value is a fresh selection while Codex lists marketplaces.
    await atomic(f.target,JSON.stringify('0.4.19'));
    return newer;
  }),'superseded');
  assert.equal(await json(f.target),'0.4.19');
  await atomic(f.target,JSON.stringify('0.4.21'));
  let queried=false;
  assert.equal(await cached(async()=>{queried=true;return newer;}),'superseded');
  assert.equal(queried,false);
  assert.equal(await json(f.target),'0.4.21');
});

test('missing or ambiguous marketplace records leave the installer target intact',async t=>{
  const f=await fixture(t,'0.4.19','0.4.20');
  const listing=await marketplace(f,'0.4.20');
  for (const list of [async()=>[],async()=>[...listing,...listing],async()=>{throw Error('unavailable');}]) {
    assert.equal(await f.switch({fromHook:true,list}),'superseded');
    assert.equal(await json(f.target),'0.4.19');
  }
  const fresh=await fixture(t,null,'0.4.20');
  assert.equal(await fresh.switch({fromHook:true,list:async()=>[]}), 'ready');
  await assert.rejects(readFile(fresh.target),{code:'ENOENT'});
});

test('stale and malformed locks are left untouched and no malformed PID is probed', async t => {
  const stale = await fixture(t);
  await atomic(stale.lock, '417');
  assert.equal(await stale.switch({ alive: pid => { assert.equal(pid, 417); return false; } }), 'ready');
  assert.equal(await readFile(stale.lock, 'utf8'), '417');
  assert.equal(stale.notices, 0);
  for (const value of ['', '0', '-1', '0x42', '4294967296']) {
    const f = await fixture(t);
    await atomic(f.lock, value);
    assert.equal(await f.switch(), 'pending');
    assert.deepEqual(f.owners, []);
    assert.equal(await readFile(f.lock, 'utf8'), value);
  }
});

test('timeout preserves the owner and a concurrent installer keeps its own version request', async t => {
  const f = await fixture(t);
  await atomic(f.lock, '417');
  assert.equal(await f.switch(), 'pending');
  assert.equal(f.elapsed, 2_500);
  assert.equal(f.notices, 1);
  assert.equal(await readFile(f.lock, 'utf8'), '417');
  const other = await fixture(t);
  await atomic(other.lock, '417');
  other.afterTick = () => atomic(other.target, JSON.stringify('0.4.15'));
  assert.equal(await other.switch(), 'superseded');
  assert.equal(await json(other.target), '0.4.15');
  assert.equal(await readFile(other.lock, 'utf8'), '417');
});

async function enrolled(t) {
  const f = await fixture(t);
  const config = join(f.stateDir, 'private config.json');
  await atomic(config, JSON.stringify({ baseUrl: 'https://fixture.invalid', token: 'pcpi_' + 'b'.repeat(64),
    codexHome: f.stateDir, stateDir: f.stateDir }));
  f.cfg = await load(config);
  f.settings = join(f.stateDir, 'settings.json');
  f.save = patch => atomic(f.settings, JSON.stringify({ instance_id: 'pin_fixture', device_id: 'device',
    config: { sync_enabled: true }, purpose: 'upload', client_type: 'plugin', ...patch }));
  await f.save();
  assert.equal(await f.switch(), 'ready');
  f.launches = [];
  f.start = overrides => ensureInstalledWatcher(f.cfg, '0.4.14', {
    now: () => f.elapsed, timeout: 1_500, alive: pid => pid === 912,
    launch: (...args) => {
      f.launches.push(args);
      const child = new EventEmitter();
      child.unref = () => { f.detached = true; };
      f.child = child;
      return child;
    },
    sleep: async ms => { f.elapsed += ms; await f.tick?.(); },
    ...overrides,
  });
  return f;
}

test('enrolled installer restarts a missing watcher once and verifies the live owner across reinstalls', async t => {
  const f = await enrolled(t);
  f.tick = async () => {
    if (f.elapsed === 200) await atomic(f.lock, '912');
  };
  assert.equal(await f.start(), 'running');
  assert.equal(f.elapsed, 400);
  assert.equal(await f.start(), 'running');
  assert.equal(f.launches.length, 1);
  const [[executable, args, options]] = f.launches;
  assert.equal(executable, process.execPath);
  assert.ok(args[0].endsWith(join('bin','pcp-instance.mjs')));
  assert.deepEqual(args.slice(1), ['watch', '--config', f.cfg.configFile]);
  assert.deepEqual(options, {detached: true, stdio: 'ignore', windowsHide: true});
  assert.equal(f.detached, true);
  assert.equal(await readFile(f.lock, 'utf8'), '912');
});

test('inactive, scoped or changed enrollment cannot start background uploads', async t => {
  const f = await enrolled(t);
  for (const patch of [{config:{sync_enabled:false}}, {purpose:'resume'}, {session_id:'ses_bound'},
    {client_type:'manual'}, {instance_id:null}, {device_id:null}]) {
    await f.save(patch);
    assert.equal(await f.start(), 'inactive');
  }
  await unlink(f.settings);
  assert.equal(await f.start(), 'inactive');
  await f.save({});
  await atomic(f.target, JSON.stringify('0.4.13'));
  assert.equal(await f.start(), 'superseded');
  await atomic(f.target, JSON.stringify('0.4.14'));
  await atomic(f.cfg.configFile, JSON.stringify({...f.cfg,baseUrl:'https://changed.invalid'}));
  assert.equal(await f.start(), 'superseded');
  assert.equal(f.launches.length, 0);
});

test('watcher startup tolerates a competing hook and never takes over its lock', async t => {
  const f = await enrolled(t);
  await atomic(f.lock, '417');
  f.tick = async () => {
    if (f.elapsed !== 200) return;
    assert.equal(await readFile(f.lock, 'utf8'), '417');
    await atomic(f.lock, '912');
    f.child.emit('exit', 0);
  };
  assert.equal(await f.start(), 'running');
  assert.equal(f.launches.length, 1);
  assert.equal(await readFile(f.lock, 'utf8'), '912');
});

test('installer cannot report success after spawn failure, lock timeout, or a superseding selection', async t => {
  for (const event of ['error','exit']) {
    const f = await enrolled(t);
    f.tick = () => f.child.emit(event);
    assert.equal(await f.start(), 'failed');
    assert.equal(f.launches.length, 1);
  }
  const stuck = await enrolled(t);
  await atomic(stuck.lock, '-1');
  assert.equal(await stuck.start({alive: () => assert.fail('invalid PID')}), 'pending');
  assert.equal(stuck.launches.length, 0);
  assert.equal(await readFile(stuck.lock,'utf8'), '-1');
  const other = await enrolled(t);
  other.tick = () => atomic(other.target, JSON.stringify('0.4.15'));
  assert.equal(await other.start(), 'superseded');
  assert.equal(other.launches.length, 1);
});
