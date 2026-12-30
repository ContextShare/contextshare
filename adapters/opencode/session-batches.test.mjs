import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsPush, runSessionBatch, selectSessions } from './session-manager/lib/session-manager-batches.ts';

test('local, PCP and archive plans respect independent cursors before ordering and limiting', () => {
  const entry = (key, modified, fields) => ({key, modified, kind:'codex', fingerprint:'new', ...fields});
  const entries = [
    entry('local', 2, {imported:{}, pcp:{fingerprint:'old'}}),
    entry('remote', 3, {pcp:{fingerprint:'new'}}),
    entry('empty', 5, {emptyAt:'new'}),
    entry('missing', 9, {missing:true}),
    entry('edited', 7, {imported:{}, conflict:'rewritten', pcp:{fingerprint:'new'}}),
    entry('retried', 6, {emptyAt:'old', kind:'claude'}),
    entry('current', 8, {imported:{}, pcp:{fingerprint:'new'}}),
  ];
  const keys = (kind, options) => selectSessions(kind, entries, options).map(item => item.key);
  assert.deepEqual(keys('import'), ['edited','retried','remote']);
  assert.deepEqual(keys('import', {source:'codex', limit:2}), ['edited','remote']);
  assert.deepEqual(keys('push'), ['retried','empty','local']);
  assert.deepEqual(keys('push', {limit:1}), ['retried']);
  assert.equal(entries.filter(needsPush).length, keys('push').length);
  assert.deepEqual(keys('archive'), ['current','edited','retried','empty','remote','local']);
  assert.deepEqual(keys('archive', {source:'codex', limit:3}), ['current','edited','empty']);
  assert.equal(entries[0].key, 'local');
});

test('local imports count unchanged merges as skipped and preserve failures across cancellation', async () => {
  const planned = Array.from({length:24}, (_, i) => ({key:'entry-'+i, title:'x'.repeat(61)}));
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
    progress: (done, total, counts, title) => {
      assert.equal(title, `Importing ${done}/${total}: ${'x'.repeat(60)}`);
      progress.push([done, total, counts.failed]);
    },
    log() {},
  });
  assert.deepEqual(calls, planned.slice(0,22).map(entry => entry.key));
  assert.deepEqual(saves, [20,22]);
  assert.deepEqual(progress.slice(-3), [[20,24,0],[21,24,1],[22,24,1]]);
  assert.deepEqual(tally, {imported:16, merged:1, branched:1, skipped:2, empty:1, failed:1});
  assert.deepEqual(failures, [{key:'entry-19', error:'unreadable source'}]);
});

test('PCP pushes retain cursor status, response fields and errors in source order', async () => {
  const titles = [];
  const planned = ['a','b','c'].map(key => ({key, title:key.toUpperCase()}));
  const {tally, results} = await runSessionBatch('push', planned, {
    run: async ({key}) => {
      if (key === 'b') throw new Error('connection unavailable');
      return {key, status:key === 'a' ? 'up-to-date' : 'pushed', added:key === 'a' ? 0 : 3};
    },
    async save() {},
    progress: (done, total, counts, title) => titles.push(title),
    log() {},
  });
  assert.deepEqual(titles, ['Pushing 1/3: A','Pushing 2/3: B','Pushing 3/3: C']);
  assert.deepEqual(tally, {pushed:1, 'up-to-date':1, empty:0, failed:1});
  assert.deepEqual(results, [
    {key:'a', status:'up-to-date', added:0},
    {key:'b', status:'failed', error:'connection unavailable'},
    {key:'c', status:'pushed', added:3},
  ]);
});

test('a sync tool with no pending sessions still saves the scanned index', async () => {
  let saves = 0;
  const {tally, results} = await runSessionBatch('push', [], {
    run: assert.fail,
    progress: assert.fail,
    async save() { saves++; },
    log() {},
  });
  assert.equal(saves, 1);
  assert.equal(tally.pushed, 0);
  assert.deepEqual(results, []);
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
