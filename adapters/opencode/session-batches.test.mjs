import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSessionBatch } from './session-manager/lib/session-manager-batches.ts';

test('local imports count unchanged merges as skipped and preserve failures across cancellation', async () => {
  const planned = Array.from({length:24}, (_, i) => ({key:'entry-'+i}));
  const calls = [], saves = [], progress = [];
  const {tally, failures} = await runSessionBatch('import', planned, {
    run: async ({key}) => {
      calls.push(key);
      if (calls.length === 20) throw new Error('unreadable source');
      const status = ['empty','merged','branched','up-to-date','skipped'][calls.length-1] ?? 'imported';
      return {key, status};
    },
    aborted: () => calls.length === 22,
    save: async () => saves.push(calls.length),
    progress: (done, total, counts) => progress.push([done, total, counts.failed]),
    log() {},
  });
  assert.deepEqual(calls, planned.slice(0,22).map(entry => entry.key));
  assert.deepEqual(saves, [20,22]);
  assert.deepEqual(progress.slice(-3), [[20,24,0],[21,24,1],[22,24,1]]);
  assert.deepEqual(tally, {imported:16, merged:1, branched:1, skipped:2, empty:1, failed:1});
  assert.deepEqual(failures, [{key:'entry-19', error:'unreadable source'}]);
});

test('PCP pushes retain cursor status, response fields and errors in source order', async () => {
  const {tally, results} = await runSessionBatch('push', [{key:'a'},{key:'b'},{key:'c'}], {
    run: async ({key}) => {
      if (key === 'b') throw new Error('connection unavailable');
      return {key, status:key === 'a' ? 'up-to-date' : 'pushed', added:key === 'a' ? 0 : 3};
    },
    async save() {},
    log() {},
  });
  assert.deepEqual(tally, {pushed:1, 'up-to-date':1, empty:0, failed:1});
  assert.deepEqual(results, [
    {key:'a', status:'up-to-date', added:0},
    {key:'b', status:'failed', error:'connection unavailable'},
    {key:'c', status:'pushed', added:3},
  ]);
});

test('a failed index checkpoint stops before the next session', async () => {
  let calls = 0;
  await assert.rejects(runSessionBatch('push', Array.from({length:21}, () => ({key:'current'})), {
    run: async entry => { calls++; return {...entry, status:'pushed'}; },
    async save() { throw new Error('index unavailable'); },
    log() {},
  }), /index unavailable/);
  assert.equal(calls, 20);
});
