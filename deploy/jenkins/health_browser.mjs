import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { host, browserScenario, signedPage, hash, role, button, text, waitForResponse } from './browser_fixture.mjs';

const owner = process.env.PCP_UI_SESSION;
const csrf = process.env.PCP_UI_CSRF;
const other = process.env.PCP_OTHER_SESSION;
const suffix = randomUUID();
const sid = 'ses_health_' + suffix;
const tid = 'tsk_health_' + suffix;
const source = 'desk:codex:' + suffix;
const endpoint = host + '/api/v1/sessions/' + sid + '/health';
const dashboard = host + '/dashboard?session=' + sid;
const digest = value => hash(JSON.stringify(value));
const key = n => digest(sid) + ':' + n;
const errors = [];
let phase = 'disposable runtime identity';

async function seed(tx) {
  phase = 'synthetic recording';
  const messages = [
    { role: 'user', content: 'Private synthetic request', ordinal: 1 },
    { role: 'assistant', content: 'Private synthetic result.\n[PCP-OUTCOME v1 done]', ordinal: 2 },
  ];
  await tx`INSERT INTO tasks(id,title,owner_user_id) VALUES (${tid},'Health check','reviewer')`;
  await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,class,agent_name,device_id,external_key,last_message_at)
    VALUES (${sid},'Outcome check',${tid},'reviewer','trusted','codex','desk',${source},now())`;
  for (const {role,content,ordinal} of messages) {
    await tx`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at,external_message_id) VALUES
      (${sid + ordinal},${sid},${ordinal},${role},${content},now(),${key(ordinal)})`;
  }
  await tx`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key) VALUES
    (${sid},${digest('round')},${sid + 1},${key(1)},'round','complete',0,${digest('round')}),
    (${sid},${digest('message')},${sid + 2},${key(2)},'message','complete',2,${digest('round')})`;
  await tx`INSERT INTO sync_receipts(session_id,source_key,provider,device_id,state,cursor,confirmed_at,snapshot_hash)
    VALUES (${sid},${source},'codex','desk','synced',2,now(),${digest(messages)})`;
}

async function read(cookie, status = 200, revision) {
  const headers = { cookie: '__Host-pcp_session=' + cookie };
  if (revision) Object.assign(headers, { 'X-PCP-CSRF': csrf, 'Content-Type': 'application/json' });
  const response = await fetch(endpoint, {
    headers, redirect: 'error', signal: AbortSignal.timeout(5000), method: revision ? 'PUT' : 'GET',
    body: revision && JSON.stringify({ revision, outcome: 'terminated' }),
  });
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control') || '', /\bno-store\b/i);
  const data = await response.json();
  assert.doesNotMatch(JSON.stringify(data), /Private synthetic|PCP-OUTCOME|evidence_hash|snapshot_hash|message_key|history/);
  return data;
}

async function verify(browser, sql) {
  phase = 'private current evidence';
  await read(other, 404);
  const initial = await read(owner);
  assert.equal(initial.agent, 'done');
  assert.equal(initial.owner, null);
  assert.equal(initial.activity, 'turn_complete');
  const page = await signedPage(browser, errors, { session: owner, csrf });
  const section = role(page, 'region', 'Session health');
  const dialog = role(page, 'dialog', 'Session outcome');
  const save = button(dialog, 'Save outcome');
  async function choose(label) {
    await button(page, 'Session outcome').click();
    await dialog.waitFor();
    assert.equal(await save.isDisabled(), true);
    await role(dialog, 'radio', label).check();
  }
  phase = 'independent owner outcome';
  await page.goto(dashboard);
  await button(page, 'Session outcome').waitFor();
  assert.equal(await section.count(), 0);
  assert.equal(await text(page, 'Agent suggests · Done').count(), 0);
  await choose('Ready for review');
  await text(dialog, 'Agent suggests · Done').waitFor();
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  phase = 'personal health in Settings';
  await button(page, 'Session settings').click();
  const shortcut = role(role(page, 'dialog', 'Session settings'), 'link', 'Health & diagnostics');
  assert.equal(await shortcut.getAttribute('href'), '/settings?session=' + sid + '#diagnostics');
  await shortcut.click();
  await page.waitForURL(host + '/settings?session=' + sid + '#diagnostics');
  await text(section, 'Owner · Ready for review').waitFor();
  await text(section, 'Agent suggests · Done').waitFor();
  assert.equal(await role(section, 'combobox', 'Recording').inputValue(), sid);
  assert.equal(await button(section, 'Session outcome').count(), 0);
  await role(section, 'searchbox', 'Filter recordings').fill('not-an-id-' + suffix);
  assert.equal(await role(section, 'link', 'Open recording').count(), 0);
  await role(section, 'searchbox', 'Filter recordings').fill('Outcome check');
  await role(section, 'combobox', 'Recording').selectOption(sid);
  await button(section, 'Refresh session health').click();
  await text(section, 'Owner · Ready for review').waitFor();
  await role(section, 'link', 'Open recording').click();
  await page.waitForURL(dashboard);
  await button(page, 'Session outcome').waitFor();
  assert.equal(await section.count(), 0);
  assert.equal((await read(owner, 409, initial.revision)).code, 'HEALTH_CHANGED');
  assert.equal((await read(owner)).task_completed, false);

  phase = 'read-only comparison';
  await page.goto(host + '/stats');
  await role(page, 'combobox', 'Sort sessions').selectOption('recent');
  await page.locator('table[aria-label="Session comparison"][aria-busy=false]').waitFor();
  const row = page.getByRole('row').filter({ has: page.locator('a[href="/dashboard?session=' + sid + '&stats=1"]') });
  await text(row.locator('[data-session-health]'), 'Owner · Ready for review').waitFor();
  assert.equal(await button(row, 'Session outcome').count(), 0);

  phase = 'revision conflict';
  await page.goto(dashboard);
  await choose('Done');
  await sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body)
    VALUES (${tid},1,'reviewer','{"goal":"New requirement"}')`;
  await save.click();
  await dialog.getByRole('alert').filter({ hasText: 'The recording or its outcome changed' }).waitFor();
  await button(dialog, 'Refresh session').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await read(owner)).owner, null);

  phase = 'narrow layout and clear';
  await page.setViewportSize({ width: 390, height: 844 });
  await choose('Terminated');
  await text(dialog, 'Outcome outdated').waitFor();
  assert.equal(await text(dialog, 'Agent suggests · Done').count(), 0);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.goto(host + '/settings#diagnostics');
  await role(section, 'combobox', 'Recording').selectOption(sid);
  await text(section, 'Owner · Terminated').waitFor();
  assert.ok(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await role(section, 'link', 'Open recording').click();
  await choose('Clear my outcome');
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  await button(page, 'Session outcome').waitFor();
  const cleared = await read(owner);
  assert.equal(cleared.owner, null);
  assert.equal(cleared.task_completed, false);
  assert.equal(cleared.superseded, false);
  const log = await sql`SELECT outcome FROM session_outcomes WHERE session_id=${sid} ORDER BY id`;
  assert.deepEqual(log.map(entry => entry.outcome), ['ready_for_review', 'terminated', 'clear']);

  phase = 'session settings draft and title-only save';
  const settings = role(page, 'dialog', 'Session settings');
  const title = role(settings, 'textbox', 'Title');
  const open = () => button(page, 'Session settings').click();
  await open();
  assert.equal(await title.inputValue(), 'Outcome check');
  assert.ok(await button(settings, 'Save').isDisabled());
  await title.fill('Discard this draft');
  await role(settings, 'combobox', 'Category').focus();
  assert.equal(await title.inputValue(), 'Discard this draft');
  await button(settings, 'Cancel').click();
  await settings.waitFor({ state: 'hidden' });
  await open();
  assert.equal(await title.inputValue(), 'Outcome check');
  const renamed = 'Outcome check ' + suffix;
  await title.fill('  ' + renamed + '  ');
  const patch = waitForResponse(page, 'PATCH', host + '/api/v1/sessions/' + sid);
  await button(settings, 'Save').click();
  const saved = await patch;
  assert.equal(saved.status(), 200);
  assert.deepEqual(saved.request().postDataJSON(), { title: renamed });
  await settings.waitFor({ state: 'hidden' });
  await open();
  assert.equal(await title.inputValue(), renamed);
  await button(settings, 'Cancel').click();
  const updates = await sql`SELECT id FROM events WHERE session_id=${sid} AND action='session.updated'`;
  assert.equal(updates.length, 1);
  assert.deepEqual(errors, []);
}

async function main() {
  assert.ok(owner && other && csrf);
  await browserScenario({
    healthTimeout: 5000, notices: true, seed, verify,
    async cleanup(sql) {
      await sql`DELETE FROM events WHERE session_id=${sid}`;
      await sql`DELETE FROM messages WHERE session_id=${sid}`;
      await sql`DELETE FROM sessions WHERE id=${sid}`;
      await sql`DELETE FROM tasks WHERE id=${tid}`;
    },
  });
  console.log('Verified advisory session status, private outcomes, comparison, conflicts, clearing and in-dialog session edits.');
}

main().catch(error => {
  // Exclude browser trace details, credentials and private response bodies.
  console.error('Session health check failed during ' + phase + ' (' + error.name + (error.code ? ', ' + error.code : '') + ').');
  process.exitCode = 1;
});
