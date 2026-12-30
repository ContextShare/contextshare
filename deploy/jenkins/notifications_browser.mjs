// Uses only the disposable Approval runtime. No provider tests or dispatch.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { chromium } from 'playwright-core';

const host = 'http://127.0.0.1:3000';
const dbUrl = process.env.PCP_TEST_DATABASE_URL;
const issuer = 'https://notifications.example.test';
const owner = 'notification-' + randomUUID();
const other = 'notification-' + randomUUID();
const admin = 'notification-admin-' + randomUUID();
const tasks = [1, 2].map(() => 'tsk_notifications_' + randomUUID());
const marker = 'Other inbox ' + randomUUID();
const otherTask = 'tsk_notifications_' + randomUUID();
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const cookies = [owner, owner, other, admin].map(user => ({ user, session: random(), csrf: random() }));
const role = (root, kind, name) => root.getByRole(kind, { name, exact: true });
const button = (root, name) => role(root, 'button', name);
const text = (root, name) => root.getByText(name, { exact: true });
const region = (root, name) => role(root, 'region', name);
const label = (root, name) => root.getByLabel(name, { exact: true });
const nav = page => role(page, 'navigation', 'Primary');
const bell = page => button(nav(page), 'Notifications');
const badge = (page, n) => nav(page).locator('[aria-label="Notifications"][data-unread="' + n + '"]').waitFor();
const panel = page => region(page, 'Notifications');
const errors = [];
let phase = 'disposable runtime identity';

async function seed(db) {
  await db.begin(async sql => {
    await sql`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, email) VALUES
      (${owner}, ${issuer}, ${owner}, 'Inbox Reviewer', 'reviewer@example.test'),
      (${other}, ${issuer}, ${other}, 'Other Reviewer', NULL)`;
    await sql`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
      (${admin}, ${issuer}, ${admin}, 'Mail Administrator', true)`;
    for (const cookie of cookies) {
      await sql`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
        VALUES (${hash(cookie.session)},${cookie.user},${hash(cookie.csrf)},now()+interval '1 hour')`;
    }
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES (${otherTask},${marker},${other})`;
    await sql`INSERT INTO notification_inbox(user_id,kind,object_id) VALUES (${other},'task.created',${otherTask})`;
  });
}

async function login(ctx, index) {
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  await ctx.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: cookies[index].session, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: cookies[index].csrf },
  ]);
}

async function open(browser, mobile, sender = false) {
  const ctx = await browser.newContext(mobile
    ? { viewport: { width: 320, height: 720 }, colorScheme: 'dark', isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
  await login(ctx, sender ? 3 : mobile ? 1 : 0);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', () => errors.push('page error'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== host) return route.abort();
    if (!sender && url.pathname === '/api/v1/notifications/smtp') {
      errors.push('personal browser requested site SMTP settings');
      return route.abort();
    }
    if (/^\/api\/v1\/notifications\/(?:.*\/)?(?:dispatch|test|verify)$/.test(url.pathname)) {
      errors.push('unexpected notification send or verification');
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(host + '/settings#notifications');
  await button(panel(page), 'Customize in-app').waitFor();
  return page;
}

async function fits(locator) {
  await locator.waitFor();
  assert.ok(await locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= -1 && box.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }));
}

async function layout(page) {
  const account = button(nav(page), 'Account: Inbox Reviewer');
  await account.waitFor();
  const [icon, avatar] = await Promise.all([bell(page).boundingBox(), account.boundingBox()]);
  assert.ok(icon && avatar && icon.x + icon.width <= avatar.x && avatar.x - icon.x - icon.width <= 24);
  assert.equal(await nav(page).locator('a[href="https://github.com/ContextShare/contextshare"]').count(), 0);
  await fits(nav(page));
  await fits(panel(page));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
}

async function saveDuringSlowRefresh(page, triggerName, save, fail = false) {
  const url = host + '/api/v1/notifications/providers';
  const trigger = button(panel(page), triggerName);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const hold = async route => {
    if (route.request().method() === 'GET') {
      await gate;
      if (fail) return route.fulfill({ status:503, json:{ code:'NOTIFICATION_UNAVAILABLE' } });
    }
    return route.continue();
  };
  await page.route(url, hold);
  try {
    await Promise.all([
      page.waitForRequest(request => request.url() === url && request.method() === 'GET'),
      save(),
    ]);
    await text(panel(page), 'Refreshing saved notification settings…').waitFor();
    assert.ok(await trigger.isDisabled());
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
    // Keyboard activation still fires click events on aria-disabled buttons.
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('dialog').count(), 0);
  } finally {
    release();
    await page.unroute(url, hold);
  }
  if (fail) {
    await panel(page).getByText('Your changes were saved, but', {exact:false}).waitFor();
    assert.equal(await trigger.count(), 0);
    await button(panel(page), 'Retry providers').click();
  }
}

async function configureSender(browser) {
  phase = 'admin-only SMTP setup without any outbound connection';
  const page = await open(browser, false, true);
  const sidebar = role(page, 'navigation', 'Settings');
  await role(sidebar, 'link', 'Outgoing email').click();
  const sender = region(page, 'Outgoing email');
  await role(sender, 'combobox', 'SMTP host').selectOption('smtp.example.test');
  await role(sender, 'combobox', 'Encryption and port').selectOption('587');
  await label(sender, 'SMTP username').fill('account@example.test');
  await label(sender, 'SMTP password').fill(random());
  await label(sender, 'Sender email').fill('sender@example.test');
  await button(sender, 'Save sender').click();
  await text(sender, 'sender@example.test').waitFor();
  await page.reload();
  await text(sender, 'sender@example.test').waitFor();
  await button(sender, 'Replace sender').click();
  assert.equal(await label(sender, 'SMTP password').inputValue(), '');
  assert.equal(await label(sender, 'SMTP username').inputValue(), '');
  await button(sender, 'Cancel').click();
  return page;
}

async function configure(page) {
  const settings = panel(page);
  phase = 'a member cannot open the SMTP editor by pasting its address';
  await page.goto(host + '/settings#smtp');
  await role(region(page, 'Selected settings'), 'heading', 'General').waitFor();
  assert.equal(await label(page, 'SMTP username').count(), 0);
  await page.goto(host + '/settings#notifications');
  await button(settings, 'Customize in-app').waitFor();
  phase = 'empty bell, settings link and keyboard dismissal';
  await badge(page, 0);
  for (const width of [640, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await layout(page);
  }
  await bell(page).press('Enter');
  const popup = region(nav(page), 'Notification inbox');
  await popup.getByText('Your inbox is empty.', { exact:false }).waitFor();
  assert.equal(await role(popup, 'link', 'Notification settings').getAttribute('href'), '/settings#notifications');
  await page.keyboard.press('Tab');
  assert.ok(await popup.evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await popup.waitFor({ state:'hidden' });
  assert.ok(await bell(page).evaluate(el => document.activeElement === el));
  phase = 'inbox outage and recovery';
  const outage = route => route.fulfill({ status:503, json:{ code:'NOTIFICATION_UNAVAILABLE' } });
  await page.route('**/api/v1/notifications/inbox?*', outage);
  await bell(page).click();
  await popup.getByRole('alert').waitFor();
  await role(popup, 'link', 'Notification settings').waitFor();
  await page.unroute('**/api/v1/notifications/inbox?*', outage);
  await button(popup, 'Refresh inbox').click();
  await popup.getByText('Your inbox is empty.', { exact:false }).waitFor();
  await role(popup, 'link', 'Notification settings').click();
  await popup.waitFor({ state:'hidden' });

  phase = 'global subscriptions with independent in-app controls';
  assert.equal(await role(page, 'link', 'Outgoing email').count(), 0);
  assert.equal(await settings.locator('input[type="password"]').count(), 0);
  const subscriptions = region(settings, 'Subscriptions');
  const save = button(subscriptions, 'Save defaults');
  await label(subscriptions, 'Task moved').check();
  await button(subscriptions, 'Reset').click();
  assert.ok(!await label(subscriptions, 'Task moved').isChecked());
  assert.ok(await save.isDisabled());
  for (const name of ['Task created', 'Session created', 'PCP upgraded']) await label(subscriptions, name).check();
  await save.click();
  await text(settings, 'Subscriptions saved.').waitFor();
  await button(settings, 'Customize in-app').click();
  const inbox = role(page, 'dialog', 'In-app');
  assert.ok(await label(inbox, 'Follow default subscriptions').isChecked());
  assert.ok(await label(inbox, 'Enable delivery').isChecked());
  await label(inbox, 'Follow default subscriptions').uncheck();
  assert.ok(await label(inbox, 'Session created').isChecked());
  assert.ok(!await label(inbox, 'Plugin update available').isChecked());
  await label(inbox, 'Decision requested').check();
  phase = 'keyboard reopen during a delayed inbox refresh';
  await saveDuringSlowRefresh(page, 'Customize in-app', () => button(inbox, 'Save in-app settings').click());
  await text(region(settings, 'In-app'), 'Custom').waitFor();
  assert.ok(await button(settings, 'Customize in-app').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  assert.ok(await label(inbox, 'Decision requested').isChecked());
  assert.ok(await label(inbox, 'PCP upgraded').isChecked());
  await label(inbox, 'Follow default subscriptions').check();
  await button(inbox, 'Save in-app settings').click();
  await text(region(settings, 'In-app'), 'Defaults').waitFor();

  phase = 'masked Bark targets with default and custom subscriptions';
  const bark = region(settings, 'Bark');
  for (const name of ['Phone', 'Tablet']) {
    const key = random();
    await button(settings, 'Add device').click();
    const dialog = role(page, 'dialog', 'Add Bark device');
    await label(dialog, 'Device name').fill(name);
    await label(dialog, 'Bark device key').fill(key);
    assert.ok(await label(dialog, 'Follow default subscriptions').isChecked());
    if (name === 'Tablet') {
      await label(dialog, 'Follow default subscriptions').uncheck();
      await label(dialog, 'Task created').uncheck();
      await label(dialog, 'PCP upgraded').uncheck();
      await label(dialog, 'Enable delivery').uncheck();
    }
    await button(dialog, 'Save device').click();
    await button(bark, 'Customize ' + name).waitFor();
    await text(bark, '••••' + key.slice(-4)).waitFor();
    assert.ok(!(await bark.innerText()).includes(key));
  }
  await label(subscriptions, 'Decision requested').check();
  await label(subscriptions, 'Task moved').check();
  await save.click();
  await text(settings, 'Subscriptions saved.').waitFor();
  await button(bark, 'Customize Tablet').click();
  const tablet = role(page, 'dialog', 'Customize Tablet');
  assert.ok(!await label(tablet, 'Enable delivery').isChecked());
  assert.ok(!await label(tablet, 'Decision requested').isChecked());
  assert.ok(!await label(tablet, 'Task moved').isChecked());
  assert.ok(await label(tablet, 'Session created').isChecked());
  await page.keyboard.press('Escape');
  await tablet.waitFor({state:'hidden'});
  await button(bark, 'Customize Phone').click();
  const phone = role(page, 'dialog', 'Customize Phone');
  assert.equal(await label(phone, 'Replace Bark device key').inputValue(), '');
  await label(phone, 'Follow default subscriptions').uncheck();
  assert.ok(await label(phone, 'PCP upgraded').isChecked());
  assert.ok(await label(phone, 'Decision requested').isChecked());
  assert.ok(await label(phone, 'Task moved').isChecked());
  await label(phone, 'Follow default subscriptions').check();
  phase = 'keyboard reopen during a delayed Bark device refresh';
  await saveDuringSlowRefresh(page, 'Customize Phone', () => button(phone, 'Save device').click());
  await text(settings, 'Bark device saved.').waitFor();

  phase = 'two named email recipients without sender secrets';
  const mail = region(settings, 'Email');
  await button(mail, 'Add recipient').click();
  const add = role(page, 'dialog', 'Add email recipient');
  await label(add, 'Recipient name').fill('Work');
  await label(add, 'Email address').fill('work@example.test');
  await label(add, 'Follow default subscriptions').uncheck();
  await label(add, 'Task renamed').check();
  await label(add, 'Task created').uncheck();
  phase = 'recipient survives failed refresh and retry';
  await saveDuringSlowRefresh(page, 'Add recipient', () => button(add, 'Save recipient').click(), true);
  await text(mail, 'work@example.test').waitFor();
  await button(mail, 'Customize Work').click();
  const email = role(page, 'dialog', 'Customize Work');
  await button(email, 'Send verification code').waitFor();
  assert.ok(await label(email, 'Enable delivery').isDisabled());
  assert.ok(await label(email, 'Task renamed').isChecked());
  assert.ok(await label(email, 'PCP upgraded').isChecked());
  assert.ok(!await label(email, 'Task created').isChecked());
  assert.equal(await email.locator('input[type="password"]').count(), 0);
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});
  await button(mail, 'Add recipient').click();
  await label(add, 'Recipient name').fill('Personal');
  await label(add, 'Email address').fill('personal@example.test');
  await button(add, 'Save recipient').click();
  const personal = role(page, 'dialog', 'Customize Personal');
  await button(personal, 'Send verification code').waitFor();
  assert.ok(await label(personal, 'Follow default subscriptions').isChecked());
  await button(personal, 'Close settings').click();
  await text(mail, 'personal@example.test').waitFor();
  assert.equal(await mail.getByRole('listitem').count(), 2);
}

async function activity(page, sql) {
  phase = 'owned task fan-out and isolated attempts';
  await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES
    (${tasks[0]},'First inbox check',${owner}), (${tasks[1]},'Second inbox check',${owner})`;
  const pending = await sql`SELECT device_id, device_nickname FROM notification_deliveries WHERE user_id=${owner}`;
  assert.equal(pending.length, 2);
  assert.ok(pending.every(row => row.device_nickname === 'Phone'));
  assert.equal((await sql`SELECT 1 FROM notification_inbox WHERE user_id=${owner}`).length, 2);
  const [work] = await sql`SELECT id FROM notification_settings WHERE user_id=${owner} AND provider='smtp' AND nickname='Work'`;
  // A historical event reached email but was rejected by Bark. It is
  // deliberately independent of the real pending tasks above.
  await sql`WITH event AS (SELECT nextval('notification_event_id_seq') AS id)
    INSERT INTO notification_history
      (user_id,event_id,event_at,provider,device_id,device_nickname,kind,object_id,status,title,body,detail,attempt)
    SELECT ${owner},event.id,now(),v.provider,v.device,v.nickname,'task.renamed',${tasks[0]},v.status,
      'Task renamed','Synthetic delivery',v.detail,1
    FROM event CROSS JOIN (VALUES
      ('smtp',${work.id}::text,'Work','sent','Mail accepted'),
      ('bark',${pending[0].device_id}::text,'Phone','failed','Check the saved key')
    ) v(provider,device,nickname,status,detail)`;
  phase = 'recent deliveries by provider';
  const recent = region(page, 'Delivery history');
  await button(recent, 'Refresh notification history').click();
  const history = region(recent, 'Delivery events');
  await history.getByText('Pending', {exact:true}).first().waitFor();
  const failed = history.locator('details').filter({ hasText:'Failed' });
  await text(failed.locator('summary'), 'Sent').waitFor();
  await failed.locator('summary').click();
  await text(failed, 'Email · Work').waitFor();
  await text(failed, 'Bark · Phone').waitFor();
  await text(failed, 'Check the saved key').waitFor();
  assert.equal(await role(failed, 'link', 'Open task').getAttribute('href'), '/tasks/' + tasks[0]);
  assert.equal(await history.locator('details').count(), 3);
  const pendingEvent = history.locator('details').filter({hasText:'Pending'}).first();
  await pendingEvent.locator('summary').click();
  await text(pendingEvent, 'In-app').waitFor();
  await text(pendingEvent, 'Bark · Phone').waitFor();

  phase = 'per-subscriber delivery history is scoped and read only';
  for (const [name, present, absent] of [
    ['Work', 'Sent', 'Failed'], ['Phone', 'Failed', 'Sent'], ['in-app', 'Sent', 'Pending'],
  ]) {
    await button(panel(page), 'Customize ' + name).click();
    const editor = role(page, 'dialog', name === 'in-app' ? 'In-app' : 'Customize ' + name);
    await button(editor, 'Delivery history').click();
    const scoped = region(editor, 'Delivery history');
    const events = region(scoped, 'Delivery events');
    await text(events, present).first().waitFor();
    assert.equal(await text(events, absent).count(), 0);
    assert.equal(await events.locator('button,input,textarea').count(), 0);
    await page.keyboard.press('Escape');
    await editor.waitFor({state:'hidden'});
  }
  await button(panel(page), 'Customize Personal').click();
  const personal = role(page, 'dialog', 'Customize Personal');
  await button(personal, 'Delivery history').click();
  await text(personal, 'No deliveries recorded.').waitFor();
  await page.keyboard.press('Escape');
  await personal.waitFor({state:'hidden'});
  const inbox = region(panel(page), 'In-app');
  await button(inbox, 'Inbox').click();
  await button(inbox, 'Mark all read').waitFor();
  assert.equal(await role(inbox, 'link', 'Open task').count(), 2);
  await bell(page).click();
  const popup = region(nav(page), 'Notification inbox');
  await badge(page, 2);
  await fits(popup);
  const destinations = await role(popup, 'link', 'Open task').evaluateAll(links => links.map(a => a.getAttribute('href')));
  assert.deepEqual(destinations.sort(), tasks.map(id => '/tasks/' + id).sort());
  assert.ok(!(await popup.innerText()).includes(marker));

  phase = 'read receipts and refresh across the bell and settings';
  await button(popup, 'Mark read').first().click();
  await badge(page, 1);
  await button(inbox, 'Mark unread').waitFor();
  await button(popup, 'Mark unread').click();
  await badge(page, 2);
  await button(popup, 'Mark all read').click();
  await badge(page, 0);
  await text(inbox, '0 unread notifications').waitFor();
  assert.equal((await sql`SELECT 1 FROM notification_inbox WHERE user_id=${other} AND read_at IS NULL`).length, 1);
  await button(nav(page), 'Account: Inbox Reviewer').click();
  await popup.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await page.reload();
  await badge(page, 0);
  await button(region(panel(page), 'Bark'), 'Customize Phone').waitFor();
}

async function upgradeNotice(page, sql, version) {
  phase = 'upgrade subscriptions persist independently of plugin updates';
  const channels = await sql`SELECT provider,nickname,subscriptions FROM notification_settings
    WHERE user_id=${owner} AND 'pcp.upgraded'=ANY(subscriptions)`;
  assert.deepEqual(channels.map(row => row.provider).sort(), ['bark','smtp','smtp','web']);
  assert.equal(channels.find(row => row.provider === 'bark').nickname, 'Phone');
  assert.ok(channels.every(row => !row.subscriptions.includes('plugin.outdated')));

  phase = 'version-specific history and inbox link to the installed build';
  // Startup deduplication has separate database coverage. Seed one event
  // without changing the running version, startup marker or provider queues.
  await sql`WITH event AS (
      INSERT INTO notification_inbox(user_id,kind,object_id) VALUES (${owner},'pcp.upgraded',${version})
      RETURNING user_id,event_id,kind,object_id,created_at
    )
    INSERT INTO notification_history
      (user_id,event_id,event_at,provider,device_id,device_nickname,kind,object_id,status,title,body,attempt)
    SELECT e.user_id,e.event_id,e.created_at,n.provider,n.id,n.nickname,e.kind,e.object_id,'sent',
      'PCP upgraded','Synthetic upgrade delivery',1
    FROM event e JOIN notification_settings n ON n.user_id=e.user_id AND n.provider='bark' AND n.nickname='Phone'`;
  const recent = region(page, 'Delivery history');
  await button(recent, 'Refresh notification history').click();
  await text(recent, 'PCP upgraded to ' + version).click();
  assert.equal(await role(recent, 'link', 'Check installed version').getAttribute('href'), '/settings#diagnostics');
  await bell(page).click();
  const popup = region(nav(page), 'Notification inbox');
  await text(popup, 'PCP was upgraded to version ' + version + '.').waitFor();
  const link = role(popup, 'link', 'Check installed version');
  assert.equal(await link.getAttribute('href'), '/settings#diagnostics');
  await link.click();
  await page.waitForURL(host + '/settings#diagnostics');
  const settings = region(page, 'Selected settings');
  await role(settings, 'heading', 'Installed version').waitFor();
  await text(settings, 'ContextShare ' + version).waitFor();
  await bell(page).click();
  await role(popup, 'link', 'Notification settings').click();
  await page.waitForURL(host + '/settings#notifications');
  await button(panel(page), 'Customize in-app').waitFor();
}

async function approvalDelivery(page, sql) {
  phase = 'disposable Approval writer';
  const id = randomUUID();
  const instance = 'alerts-' + randomUUID(), token = 'pcpi_' + random();
  const binding = { native_id: randomUUID(), run_id: randomUUID() };
  const question = {
    title: 'Which sample should be opened?', where: 'Notification test', how: 'Open a sample.',
    why: 'Verify the bell link.', context: 'Synthetic detail stays on the board.',
    impact: 'normal', urgency: 'normal', recommended_id: 'small',
    options: [
      { id: 'small', label: 'Small', confidence: 0.7, advantage: 'Fast', drawback: 'Partial' },
      { id: 'full', label: 'Full', confidence: 0.3, advantage: 'Complete', drawback: 'Slower' },
    ],
  };
  async function plugin(endpoint, payload) {
    const response = await fetch(host + '/api/v1/plugin/' + endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(7500),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
    VALUES(${instance},${owner},${instance},'Notifications',${hash(token)},
      '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 hour')`;
  const { session_id, task_id } = await plugin('lifecycle', { ...binding, action: 'start', title: 'Notification fixture' });
  phase = 'one alert per Approval request despite a retried creation';
  const request = { ...binding, id, session_id, task_id, action: 'create', question,
    capabilities: ['decision.wait.v1'], expires_at: new Date(Date.now() + 600000).toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { item } = await plugin('approvals', request);
    assert.equal(item.state, 'open');
  }
  const pushes = await sql`SELECT device_nickname,event_id FROM notification_deliveries
    WHERE user_id=${owner} AND kind='approval.requested' AND object_id=${id}`;
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].device_nickname, 'Phone');
  const inbox = await sql`SELECT event_id FROM notification_inbox
    WHERE user_id=${owner} AND kind='approval.requested' AND object_id=${id}`;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].event_id, pushes[0].event_id);
  phase = 'decision in bell opens the matching board item and latest message link';
  await bell(page).click();
  const popup = region(nav(page), 'Notification inbox');
  const link = role(popup, 'link', 'Open approval');
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/approvals?id=' + id);
  assert.ok(!(await popup.innerText()).includes(question.context));
  await link.click();
  await page.waitForURL(host + '/approvals?id=' + id);
  await role(page, 'heading', question.title).waitFor();
  const details = role(page, 'article', question.title);
  assert.equal(await role(details, 'link', 'Latest message').getAttribute('href'), '/approvals/' + id + '/context');
  await plugin('approvals', { ...binding, id, session_id, task_id, action: 'cancel', revision: 1 });
  await plugin('lifecycle', { ...binding, action: 'end' });
}

async function mobileChecks(browser) {
  phase = 'mobile keyboard, menu split and dark layout';
  const page = await open(browser, true);
  await badge(page, 0);
  const popup = region(nav(page), 'Notification inbox');
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await layout(page);
    await bell(page).tap();
    await fits(popup);
    await role(popup, 'link', 'Open task').first().waitFor();
    await button(nav(page), 'Jump to a page').tap();
    await popup.waitFor({state:'hidden'});
    await fits(nav(page).locator('#pcp-page-switcher'));
    assert.equal(await nav(page).locator('a[href="https://github.com/ContextShare/contextshare"]').count(), 0);
    await bell(page).tap();
    await nav(page).locator('#pcp-page-switcher').waitFor({state:'hidden'});
    await role(popup, 'link', 'Notification settings').tap();
    await popup.waitFor({state:'hidden'});
  }
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains('dark')));
  await button(panel(page), 'Customize Phone').tap();
  const dialog = role(page, 'dialog', 'Customize Phone');
  await fits(dialog);
  await label(dialog, 'Follow default subscriptions').uncheck();
  assert.ok(await label(dialog, 'Decision requested').isChecked());
  await fits(dialog);
  await button(dialog, 'Delivery history').tap();
  await fits(region(dialog, 'Delivery events'));
  await button(dialog, 'Settings').tap();
  assert.ok(!await label(dialog, 'Follow default subscriptions').isChecked());
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await button(panel(page), 'Customize Work').tap();
  const email = role(page, 'dialog', 'Customize Work');
  await fits(email);
  assert.equal(await label(email, 'Email address').inputValue(), 'work@example.test');
  assert.equal(await email.locator('input[type="password"]').count(), 0);
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});

  phase = 'rotating browser login and account isolation';
  await bell(page).tap();
  await role(popup, 'link', 'Open task').first().waitFor();
  await login(page.context(), 2);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await button(nav(page), 'Account: Other Reviewer').waitFor();
  await popup.waitFor({ state:'hidden' });
  assert.equal(await button(page, 'Customize Phone').count(), 0);
  await page.reload();
  await badge(page, 1);
  await button(panel(page), 'Customize in-app').waitFor();
  assert.equal(await button(page, 'Customize Phone').count(), 0);
  assert.equal(await button(page, 'Customize Work').count(), 0);
  assert.ok(!(await panel(page).innerText()).includes('work@example.test'));
  await button(panel(page), 'Add recipient').tap();
  const add = role(page, 'dialog', 'Add email recipient');
  assert.equal(await label(add, 'Email address').inputValue(), '');
  assert.equal(await add.locator('input[type="password"]').count(), 0);
  await page.keyboard.press('Escape');
  await add.waitFor({state:'hidden'});
  await bell(page).tap();
  const source = role(popup, 'link', 'Open task');
  await source.waitFor();
  assert.equal(await source.getAttribute('href'), '/tasks/' + otherTask);
  await source.tap();
  await page.waitForURL(host + '/tasks/' + otherTask);
}

async function main() {
  assert.ok(process.env.PCP_UI_BASE === host && process.env.GIT_COMMIT);
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(dbUrl));
  const health = await (await fetch(host + '/api/v1/health', {redirect:'error', signal:AbortSignal.timeout(5000)})).json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, process.env.GIT_COMMIT);
  const sql = postgres(dbUrl, { max:1, connect_timeout:5, onnotice() {} });
  let browser;
  let seeded = false;
  try {
    phase = 'isolated users';
    await seed(sql);
    seeded = true;
    browser = await chromium.launch({headless:true});
    const sender = await configureSender(browser);
    const page = await open(browser, false);
    await configure(page);
    await activity(page, sql);
    await upgradeNotice(page, sql, health.version);
    await approvalDelivery(page, sql);
    await page.context().close();
    await sql`UPDATE notification_inbox SET read_at=now() WHERE user_id=${owner} AND read_at IS NULL`;
    await mobileChecks(browser);
    phase = 'remove site sender after disposable checks';
    await button(sender, 'Remove sender').click();
    await button(sender, 'Confirm removal').click();
    await text(sender, 'SMTP sender removed.').waitFor();
    await label(sender, 'SMTP username').waitFor();
    assert.deepEqual(errors, []);
    console.log('Verified subscription inheritance, in-app and named Bark and email destinations, admin-only SMTP, grouped and scoped deliveries, read receipts and account isolation without sending.');
  } finally {
    try {
      await browser?.close();
      if (seeded) {
        await sql`DELETE FROM events e USING sessions s WHERE e.session_id=s.id AND s.owner_user_id=${owner}`;
        await sql`DELETE FROM sessions WHERE owner_user_id=${owner}`;
        await sql`DELETE FROM tasks WHERE owner_user_id IN (${owner},${other})`;
        await sql`DELETE FROM users WHERE id IN (${owner},${other},${admin}) AND oidc_issuer=${issuer}`;
      }
    } finally { await sql.end({timeout:3}); }
  }
}

main().catch(error => {
  // Browser errors can include form contents or session cookies.
  console.error('Notification browser verification failed during ' + phase + ' (' + error.name + ').');
  process.exitCode = 1;
});
