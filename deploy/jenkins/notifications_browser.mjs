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
const tasks = [1, 2].map(() => 'tsk_notifications_' + randomUUID());
const marker = 'Other inbox ' + randomUUID();
const otherTask = 'tsk_notifications_' + randomUUID();
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const cookies = [owner, owner, other].map(user => ({ user, session: random(), csrf: random() }));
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

async function open(browser, mobile) {
  const ctx = await browser.newContext(mobile
    ? { viewport: { width: 320, height: 720 }, colorScheme: 'dark', isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
  await login(ctx, mobile ? 1 : 0);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', () => errors.push('page error'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== host) return route.abort();
    if (/^\/api\/v1\/notifications\/(?:.*\/)?(?:dispatch|test|verify)$/.test(url.pathname)) {
      errors.push('unexpected notification send or verification');
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(host + '/settings#notifications');
  await button(panel(page), 'Inbox settings').waitFor();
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

async function configure(page) {
  const settings = panel(page);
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

  phase = 'web subscription';
  await button(settings, 'Inbox settings').click();
  const inbox = role(page, 'dialog', 'Inbox settings');
  await label(inbox, 'Task created').check();
  await label(inbox, 'Decision requested').check();
  await label(inbox, 'PCP upgraded').check();
  await inbox.getByText('When the PCP server starts a newer version.', {exact:false}).waitFor();
  assert.ok(!await label(inbox, 'Plugin update available').isChecked());
  phase = 'keyboard reopen during a delayed inbox refresh';
  await saveDuringSlowRefresh(page, 'Inbox settings', () => button(inbox, 'Save inbox settings').click());
  await text(region(settings, 'In-app inbox'), 'Decision requested · On').waitFor();
  assert.ok(await button(settings, 'Inbox settings').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  assert.ok(await label(inbox, 'Decision requested').isChecked());
  assert.ok(await label(inbox, 'PCP upgraded').isChecked());
  await page.keyboard.press('Escape');
  await inbox.waitFor({state:'hidden'});

  phase = 'independent Bark devices and missing decision subscriptions';
  for (const name of ['Phone', 'Tablet']) {
    await button(settings, 'Add device').click();
    const dialog = role(page, 'dialog', 'Add Bark device');
    await label(dialog, 'Device nickname').fill(name);
    await label(dialog, 'Bark device key').fill(random());
    await dialog.getByText('Saving will leave notifications off here.', {exact:false}).waitFor();
    if (name === 'Phone') {
      await label(dialog, 'Task created').check();
      await label(dialog, 'PCP upgraded').check();
    } else assert.ok(!await label(dialog, 'PCP upgraded').isChecked());
    await button(dialog, 'Save device').click();
    const saved = role(page, 'dialog', 'Edit ' + name);
    await button(saved, 'Close Bark device settings').click();
    await button(settings, 'Edit ' + name).waitFor();
  }
  const bark = region(settings, 'Bark');
  assert.equal(await text(bark, 'Decision requested · Off').count(), 2);
  await button(bark, 'Edit Phone').click();
  const phone = role(page, 'dialog', 'Edit Phone');
  assert.equal(await label(phone, 'Replace Bark device key').inputValue(), '');
  assert.ok(await label(phone, 'PCP upgraded').isChecked());
  await label(phone, 'Decision requested').check();
  phase = 'closing a Bark device while subscriptions refresh';
  await saveDuringSlowRefresh(page, 'Edit Phone', async () => {
    await button(phone, 'Save device').click();
    await text(phone, 'Bark device saved.').waitFor();
    await button(phone, 'Close Bark device settings').click();
  });
  await text(bark, 'Decision requested · On').waitFor();
  await text(bark, 'Decision requested · Off').waitFor();

  phase = 'disabled SMTP setup without verification or delivery';
  await button(settings, 'Email settings').click();
  const email = role(page, 'dialog', 'Email settings');
  await role(email, 'combobox', 'SMTP host').selectOption('smtp.example.test');
  await role(email, 'combobox', 'Encryption and port').selectOption('587');
  await label(email, 'SMTP username').fill('sender@example.test');
  await label(email, 'SMTP password').fill(random());
  await label(email, 'Sender email').fill('sender@example.test');
  await label(email, 'Task renamed').check();
  await label(email, 'PCP upgraded').check();
  phase = 'saved SMTP connection survives failed refresh and retry';
  await saveDuringSlowRefresh(page, 'Email settings', () => button(email, 'Save email settings').click(), true);
  await region(settings, 'Email (SMTP)').getByText('Verify your account email', {exact:false}).waitFor();
  await button(settings, 'Email settings').click();
  await button(email, 'Send verification code').waitFor();
  assert.ok(await label(email, 'Enable email delivery').isDisabled());
  assert.ok(await label(email, 'Task renamed').isChecked());
  assert.ok(await label(email, 'PCP upgraded').isChecked());
  assert.ok(!await label(email, 'Task created').isChecked());
  assert.equal(await email.locator('input[type="password"]').count(), 0);
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});
}

async function activity(page, sql) {
  phase = 'owned task fan-out and isolated attempts';
  await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES
    (${tasks[0]},'First inbox check',${owner}), (${tasks[1]},'Second inbox check',${owner})`;
  const pending = await sql`SELECT device_id, device_nickname FROM notification_deliveries WHERE user_id=${owner}`;
  assert.equal(pending.length, 2);
  assert.ok(pending.every(row => row.device_nickname === 'Phone'));
  assert.equal((await sql`SELECT 1 FROM notification_inbox WHERE user_id=${owner}`).length, 2);
  // A historical event reached email but was rejected by Bark. It is
  // deliberately independent of the real pending tasks above.
  await sql`WITH event AS (SELECT nextval('notification_event_id_seq') AS id)
    INSERT INTO notification_history
      (user_id,event_id,event_at,provider,device_id,device_nickname,kind,object_id,status,title,body,detail,attempt)
    SELECT ${owner},event.id,now(),v.provider,v.device,v.nickname,'task.renamed',${tasks[0]},v.status,
      'Task renamed','Synthetic delivery',v.detail,1
    FROM event CROSS JOIN (VALUES
      ('smtp','smtp','Email','sent','Mail accepted'),
      ('bark',${pending[0].device_id}::text,'Phone','failed','Check the saved key')
    ) v(provider,device,nickname,status,detail)`;
  phase = 'recent deliveries by provider';
  const recent = region(page, 'Recent notifications');
  await button(recent, 'Refresh notification history').click();
  const history = region(recent, 'Delivery events');
  await history.getByText('Pending', {exact:true}).first().waitFor();
  const failed = history.locator('details').filter({ hasText:'Failed' });
  await text(failed.locator('summary'), 'Delivered').waitFor();
  await text(failed.locator('summary'), 'Email (SMTP)').waitFor();
  await text(failed.locator('summary'), 'Bark · Phone').waitFor();
  await failed.locator('summary').click();
  await failed.getByText('Edit this Bark device', {exact:false}).waitFor();
  assert.equal(await role(failed, 'link', 'Open task').getAttribute('href'), '/tasks/' + tasks[0]);
  await button(panel(page), 'Email settings').click();
  const email = role(page, 'dialog', 'Email settings');
  await text(email, 'Email delivery history').waitFor();
  const mailHistory = region(email, 'Delivery events');
  await text(mailHistory, 'Delivered').first().waitFor();
  assert.equal(await text(mailHistory, 'Failed').count(), 0);
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});
  await button(recent, 'Inbox').click();
  await button(recent, 'Mark all read').waitFor();
  assert.equal(await role(recent, 'link', 'Open task').count(), 2);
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
  await button(recent, 'Mark unread').waitFor();
  await button(popup, 'Mark unread').click();
  await badge(page, 2);
  await button(popup, 'Mark all read').click();
  await badge(page, 0);
  await text(recent, '0 unread notifications').waitFor();
  assert.equal((await sql`SELECT 1 FROM notification_inbox WHERE user_id=${other} AND read_at IS NULL`).length, 1);
  await button(nav(page), 'Account: Inbox Reviewer').click();
  await popup.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await page.reload();
  await badge(page, 0);
  await text(region(panel(page), 'Bark'), 'Decision requested · On').waitFor();
}

async function upgradeNotice(page, sql, version) {
  phase = 'upgrade subscriptions persist independently of plugin updates';
  const channels = await sql`SELECT provider,nickname,subscriptions FROM notification_settings
    WHERE user_id=${owner} AND 'pcp.upgraded'=ANY(subscriptions)`;
  assert.deepEqual(channels.map(row => row.provider).sort(), ['bark','smtp','web']);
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
  const recent = region(page, 'Recent notifications');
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
  await button(panel(page), 'Inbox settings').waitFor();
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
    await button(nav(page), 'Menu').tap();
    await popup.waitFor({state:'hidden'});
    await fits(nav(page).locator('#pcp-nav-menu'));
    assert.equal(await nav(page).locator('a[href="https://github.com/ContextShare/contextshare"]').count(), 0);
    await bell(page).tap();
    await nav(page).locator('#pcp-nav-menu').waitFor({state:'hidden'});
    await role(popup, 'link', 'Notification settings').tap();
    await popup.waitFor({state:'hidden'});
  }
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains('dark')));
  await button(panel(page), 'Edit Phone').tap();
  const dialog = role(page, 'dialog', 'Edit Phone');
  await fits(dialog);
  assert.ok(await label(dialog, 'Decision requested').isChecked());
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await button(panel(page), 'Email settings').tap();
  const email = role(page, 'dialog', 'Email settings');
  await button(email, 'Replace connection').tap();
  await fits(email);
  assert.equal(await label(email, 'SMTP password').inputValue(), '');
  assert.equal(await label(email, 'SMTP username').inputValue(), '');
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});

  phase = 'rotating browser login and account isolation';
  await bell(page).tap();
  await role(popup, 'link', 'Open task').first().waitFor();
  await login(page.context(), 2);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await button(nav(page), 'Account: Other Reviewer').waitFor();
  await popup.waitFor({ state:'hidden' });
  assert.equal(await button(page, 'Edit Phone').count(), 0);
  await page.reload();
  await badge(page, 1);
  await button(panel(page), 'Inbox settings').waitFor();
  assert.equal(await button(page, 'Edit Phone').count(), 0);
  await button(panel(page), 'Email settings').tap();
  await email.getByText('Your account has no email address.', {exact:false}).waitFor();
  assert.equal(await email.locator('input[name="password"]').count(), 0);
  assert.ok(await button(email, 'Save email settings').isDisabled());
  await page.keyboard.press('Escape');
  await email.waitFor({state:'hidden'});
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
    const page = await open(browser, false);
    await configure(page);
    await activity(page, sql);
    await upgradeNotice(page, sql, health.version);
    await approvalDelivery(page, sql);
    await page.context().close();
    await sql`UPDATE notification_inbox SET read_at=now() WHERE user_id=${owner} AND read_at IS NULL`;
    await mobileChecks(browser);
    assert.deepEqual(errors, []);
    console.log('Verified inbox, per-device decisions, server upgrades, SMTP setup, history, read receipts and mobile account isolation without sending.');
  } finally {
    try {
      await browser?.close();
      if (seeded) {
        await sql`DELETE FROM events e USING sessions s WHERE e.session_id=s.id AND s.owner_user_id=${owner}`;
        await sql`DELETE FROM sessions WHERE owner_user_id=${owner}`;
        await sql`DELETE FROM tasks WHERE owner_user_id IN (${owner},${other})`;
        await sql`DELETE FROM users WHERE id IN (${owner},${other}) AND oidc_issuer=${issuer}`;
      }
    } finally { await sql.end({timeout:3}); }
  }
}

main().catch(error => {
  // Browser errors can include form contents or session cookies.
  console.error('Notification browser verification failed during ' + phase + ' (' + error.name + ').');
  process.exitCode = 1;
});
