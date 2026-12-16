import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json } from './lib/instance.mjs';
import { selectWatchTarget } from './lib/watch-target.mjs';

async function fixture(t, old = '0.4.13') {
  const stateDir = await mkdtemp(join(tmpdir(), 'pcp-watch-upgrade-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const lock = join(stateDir, 'watch.lock');
  const target = join(stateDir, 'watch-version.json');
  if (old) await atomic(target, JSON.stringify(old));
  const f = { lock, target, elapsed: 0, owners: [], notices: 0 };
  f.switch = overrides => selectWatchTarget({ stateDir }, '0.4.14', {
    platform: 'win32', timeout: 2_500, now: () => f.elapsed,
    alive: pid => { f.owners.push(pid); return true; },
    onWait: () => { f.notices++; },
    sleep: async ms => {
      assert.equal(await json(target), '0.4.14');
      f.elapsed += ms;
      await f.afterTick?.();
    },
    ...overrides,
  });
  return f;
}

test('an enrolled Windows upgrade waits for the previous watcher to release its own lock', async t => {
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

test('an unchanged target, a Linux upgrade and a missing watcher require no wait', async t => {
  const f = await fixture(t);
  await atomic(f.lock, '417');
  assert.equal(await f.switch({ platform: 'linux' }), 'ready');
  assert.equal(await f.switch({ marketplaceChanged: true }), 'ready');
  assert.equal(await readFile(f.lock, 'utf8'), '417');
  assert.deepEqual(f.owners, []);
  assert.equal(f.notices, 0);
  const absent = await fixture(t);
  assert.equal(await absent.switch(), 'ready');
  assert.deepEqual(absent.owners, []);
  await assert.rejects(readFile(absent.lock), { code: 'ENOENT' });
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
