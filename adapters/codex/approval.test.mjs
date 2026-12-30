import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { link, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { waitForApproval } from './lib/approval.mjs';
import { command, hash, question as parseQuestion } from './lib/approval-input.mjs';

test('the bundled ContextShare decision skill provides a question accepted by the waiter', () => {
  const skill = readFileSync(new URL('./skills/contextshare-approval/SKILL.md', import.meta.url), 'utf8');
  const example = skill.split('```json')[1].split('```')[0];
  const parsed = parseQuestion(JSON.parse(example));
  assert.ok(parsed.options.some(option => option.id === parsed.recommended_id));
});

const secret = 'pcpi_' + 'a'.repeat(64);
const save = (path, data) => writeFile(path, JSON.stringify(data), { mode: 0o600 });
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const response = (data, status = 200) => Response.json(data, { status });

async function fixture(t, baseUrl = 'https://pcp.example') {
  const root = await mkdtemp(join(tmpdir(), 'pcp-approval-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.now();
  const native = randomUUID();
  const id = randomUUID();
  const run_id = randomUUID();
  const device_id = 'test-device';
  const settings = { instance_id: 'fixture', device_id, config: { sync_enabled: true } };
  const configFile = join(root, 'instance.json');
  const statePath = join(root, 'lifecycle', native + '.json');
  const state = { instanceId: settings.instance_id, baseUrl, status: 'active',
    taskId: 'tsk_one', remoteId: 'ses_one', runId: run_id, externalKey: device_id + ':codex:' + native };
  await mkdir(join(root, 'lifecycle'));
  await save(configFile, { baseUrl, stateDir: root, token: secret });
  await save(join(root, 'settings.json'), settings);
  await save(statePath, state);
  const ask = { id, expires_at: new Date(now + 120000).toISOString(), question: {
    title: 'Which implementation?', where: 'Results panel', why: 'Ordering determines pagination.',
    how: 'Compare query plans.', context: 'Keyword search.', impact: 'normal', urgency: 'normal',
    options: [{ id: 'pg', label: 'Postgres', advantage: 'Built in', drawback: 'Less ranking', confidence: 0.7 },
      { id: 'idx', label: 'Index', advantage: 'Fast', drawback: 'Cost', confidence: 0.3 }], recommended_id: 'pg',
  } };
  const path = join(root, 'ask.json');
  const revisePath = join(root, 'revise.json');
  await save(path, ask);
  const revise = { id, revision: 1, response: 'We can build it incrementally.',
    question: { ...ask.question, title: 'How should we implement pagination first?' } };
  await save(revisePath, revise);
  const item = { ...ask, revision: 1, native_id: native, device_id, agent: 'codex', project_id: null,
    run_id, session_id: state.remoteId, task_id: state.taskId, state: 'open', decision: null, clarification: null };
  const decision = { id: randomUUID(), choice_id: 'idx', reason: 'Ranking matters.', at: new Date(now).toISOString() };
  const calls = [];
  const progress = [];
  const f = { root, state, statePath, configFile, settings, now, native, id, item, decision, ask, path, revise, revisePath, calls, progress,
    wait: ['wait', '--file', path], retry: ['wait', '--id', id], update: ['revise', '--file', revisePath],
    receipt: join(root, 'approvals', id + '.json') };
  f.reply = body => {
    switch (body.action) {
      case 'heartbeat': return { session_id: state.remoteId, task_id: state.taskId, external_key: state.externalKey,
        lease: { run_id, expires_at: new Date(f.now + 65000).toISOString() } };
      case 'create': item.question = body.question; break;
      case 'revise': Object.assign(item, { revision: body.revision + 1, question: body.question, state: 'open', clarification: null }); break;
      case 'poll': Object.assign(item, { state: 'answered', decision }); break;
      case 'consume': item.state = 'claimed'; break;
      case 'ack': item.state = 'consumed'; break;
      case 'cancel': item.state = 'cancelled'; break;
      default: throw new Error('Fixture cannot reply: PCP Approval / route - unknown action');
    }
    return { item };
  };
  f.run = (args, handle, sleep = async ms => { f.now += ms; }) => waitForApproval(args, {
    native, configFile, sleep, now: () => f.now, platform: f.platform,
    progress: event => { progress.push(event); f.onProgress?.(event); },
    request: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, init, body });
      const override = await handle?.(body);
      return override ?? response(f.reply(body));
    },
  });
  f.actions = () => calls.map(c => c.body.action);
  return f;
}

async function windowsPrompt(f) {
  f.platform = 'win32';
  const dir = join(f.root, 'windows-presence');
  await mkdir(join(dir, 'activity'), { recursive: true });
  const path = join(dir, 'activity', f.native + '.json');
  const stamp = join(dir, 'waits', f.native + '.json');
  const run = randomUUID();
  const activity = { run, activity: 'working', windows: { baseUrl: f.state.baseUrl,
    instanceId: f.settings.instance_id, deviceId: f.settings.device_id } };
  await save(path, activity);
  return { path, stamp, run, activity };
}

test('only a verified open Approval stamps the original Windows prompt without storing question text', async t => {
  const f = await fixture(t);
  const { path, stamp, run, activity } = await windowsPrompt(f);
  let polls = 0;
  await f.run(f.wait, async body => {
    if (body.action === 'create') await assert.rejects(read(stamp), { code: 'ENOENT' });
    if (body.action === 'poll' && ++polls <= 6) {
      if (polls === 1) await save(path, { ...activity, run: randomUUID() });
      return response({ item: f.item });
    }
  });
  assert.deepEqual(await read(stamp), { run, writer: f.state.runId, session: f.state.remoteId,
    at: f.now - 4_000, expires: f.now - 4_000 + 65_000 });
});

test('an invalid writer heartbeat cannot keep Windows activity alive', async t => {
  const f = await fixture(t);
  f.platform = 'win32';
  const dir = join(f.root, 'windows-presence');
  await mkdir(join(dir, 'activity'), { recursive: true });
  await save(join(dir, 'activity', f.native + '.json'), { run: randomUUID(), activity: 'working',
    windows: { baseUrl: f.state.baseUrl, instanceId: f.settings.instance_id, deviceId: f.settings.device_id } });
  await assert.rejects(f.run(f.wait, body => {
    if (body.action === 'heartbeat') return response({ ...f.reply(body), session_id: 'ses_wrong' });
  }), /HEARTBEAT_MISMATCH/);
  await assert.rejects(read(join(dir, 'waits', f.native + '.json')), { code: 'ENOENT' });
});

test('explicit waiter heartbeats the active run without starting one, then emits the chosen option once', async t => {
  const f = await fixture(t);
  let polls = 0;
  const result = await f.run(f.wait, body => {
    if (body.action === 'poll' && ++polls <= 6) return response({ item: f.item });
  });
  assert.deepEqual(result, { id: f.id, revision: 1, event: 'decision', decision_id: f.decision.id,
    choice_id: 'idx', reason: f.decision.reason });
  assert.deepEqual(f.actions().filter(action => action !== 'poll'), ['heartbeat', 'create', 'heartbeat', 'consume', 'ack']);
  assert.equal(f.progress.length, 2);
  assert.ok(f.progress.every(event => !('approval_folder' in event)));
  assert.deepEqual(f.calls[1].body.capabilities, ['decision.wait.v1', 'decision.clarify.v1']);
  for (const { url, init, body } of f.calls) {
    assert.equal(url, 'https://pcp.example/api/v1/plugin/' + (body.action === 'heartbeat' ? 'lifecycle' : 'approvals'));
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer ' + secret);
    assert.equal(body.native_id, f.native);
    assert.equal(body.run_id, f.state.runId);
    if (body.action !== 'heartbeat') {
      assert.equal(body.task_id, f.state.taskId);
      assert.equal(body.session_id, f.state.remoteId);
      assert.equal(body.id, f.id);
    }
    if (['consume', 'ack'].includes(body.action)) assert.equal(body.decision_id, f.decision.id);
  }
  const previous = f.calls.length;
  const retry = await f.run(f.retry);
  assert.deepEqual(retry, { event: 'reconcile', id: f.id, revision: 1, decision_id: f.decision.id });
  assert.equal(f.calls.length, previous);
  const persisted = JSON.stringify([await read(f.receipt), await read(f.receipt + '.sealed'), f.progress]);
  for (const value of [secret, f.ask.question.title, f.decision.reason]) assert.equal(persisted.includes(value), false);
});

test('waiting links follow verification and the journal write for each open revision', async t => {
  const f = await fixture(t);
  const announced = [];
  f.onProgress = event => {
    // Inspect the on-disk record at the exact instant the CLI could print the link.
    const journal = JSON.parse(readFileSync(f.receipt, 'utf8'));
    assert.equal(event.event, 'waiting');
    assert.equal(event.id, f.id);
    assert.equal(event.board, 'https://pcp.example/approvals?id=' + f.id);
    assert.equal(journal.phase, 'waiting');
    announced.push([f.actions().at(-1), journal.revision]);
  };
  await assert.rejects(f.run(f.wait, body => body.action === 'create' ?
    response({ item: { ...f.item, task_id: 'wrong' } }) : undefined), /STALE_OR_MISBOUND_REPLY/);
  assert.deepEqual(f.progress, []);
  const first = await f.run(f.wait, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'clarification', clarification: 'Why?' } }) : undefined);
  assert.equal(first.event, 'clarification');
  await assert.rejects(f.run(f.update, body => body.action === 'revise' ?
    response({ item: { ...f.item, revision: 2 } }) : undefined), /QUESTION_CHANGED/);
  assert.deepEqual(announced, [['create', 1]]);
  assert.equal((await f.run(f.update)).event, 'decision');
  assert.deepEqual(announced, [['create', 1], ['revise', 2]]);
});

test('a resumed wait announces only after a verified open poll', async t => {
  const f = await fixture(t);
  await f.run(f.wait, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'offline' } }) : undefined);
  f.progress.length = 0;
  const offline = await f.run(f.retry, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'offline' } }) : undefined);
  assert.equal(offline.event, 'local_action_required');
  assert.deepEqual(f.progress, []);
  let open = true;
  f.onProgress = () => assert.equal(f.actions().at(-1), 'poll');
  const result = await f.run(f.retry, body => {
    if (body.action === 'poll' && open) {
      open = false;
      return response({ item: f.item });
    }
  });
  assert.equal(result.event, 'decision');
  assert.equal(f.progress.length, 1);
  assert.equal((await f.run(f.retry)).event, 'reconcile');
  assert.equal(f.progress.length, 1);
});

test('clarification is data only and a revised answer uses the same request at the next revision', async t => {
  const f = await fixture(t);
  const result = await f.run(f.wait, body => {
    if (body.action === 'poll') {
      return response({ item: { ...f.item, state: 'clarification', clarification: 'What about ' + secret + '?' } });
    }
  });
  assert.equal(result.event, 'clarification');
  assert.ok(!result.text.includes(secret));
  assert.deepEqual(f.actions(), ['heartbeat', 'create', 'poll']);
  const updated = await f.run(f.update);
  assert.equal(updated.revision, 2);
  assert.equal(updated.event, 'decision');
  assert.equal(f.calls.find(c => c.body.action === 'revise').body.response, f.revise.response);
  assert.deepEqual(f.calls.slice(-3).map(c => c.body.revision), [2, 2, 2]);
});

test('a clarification can name an older card without changing the active request or revision', async t => {
  const f = await fixture(t);
  const source = {revision:1, label:'2.1', question:f.ask.question};
  await f.run(f.wait,body=>body.action==='poll' ?
    response({item:{...f.item,state:'clarification',clarification:'Keep the original scope.'}}) : undefined);
  const branch = await f.run(f.update,body=>body.action==='poll' ?
    response({item:{...f.item,state:'clarification',revision_label:'2.2',
      clarification:'Use the other layout.',clarification_source:source}}) : undefined);
  assert.equal(branch.revision,2);
  assert.equal(branch.revision_label,'2.2');
  assert.equal(branch.clarification_source.label,'2.1');
  assert.equal(branch.clarification_source.question.title,f.ask.question.title);
  assert.notEqual(branch.clarification_source.question.title,f.item.question.title);
  assert.equal(f.actions().includes('consume'),false);
  await save(f.revisePath,{...f.revise,revision:2,response:'Using the original layout.'});
  const decision = await f.run(f.update);
  assert.equal(decision.revision,3);
  assert.deepEqual(f.calls.slice(-3).map(c=>c.body.revision),[3,3,3]);
});

test('a fresh branch pins both source fields and cannot reuse its parent request', async t => {
  const f = await fixture(t);
  const source_id = randomUUID();
  for (const invalid of [{source_id},{source_revision:1},{source_id:f.id,source_revision:1},
    {source_id,source_revision:0},{source_id,source_revision:1.5},{source_id,source_revision:33}]) {
    await save(f.path,{...f.ask,...invalid});
    await assert.rejects(f.run(f.wait),/INVALID_BRANCH_SOURCE/);
  }
  assert.deepEqual(f.actions(),[]);
  await save(f.path,{...f.ask,source_id,source_revision:2});
  const result = await f.run(f.wait,body=>{
    if (body.action==='create') f.item.revision_label='2.1.1';
  });
  const created = f.calls.find(c=>c.body.action==='create').body;
  assert.equal(created.source_id,source_id);
  assert.equal(created.source_revision,2);
  assert.equal(result.revision,1);
  assert.equal(result.revision_label,'2.1.1');
  assert.equal(result.choice_id,'idx');
});

test('reject invalid display labels, unknown revisions and secrets in historical cards', async t => {
  for (const field of [{revision:2},{label:'2.0'},{label:'1..1'},{label:null},{question:{}}]) {
    const f = await fixture(t);
    const src = {revision:1,label:'1',question:f.ask.question,...field};
    await assert.rejects(f.run(f.wait,body=>body.action==='poll' ?
      response({item:{...f.item,state:'clarification',clarification:'Why?',clarification_source:src}}) : undefined),
      /INVALID_(BRANCH_SOURCE|REVISION_LABEL|IMPACT_OR_URGENCY)/);
    assert.equal(f.actions().includes('consume'),false);
  }
  const f = await fixture(t);
  const token = 'pcp_cgpt_'+'b'.repeat(64);
  const src = {revision:1,label:'1',question:{...f.ask.question,where:token}};
  await assert.rejects(f.run(f.wait,body=>body.action==='poll' ?
    response({item:{...f.item,state:'clarification',clarification:'Why?',clarification_source:src}}) : undefined),
    /REDACT_QUESTION_BEFORE_SENDING/);
});

test('after losing responses retries use identical request IDs, question digests and decision IDs', async t => {
  for (const phase of ['create', 'consume', 'ack']) {
    const f = await fixture(t);
    await assert.rejects(f.run(f.wait, body => {
      if (body.action === phase) {
        f.reply(body);
        throw new TypeError('Lost network response');
      }
    }), /NETWORK_OR_RESPONSE_FAILURE/);
    const attempts = f.calls.filter(c => c.body.action === phase);
    assert.equal(attempts.length, 3);
    assert.ok(attempts.every(c => c.init.body === attempts[0].init.body));
    if (phase === 'create') {
      await assert.rejects(f.run(f.retry), /RETRY_ORIGINAL_FILE/);
      assert.deepEqual(f.progress, []);
    }
    const resumed = await f.run(phase === 'create' ? f.wait : f.retry);
    assert.equal(resumed.event, 'decision');
    assert.equal(resumed.decision_id, f.decision.id);
    assert.equal(f.calls.filter(c => c.body.action === phase).at(-1).init.body, attempts[0].init.body);
    assert.equal((await f.run(f.retry)).event, 'reconcile');
  }
});

test('a confirmed wait survives a restart across a due heartbeat and delivers only once', async t => {
  const f = await fixture(t);
  const start = f.now;
  let polls = 0;
  const result = await f.run(f.wait, body => {
    if (body.action === 'poll' && ++polls === 1) return response({ item: f.item });
    if (f.now === start || f.now >= start + 25_000) return;
    if (body.action === 'heartbeat') return response({}, 503);
    if (polls === 3) throw new TypeError('fetch failed');
    return response({}, polls % 2 ? 504 : 502);
  });
  assert.equal(result.event, 'decision');
  assert.equal(result.decision_id, f.decision.id);
  assert.equal(f.now - start, 25_000); // First open poll, then 21 seconds of downtime.
  assert.ok(f.actions().filter(a => a === 'heartbeat').length > 4);
  assert.deepEqual(f.actions().filter(a => !['poll', 'heartbeat'].includes(a)), ['create', 'consume', 'ack']);
  assert.equal(f.progress.length, 1);
  assert.equal((await f.run(f.retry)).event, 'reconcile');
});

test('sustained restart failures exhaust one budget even if a heartbeat succeeds', async t => {
  const f = await fixture(t);
  const { stamp } = await windowsPrompt(f);
  const start = f.now;
  await assert.rejects(f.run(f.wait, body => body.action === 'poll' ? response({}, 502) : undefined), /POLL_HTTP_502/);
  assert.ok(f.now - start >= 18_000 && f.now - start <= 25_000);
  assert.deepEqual(f.actions().filter(a => a !== 'poll'), ['heartbeat', 'create', 'heartbeat']);
  assert.equal(f.progress.length, 1);
  assert.equal((await read(stamp)).at, start);
  assert.equal((await read(f.receipt)).phase, 'waiting');
  assert.equal((await f.run(f.retry)).event, 'decision');
  assert.equal(f.actions().filter(a => a === 'create').length, 1);

  const initial = await fixture(t);
  await assert.rejects(initial.run(initial.wait, () => response({}, 502)), /HEARTBEAT_HTTP_502/);
  assert.deepEqual(initial.actions(), ['heartbeat', 'heartbeat', 'heartbeat']);
});

test('recovery stops on changed authority, explicit local fallback or an offline poll', async t => {
  for (const failure of ['BINDING_CHANGED', 'LOCAL_ACTION_REQUIRED', 'SESSION_LOCK_REQUIRED', 'offline']) {
    const f = await fixture(t);
    let polls = 0;
    const wait = f.run(f.wait, async body => {
      if (body.action !== 'poll' || ++polls > 4) return;
      if (polls < 4) return response({}, 502);
      if (failure === 'offline') return response({ item: { ...f.item, state: 'offline' } });
      if (failure === 'BINDING_CHANGED') {
        await save(f.statePath, { ...f.state, runId: randomUUID() });
        return response({}, 504);
      }
      return response({ code: failure }, 503);
    });
    if (failure === 'offline') assert.equal((await wait).cause, 'offline');
    else await assert.rejects(wait, new RegExp(failure));
    assert.equal(polls, 4);
    assert.ok(!f.actions().includes('consume'));
  }
});

test('recovery cannot outlast the question or accept a heartbeat after the last verified lease', async t => {
  const f = await fixture(t);
  const until = f.now + 8_000;
  f.ask.expires_at = f.item.expires_at = new Date(until).toISOString();
  await save(f.path, f.ask);
  await assert.rejects(f.run(f.wait, body => body.action === 'poll' ? response({}, 503) : undefined), /QUESTION_EXPIRED/);
  assert.equal(f.now, until);

  const late = await fixture(t);
  const expiry = late.now + 22_000;
  let beats = 0;
  await assert.rejects(late.run(late.wait, body => {
    if (body.action === 'poll') return response({ item: late.item });
    if (body.action !== 'heartbeat') return;
    if (++beats === 1) {
      const result = late.reply(body);
      result.lease.expires_at = new Date(expiry).toISOString();
      return response(result);
    }
    if (beats === 2) return response({}, 502);
    late.now = expiry;
  }), /WRITER_LEASE_EXPIRED/);
  assert.equal(beats, 3);
  assert.equal(late.progress.length, 1);
});

test('a concurrent winner on a rejected revision remains available on the original revision', async t => {
  const f = await fixture(t);
  await f.run(f.wait, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'clarification', clarification: 'Why?' } }) : undefined);
  await assert.rejects(f.run(f.update, body => body.action === 'revise' ? response({}, 409) : undefined), /REVISE_HTTP_409/);
  const result = await f.run(f.retry);
  assert.equal(result.revision, 1);
  assert.equal(result.event, 'decision');
});

test('reposting an interrupted clarification response preserves its revision and content', async t => {
  const f = await fixture(t);
  await f.run(f.wait, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'clarification', clarification: 'Why?' } }) : undefined);
  await assert.rejects(f.run(f.update, body => {
    if (body.action === 'revise') {
      f.reply(body);
      return response({}, 503);
    }
  }), /REVISE_HTTP_503/);
  assert.equal(f.progress.length, 1);
  assert.equal((await read(f.receipt)).revision, 1);
  const result = await f.run(f.update);
  assert.equal(result.revision, 2);
  const replies = f.calls.filter(c => c.body.action === 'revise');
  assert.equal(replies.length, 4);
  assert.ok(replies.every(reply => reply.init.body === replies[0].init.body));
});

test('a recovered journal cannot emit an existing sealed answer or a foreign remote claim', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run(f.wait, body => body.action === 'poll' ?
    response({ item: { ...f.item, state: 'claimed', decision: f.decision } }) : undefined), /RECONCILE_LOCALLY/);
  assert.ok(!f.actions().includes('ack'));
  const before = f.calls.length;
  await save(f.receipt + '.sealed', { id: f.id, revision: 1, decision_id: f.decision.id });
  await assert.rejects(f.run(f.retry), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
  assert.equal(f.calls.length, before);
  assert.equal((await read(f.receipt + '.sealed')).decision_id, f.decision.id);
});

test('a receipt written during acknowledgement prevents delivery and repairs a lagging journal on retry', async t => {
  const f = await fixture(t);
  const receipt = { id: f.id, revision: 1, decision_id: f.decision.id };
  const file = f.receipt + '.sealed';
  await assert.rejects(f.run(f.wait, async body => {
    if (body.action === 'ack') await save(file, receipt);
  }), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
  const before = f.calls.length;
  const journal = await read(f.receipt);
  assert.equal(journal.phase, 'acking');
  f.now += 150000;
  assert.deepEqual(await f.run(f.retry), { event: 'reconcile', ...receipt });
  assert.deepEqual(await read(f.receipt), { ...journal, phase: 'sealed' });
  assert.deepEqual(await f.run(f.wait), { event: 'reconcile', ...receipt });
  assert.deepEqual(await read(file), receipt);
  assert.equal(f.calls.length, before);
});

test('partial or conflicting receipts and a missing final receipt stop recovery before a request', async t => {
  const f = await fixture(t);
  await f.run(f.wait);
  const before = f.calls.length;
  const file = f.receipt + '.sealed';
  const receipt = await read(file);
  const journal = await read(f.receipt);
  const invalid = ['', '{"id":', 'null', JSON.stringify({ id: f.id, decision_id: f.decision.id }),
    JSON.stringify({ ...receipt, id: randomUUID() }), JSON.stringify({ ...receipt, revision: 2 }),
    JSON.stringify({ ...receipt, decision_id: randomUUID() }), JSON.stringify({ ...receipt, choice_id: 'idx' })];
  for (const phase of ['acking', 'sealed']) {
    await save(f.receipt, { ...journal, phase });
    for (const raw of invalid) {
      await writeFile(file, raw);
      await assert.rejects(f.run(f.retry), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
      assert.equal(await readFile(file, 'utf8'), raw);
      assert.deepEqual(await read(f.receipt), { ...journal, phase });
    }
  }
  await rm(file);
  await assert.rejects(f.run(f.retry), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
  assert.equal(f.calls.length, before);
});

test('an orphaned receipt blocks both a fresh create and a retry', async t => {
  const f = await fixture(t);
  await f.run(f.wait);
  const before = f.calls.length;
  const file = f.receipt + '.sealed';
  const receipt = await read(file);
  await rm(f.receipt);
  await assert.rejects(f.run(f.wait), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
  await assert.rejects(f.run(f.retry), /DELIVERY_UNCERTAIN_RECONCILE_LOCALLY/);
  assert.deepEqual(await read(file), receipt);
  assert.equal(f.calls.length, before);
});

test('an identical UUID on a changed question fails before transmitting another create', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run(f.wait, body => body.action === 'create' ?
    response({ code: 'LOCAL_ACTION_REQUIRED' }, 503) : undefined), /LOCAL_ACTION_REQUIRED/);
  assert.deepEqual(f.progress, []);
  await save(f.path, { ...f.ask, question: f.revise.question });
  await assert.rejects(f.run(f.wait), /REQUEST_CONTENT_CHANGED/);
  assert.deepEqual(f.actions(), ['heartbeat', 'create']);
});

test('credential rotation and historical mixed-case native identity survive the same run', async t => {
  const f = await fixture(t);
  f.item.native_id = f.native.toUpperCase();
  f.state.externalKey = f.item.device_id + ':codex:' + f.item.native_id;
  await save(f.statePath, f.state);
  const rotated = 'pcpi_' + 'b'.repeat(64);
  const result = await f.run(f.wait, async body => {
    if (body.action === 'create') await save(f.configFile, { ...await read(f.configFile), token: rotated });
  });
  assert.equal(result.event, 'decision');
  assert.equal(f.calls[2].init.headers.authorization, 'Bearer ' + rotated);
});

test('replies for a different binding, question, option, revision or expiry never release a choice', async t => {
  const f = await fixture(t);
  for (const patch of [{ native_id: randomUUID() }, { task_id: 'tsk_else' }, { session_id: 'ses_else' },
    { run_id: randomUUID() }, { project_id: 'prj_new' }, { device_id: 'other' }, { agent: 'other' },
    { revision: 3 }, { expires_at: new Date(f.now + 1000).toISOString() }, { id: randomUUID() },
    { question: f.revise.question }, { decision: { ...f.decision, choice_id: 'invalid' } }]) {
    await assert.rejects(f.run(f.wait, body => body.action === 'poll' ?
      response({ item: { ...f.item, state: 'answered', decision: f.decision, ...patch } }) : undefined),
    /STALE_OR_MISBOUND_REPLY|QUESTION_CHANGED|INCONSISTENT_DECISION/);
  }
  assert.ok(!f.actions().includes('consume'));
  await assert.rejects(f.run(f.retry, body => body.action === 'consume' ?
    response({ item: { ...f.item, state: 'claimed', decision: { ...f.decision, id: randomUUID() } } }) : undefined),
  /DECISION_CHANGED/);
  assert.ok(!f.actions().includes('ack'));
});

test('revoked, expired or changed writer authority cannot be reacquired by waiting', async t => {
  for (const status of [401, 403, 409]) {
    const f = await fixture(t);
    await assert.rejects(f.run(f.wait, () => response({ code: secret }, status)), new RegExp('HEARTBEAT_HTTP_' + status));
    assert.deepEqual(f.actions(), ['heartbeat']);
  }
  const f = await fixture(t);
  await assert.rejects(f.run(f.wait, async body => {
    if (body.action === 'poll') await save(f.statePath, { ...f.state, runId: randomUUID() });
  }), /BINDING_CHANGED/);
  await assert.rejects(f.run(f.retry), /DIFFERENT_RUN/);
  assert.ok(!f.actions().includes('consume'));
  const expiring = await fixture(t);
  await assert.rejects(expiring.run(expiring.wait, body => {
    if (body.action === 'ack') expiring.now += 150000;
  }), /QUESTION_EXPIRED/);
});

test('local fallback, offline expiry and cancellation do not select a default', async t => {
  const f = await fixture(t);
  for (const state of ['local', 'offline', 'cancelled', 'expired']) {
    const result = await f.run(f.wait, body => body.action === 'poll' ? response({ item: { ...f.item, state } }) : undefined);
    assert.equal(result.event, 'local_action_required');
    assert.equal(result.cause, state);
    assert.equal(result.choice_id, undefined);
  }
  const cancel = ['cancel', '--id', f.id, '--revision'];
  await assert.rejects(f.run([...cancel, '2']), /STALE_CANCELLATION/);
  assert.equal((await f.run([...cancel, '1'])).event, 'cancelled');
  assert.ok(!f.actions().includes('consume'));
  await assert.rejects(f.run(f.retry), /REQUEST_CLOSED/);
});

test('only the existing local request can resume and concurrent waiters cannot claim it', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run(f.retry), /NO_LOCAL_REQUEST/);
  let release;
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  const pending = f.run(f.wait, async body => {
    if (body.action === 'create') await new Promise(resolve => { release = resolve; notify(); });
  });
  await started;
  try {
    await assert.rejects(f.run(f.wait), /ALREADY_WAITING/);
  } finally {
    release();
  }
  assert.equal((await pending).event, 'decision');
  assert.equal(f.actions().filter(a => a === 'ack').length, 1);
});

test('create and revise reject missing or invalid model estimates before even a heartbeat', async t => {
  const f = await fixture(t);
  for (const [weights, code] of [
    [[], 'MODEL_CONFIDENCE_REQUIRED'], [[1], 'MODEL_CONFIDENCE_REQUIRED'],
    [[null, 1], 'MODEL_CONFIDENCE_REQUIRED'], [['0.5', 0.5], 'INVALID_CONFIDENCE'],
    [[false, 1], 'INVALID_CONFIDENCE'], [[-0.1, 1.1], 'INVALID_CONFIDENCE'],
    [[1.0001, 0], 'INVALID_CONFIDENCE'], [[0, 0], 'CONFIDENCE_SUM_MUST_BE_ONE'],
    [[0.5, 0.498], 'CONFIDENCE_SUM_MUST_BE_ONE'], [[0.5, 0.502], 'CONFIDENCE_SUM_MUST_BE_ONE'],
  ]) {
    for (const [path, input, args] of [[f.path, f.ask, f.wait], [f.revisePath, f.revise, f.update]]) {
      const options = input.question.options.map((o, i) => ({ ...o, confidence: weights[i] }));
      await save(path, { ...input, question: { ...input.question, options } });
      await assert.rejects(f.run(args), { code });
    }
  }
  assert.deepEqual(f.actions(), []);
  await assert.rejects(read(f.receipt), { code: 'ENOENT' });
});

test('a demo pin participates in the exact reply check without allowing arbitrary file access', async t => {
  const {question} = (await fixture(t)).ask;
  const demo = {asset_id:randomUUID(), version:1, sha256:'b'.repeat(64)};
  const parse = ref => parseQuestion({...question, options:[{...question.options[0],demo:ref},question.options[1]]});
  assert.deepEqual(parse(demo).options[0].demo,demo);
  assert.equal(hash(parse(demo)),hash(parse({sha256:demo.sha256,version:1,asset_id:demo.asset_id})));
  assert.notEqual(hash(parse(demo)),hash(parse({...demo,version:2})));
  assert.equal(hash(parse(undefined)),hash(parseQuestion(question)));
  for (const patch of [{task_id:'foreign'}, {url:'file:///test'}, {version:1.1}, {asset_id:'../../a'}, {sha256:'bad'}]) {
    assert.throws(() => parse({...demo,...patch}), /INVALID_DEMO_REFERENCE|UNEXPECTED_FIELDS/);
  }
});

test('estimates retain their supplied precision and tolerate rounding only', async t => {
  const { question } = (await fixture(t)).ask;
  const parse = weights => parseQuestion({ ...question,
    options: question.options.map((o, i) => ({ ...o, confidence: weights[i] })) });
  for (const weights of [[1, 0], [0.5, 0.499], [0.5, 0.501]]) {
    assert.deepEqual(parse(weights).options.map(o => o.confidence), weights);
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.throws(() => parse([value, 0]), { code: 'INVALID_CONFIDENCE' });
  }
});

test('legacy unscored journals still verify replies on resume and cancellation', async t => {
  for (const cancel of [false, true]) {
    const f = await fixture(t);
    await f.run(f.wait, body => body.action === 'poll' ?
      response({ item: { ...f.item, state: 'offline' } }) : undefined);
    // Simulate a journal from the previous client, which serialized missing weights as null.
    for (const option of f.item.question.options) option.confidence = null;
    await save(f.receipt, { ...await read(f.receipt), question_hash: hash(f.item.question) });
    f.calls.length = 0;
    const reply = await f.run(cancel ? ['cancel', '--id', f.id, '--revision', '1'] : f.retry);
    assert.equal(reply.event, cancel ? 'cancelled' : 'decision');
    assert.ok(f.calls.every(({ body }) => !('question' in body)));
  }
});

test('reject secrets, input fields outside the question, and arbitrary lifecycle IDs before connecting', async t => {
  const f = await fixture(t);
  for (const patch of [{ title: secret }, { evidence: ['Authorization: Bearer ' + secret] },
    { title: 'pcpb_' + 'b'.repeat(64) }, { title: 'c'.repeat(64) },
    { topic_id: 'hidden' }, { options: f.ask.question.options.slice(0, 1) }, { recommended_id: 'none' }]) {
    await save(f.path, { ...f.ask, question: { ...f.ask.question, ...patch } });
    await assert.rejects(f.run(f.wait), /REDACT|UNEXPECTED_FIELDS|INVALID_OPTION_COUNT|UNKNOWN_RECOMMENDATION/);
  }
  await assert.rejects(f.run(['wait', '--id', '../other']), /EXPECTED_REQUEST_UUID/);
  await assert.rejects(f.run(['wait', '--file', f.path, '--native', randomUUID()]), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
  await save(f.path, f.ask);
  await save(join(f.root, 'settings.json'), { ...f.settings, config: { sync_enabled: false } });
  await assert.rejects(f.run(f.wait), /SYNC_DISABLED/);
  assert.deepEqual(f.calls, []);
});

test('the CLI bridges an explicit local waiter to a mock HTTP peer without printing credentials', async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const f = await fixture(t, 'http://127.0.0.1:' + server.address().port);
  server.on('request', async (req, res) => {
    let data = '';
    for await (const part of req) data += part;
    const body = JSON.parse(data);
    f.calls.push({ body });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(f.reply(body)));
  });
  const cli = fileURLToPath(new URL('./bin/pcp-approval.mjs', import.meta.url));
  const options = { env: { ...process.env, CODEX_THREAD_ID: f.native, PCP_INSTANCE_CONFIG: f.configFile }, timeout: 15000 };
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, ...f.wait], options);
  assert.equal(JSON.parse(stdout).event, 'decision');
  assert.equal(JSON.parse(stderr.trim()).event, 'waiting');
  assert.ok(!(stdout + stderr).includes(secret));
  await save(f.receipt, { ...await read(f.receipt), phase: 'acking' });
  await assert.rejects(promisify(execFile)(process.execPath, [cli, ...f.retry], options),
    error => {
      assert.equal(error.code, 2);
      assert.deepEqual(JSON.parse(error.stdout), { event: 'reconcile', id: f.id, revision: 1, decision_id: f.decision.id });
      return true;
    });
  assert.deepEqual(f.actions(), ['heartbeat', 'create', 'poll', 'consume', 'ack']);
});

test('the waiter uploads only explicitly named sibling HTML pages and journals only digests', async t => {
  const f = await fixture(t);
  const html = '<h1>Sample café</h1>\r\n<details><summary>View</summary>Example</details>\n';
  await writeFile(join(f.root,'one.html'),html);
  await writeFile(join(f.root,'two.html'),'<b>Another</b>');
  const args = [...f.wait,'--preview','pg=one.html','--preview','idx=two.html'];
  const decision = await f.run(args);
  assert.equal(decision.event,'decision');
  const request = f.calls.find(c=>c.body.action==='create').body;
  assert.equal(f.progress[0].approval_folder,'https://pcp.example/artifacts?approval_folder='+f.id);
  assert.deepEqual(request.previews,[{option_id:'idx',html:'<b>Another</b>'},{option_id:'pg',html}]);
  const sha256 = createHash('sha256').update(html).digest('hex');
  const raw = hash(['pcp.approval.html.v1',f.id,1,'pg',sha256]);
  const pin = request.question.options[0].demo;
  assert.match(pin.asset_id,/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(pin.asset_id.slice(0,8),raw.slice(0,8));
  assert.equal(pin.sha256,sha256);
  assert.equal(pin.version,1);
  assert.doesNotMatch(JSON.stringify(request),/one\.html|two\.html/);
  for (const {body} of f.calls) if (body.action!=='create') assert.equal(body.previews,undefined);
  for (const data of [await readFile(f.receipt,'utf8'), JSON.stringify(f.progress),JSON.stringify(decision)]) {
    assert.doesNotMatch(data,/Sample café|Another|one\.html|two\.html/);
  }
});

test('a lost create response replays the same pins and bytes, then resumes without reading files', async t => {
  const f = await fixture(t);
  const file = join(f.root,'retry.html');
  const html = '<details><summary>Sample</summary>Retry this page</details>';
  await writeFile(file,html);
  const args = [...f.wait,'--preview','pg=retry.html'];
  await assert.rejects(f.run(args,body => {
    if (body.action==='create') {
      f.reply(body);
      throw new TypeError('unavailable');
    }
  }),/CREATE_NETWORK_OR_RESPONSE_FAILURE/);
  assert.equal((await read(f.receipt)).phase,'posting');
  assert.deepEqual(f.progress,[]);
  const count=f.calls.length;
  await writeFile(file,html+' ');
  await assert.rejects(f.run(args),/REQUEST_CONTENT_CHANGED/);
  assert.equal(f.calls.length,count);
  await writeFile(file,html);
  await assert.rejects(f.run(args,body=>{
    if (body.action==='poll') return response({},403);
  }),/POLL_HTTP_403/);
  const creates = f.calls.filter(c=>c.body.action==='create');
  assert.equal(creates.length,4);
  assert.equal(new Set(creates.map(c=>c.init.body)).size,1);
  assert.equal((await read(f.receipt)).phase,'waiting');
  await rm(file);
  const result=await f.run(f.retry);
  assert.equal(result.event,'decision');
  assert.equal(f.calls.filter(c=>c.body.previews).length,4);
});

test('total page bytes and encoded request limits include escaping, binding and capabilities before journaling', async t => {
  const f=await fixture(t);
  const [pg,idx]=f.ask.question.options;
  const options=[{...pg,confidence:0.5},idx,{...pg,id:'more',confidence:0.2}];
  await save(f.path,{...f.ask,question:{...f.ask.question,options}});
  const files=[join(f.root,'pg.html'),join(f.root,'idx.html'),join(f.root,'more.html')];
  const args=[...f.wait,...options.flatMap(o=>['--preview',o.id+'='+o.id+'.html'])];
  for (const file of files) await writeFile(file,'x'.repeat(16384));
  await assert.rejects(f.run(args),/PREVIEW_TOTAL_SIZE_LIMIT/);
  await writeFile(files[2],'x'.repeat(8192));
  const plain=await command(args);
  assert.equal(plain.previews.reduce((n,p)=>n+Buffer.byteLength(p.html),0),40960);
  const escapeCount=65536-Buffer.byteLength(JSON.stringify(plain));
  assert.ok(escapeCount>16384 && escapeCount<32768);
  await writeFile(files[0],'"'.repeat(16384));
  await writeFile(files[1],'"'.repeat(escapeCount-16384).padEnd(16384,'x'));
  assert.equal(Buffer.byteLength(JSON.stringify(await command(args))),65536);
  await assert.rejects(f.run(args),/REQUEST_TOO_LARGE/);
  await writeFile(files[1],'"'.repeat(16384));
  await assert.rejects(f.run(args),/REQUEST_TOO_LARGE/);
  await assert.rejects(read(f.receipt),{code:'ENOENT'});
  assert.equal(f.calls.length,0);
  await writeFile(files[1],'x'.repeat(16384));
  assert.equal((await f.run(args)).event,'decision');
});

test('an updated page gets a distinct immutable pin on the next revision', async t => {
  const f = await fixture(t);
  const filename=join(f.root,'page.html');
  const upload = ['--preview','pg=page.html'];
  await writeFile(filename,'<h1>First</h1>');
  const pending = await f.run([...f.wait,...upload],body=>{
    if (body.action==='poll') return response({item:{...f.item,state:'clarification',clarification:'Change color'}});
  });
  assert.equal(pending.event,'clarification');
  await writeFile(filename,'<h1>Second</h1>');
  await assert.rejects(f.run([...f.wait,...upload]),/REQUEST_CONTENT_CHANGED/);
  const next=await f.run([...f.update,...upload]);
  assert.equal(next.revision,2);
  const posted=f.calls.map(c=>c.body).filter(b=>b.previews);
  assert.equal(posted.length,2);
  assert.notEqual(posted[0].question.options[0].demo.asset_id,posted[1].question.options[0].demo.asset_id);
  assert.equal(posted[1].previews[0].html,'<h1>Second</h1>');
});

test('a text-only revision keeps the folder link to earlier uploaded pages', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root,'sample.html'),'<h1>Sample first draft</h1>');
  const pending = await f.run([...f.wait,'--preview','pg=sample.html'], body => {
    if (body.action === 'poll') return response({item:{...f.item,state:'clarification',clarification:'Remove the demo'}});
  });
  assert.equal(pending.event,'clarification');
  f.item.history = [{action:'create',revision:1,question:f.item.question},
    {action:'clarify',revision:1,text:'Remove the demo'}];
  f.progress.length = 0;
  assert.equal((await f.run(f.update)).revision,2);
  assert.ok(f.item.question.options.every(o => !o.demo));
  assert.equal(f.progress[0].approval_folder,'https://pcp.example/artifacts?approval_folder='+f.id);
  assert.doesNotMatch(JSON.stringify(f.progress),/Sample first draft|Remove the demo|sample\.html/);
});

test('refuses implicit paths, aliases, credentials, unsafe bytes and oversized HTML before any network request',async t=>{
  const f = await fixture(t);
  const file=join(f.root,'sample.html');
  await writeFile(file,'<p>Example</p>');
  const run = (...pairs)=>f.run([...f.wait,...pairs.flatMap(p=>['--preview',p])]);
  for (const invalid of ['pg=../other.html','pg=C:\\test.html','pg=sample.txt','pg=\\\\server\\file.html',
    'pg=/other.html','pg=CON.html','pg=sub/sample.html','pg=https://example.test/sample.html']) {
    await assert.rejects(run(invalid),/EXPECTED_OPTION_AND_HTML_FILENAME/);
  }
  await assert.rejects(run('other=sample.html'),/INVALID_PREVIEW_OPTION/);
  await assert.rejects(run('pg=sample.html','pg=sample.html'),/INVALID_PREVIEW_OPTION/);
  await assert.rejects(run('pg=absent.html'),/EXPECTED_LOCAL_HTML_FILE/);
  await link(file,join(f.root,'alias.html'));
  await assert.rejects(run('pg=alias.html'),/EXPECTED_LOCAL_HTML_FILE/);
  await rm(join(f.root,'alias.html'));
  if (process.platform!=='win32') {
    await symlink(file,join(f.root,'alias.html'));
    await assert.rejects(run('pg=alias.html'),/EXPECTED_LOCAL_HTML_FILE/);
  }
  for (const [value,pattern] of [['<p>'+secret+'</p>',/REDACT_PREVIEW_BEFORE_SENDING/],['\u0000',/EXPECTED_HTML_TEXT/],
    [Buffer.from([255,255,255]),/EXPECTED_LOCAL_HTML_FILE/],['é'.repeat(8193),/PREVIEW_SIZE_LIMIT/]]) {
    await writeFile(file,value);
    await assert.rejects(run('pg=sample.html'),pattern);
  }
  await save(f.path,{...f.ask,previews:[{option_id:'pg',file:'sample.html'}]});
  await assert.rejects(f.run(f.wait),/UNEXPECTED_FIELDS/);
  assert.equal(f.calls.length,0);
});
