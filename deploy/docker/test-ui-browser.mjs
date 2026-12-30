/**
 * Signed-in browser checks for the disposable database seeded by seed-ui.sh.
 * Use the browser's actual cookies for UI and API checks. Never print response
 * bodies, page text, DOM snapshots, tokens or Playwright's expanded errors.
 */
import { createRequire } from 'node:module';

const require = createRequire((process.env.NODE_PATH || '/pw/node_modules') + '/');
const { chromium } = require('playwright-core');

const base = new URL(process.env.PCP_UI_BASE || 'http://localhost:3000');
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)) {
  throw new Error('Browser checks blocked: fixture setup requires the isolated loopback app.');
}
const OUT = '/out';
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
const results = [];
const role = (root, kind, name) => root.getByRole(kind, { name, exact: true });
const button = (root, name) => role(root, 'button', name);
const focused = locator => locator.and(locator.page().locator(':focus')).waitFor();
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

function record(check, ok, detail = {}) {
  results.push({ check, ok });
  console.log(JSON.stringify({ check, ok, ...detail }));
}

async function newContext(browser, who, viewport, theme) {
  const session = process.env['PCP_UI_' + who.toUpperCase() + '_SESSION'];
  const csrf = process.env['PCP_UI_' + who.toUpperCase() + '_CSRF'];
  if (!session || !csrf) throw new Error('Missing fixture cookies');
  const context = await browser.newContext({
    baseURL: base.origin, viewport, colorScheme: theme, reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10000);
  context.setDefaultNavigationTimeout(20000);
  await context.addInitScript(t => localStorage.setItem('pcp_theme', t), theme);
  const cookie = { url: 'https://' + base.host + '/', secure: true, sameSite: 'Lax' };
  await context.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: session, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: csrf },
  ]);
  return context;
}

const primary = page => role(page, 'navigation', 'Primary');
const components = {
  Approvals: '/approvals', Stats: '/stats', Search: '/search', Artifacts: '/artifacts', 'Conditional Rules': '/rules',
};
const core = {
  Sessions: '/dashboard', Projects: '/projects',
};

const shortcuts = nav => role(nav, 'group', 'Page shortcuts');
const switcher = nav => button(nav, 'Jump to a page');
const pagePanel = nav => role(nav, 'group', 'Page switcher');

async function navEntry(page, name) {
  const nav = primary(page);
  const shortcut = role(shortcuts(nav), 'link', name);
  await switcher(nav).waitFor();
  if (await shortcut.isVisible()) return shortcut;
  if (await switcher(nav).getAttribute('aria-expanded') !== 'true') await switcher(nav).click();
  const link = role(pagePanel(nav), 'link', name);
  await link.waitFor();
  return link;
}

async function approvalShortcut(nav, active = false) {
  const link = role(shortcuts(nav), 'link', 'Approvals');
  if (await nav.locator('a[href="/approvals"]').count() !== 1 || await link.count() !== 1) return false;
  const label = await link.getByText('Approvals', { exact: true }).boundingBox();
  return !!label && label.width > 1 && label.height > 1 &&
    await link.getAttribute('href') === '/approvals' &&
    (await link.getAttribute('aria-current') === 'page') === active;
}

// Check actual bounds and hit targets. A clipped disclosure can leave the
// document's scrollWidth unchanged, and clicking a link may scroll it into view.
async function reachable(root) {
  return root.evaluate(panel => {
    const controls = panel.querySelectorAll('a[href], button, [role="combobox"]');
    return panel.scrollWidth <= panel.clientWidth + 1 && [panel, ...controls].every(el => {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return true;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return false;
      // The submit button covers the right end of a narrow search input.
      const x = r.left + r.width / (el.getAttribute('role') === 'combobox' ? 3 : 2);
      return el === panel || el.contains(document.elementFromPoint(x, r.top + r.height / 2));
    });
  });
}

async function navigation({ page, admin, theme, phone, shot, stage, check }) {
  const nav = primary(page);
  const home = role(nav, 'link', 'ContextShare home');
  const trigger = switcher(nav);
  const panel = pagePanel(nav);
  const search = nav.getByRole('combobox');
  const themeToggle = role(nav, 'group', 'Theme');
  const bell = button(nav, 'Notifications');
  const account = nav.getByRole('button', { name: /^Account: / });
  const original = page.viewportSize();
  const widths = !phone && !admin && theme === 'light' ? [320, 640, 768, 1024, 1920, original.width] : [original.width];
  const destinations = { ...core, ...components, Settings: '/settings' };
  for (const width of widths) {
    const small = width < 768;
    const label = width + 'px header ';
    stage(label + 'layout');
    if (width !== page.viewportSize().width) await page.setViewportSize({ ...original, width });
    await role(shortcuts(nav), 'link', 'Approvals').waitFor();
    await search.waitFor();
    await trigger.waitFor();
    if (width >= 1280) await role(shortcuts(nav), 'link', 'Artifacts').waitFor();
    const row = await Promise.all([home, search, themeToggle, bell, account].map(el => el.boundingBox()));
    const logo = await home.locator('img').boundingBox();
    const searchWidth = row[1]?.width ?? 0;
    check(label + 'keeps the signed-in taskboard icon and a usable search field',
      await home.getAttribute('href') === '/projects' && logo?.width === 34 && logo.height === 34 &&
      logo.x + logo.width <= row[1]?.x && searchWidth >= 96, { searchWidth });
    check(label + 'keeps search, theme, notifications and account reachable in order',
      await nav.count() === 1 && await reachable(nav) &&
      row.every((r, i) => r && (i === 0 || (r.x >= row[i - 1].x + row[i - 1].width - 1 &&
        Math.abs(r.y + r.height / 2 - row[0].y - row[0].height / 2) <= 7))));
    const visible = await shortcuts(nav).getByRole('link').count();
    const position = await trigger.boundingBox();
    check(label + 'shows direct shortcuts and a single page switcher',
      await approvalShortcut(nav) && await trigger.getAttribute('aria-expanded') === 'false' &&
      (small ? visible === 4 && position.y >= page.viewportSize().height - 60
        : position.y <= 20 && (width >= 1280 ? visible === 7 : visible >= 3)));
    if (small && width === original.width) await shot('menu');

    stage(label + 'keyboard access to pinned shortcuts and switcher');
    await home.focus();
    for (const shortcut of await shortcuts(nav).getByRole('link').all()) {
      await page.keyboard.press('Tab');
      await focused(shortcut);
    }
    await page.keyboard.press('Tab');
    await focused(trigger);
    await page.keyboard.press('Tab');
    await focused(search);
    await trigger.press('Enter');
    await panel.waitFor();
    check(label + 'lists each available destination once in the switcher',
      await trigger.getAttribute('aria-expanded') === 'true' && await trigger.getAttribute('aria-controls') === 'pcp-page-switcher' &&
      await reachable(panel) && await panel.getByRole('link').count() === Object.keys(destinations).length);
    for (const [name, href] of Object.entries(destinations)) {
      const link = role(panel, 'link', name);
      const description = await link.getAttribute('title');
      check(label + name + ' destination and description', await link.getAttribute('href') === href && !!description &&
        (name !== 'Artifacts' || (/session/i.test(description) && /attachment|file/i.test(description))));
    }
    for (const link of await panel.getByRole('link').all()) {
      await page.keyboard.press('Tab');
      await focused(link);
    }
    if (width === original.width) await shot('components');
    stage(label + 'switcher Escape and focus restoration');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await focused(trigger);
    check(label + 'switcher restores focus', await trigger.getAttribute('aria-expanded') === 'false');
    check(label + 'Connections is absent from primary navigation',
      await nav.locator('a[href="/settings#installed-plugins"]').count() === 0 &&
      await role(nav, 'link', 'Connections').count() === 0);
    const footer = role(page, 'contentinfo', 'Site footer');
    const source = role(footer, 'link', width < 640 ? 'Source' : 'Source code');
    const status = role(footer, 'link', 'Server status');
    check(label + 'keeps source and server status reachable above the phone shortcuts',
      await nav.locator('a[href*="github.com"]').count() === 0 && await footer.count() === 1 &&
      await source.isVisible() && await source.getAttribute('href') === 'https://github.com/ContextShare/contextshare' &&
      await status.isVisible() && await status.getAttribute('href') === '/server-status' &&
      await reachable(footer) && await footer.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.offsetHeight <= 45 && Array.from(el.querySelectorAll('a')).filter(a => a.offsetWidth).every(a =>
          Math.abs(a.getBoundingClientRect().top - rect.top) < 7);
      }));
  }
}

// Wait for the labelled portal and its focus effect before interacting with it.
// Each check re-resolves locators after React updates and internal scrolling.
async function checkDialog({ page, check, stage }, heading, opener, exercise) {
  const panel = role(page, 'dialog', heading);
  const close = button(panel, 'Close');
  stage(heading + ' opens and receives focus');
  await opener.click();
  await panel.waitFor();
  await panel.locator(':focus').waitFor();
  check(heading + ' is a labelled modal', await panel.getAttribute('aria-modal') === 'true');
  await exercise(panel);
  stage(heading + ' geometry and focus trap');
  const controls = await panel.evaluate(root => {
    const r = root.getBoundingClientRect();
    const inside = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
    let total = 0;
    let blocked = 0;
    for (const el of root.querySelectorAll('button, input, select, textarea, a[href]')) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
      // Tall dialogs and the nested folder tree can each scroll on phones.
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (!hit || !el.contains(hit)) blocked++;
      total++;
    }
    return { inside, total, blocked };
  });
  check(heading + ' fits viewport', controls.inside);
  check(heading + ' controls are reachable', controls.total > 1 && !controls.blocked, controls);

  // Close is the first tab stop. Exercise wrapping both ways and the full form.
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await panel.locator(':focus').waitFor();
  const wrapped = await close.evaluate(el => document.activeElement !== el);
  await page.keyboard.press('Tab');
  await focused(close);
  let trapped = wrapped;
  for (let i = 0; i <= controls.total; i++) {
    await page.keyboard.press('Tab');
    if (!await panel.evaluate(root => root.contains(document.activeElement))) {
      trapped = false;
      break;
    }
  }
  check(heading + ' traps forward and reverse Tab', trapped);
  stage(heading + ' Escape and focus restoration');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await focused(opener);
  check(heading + ' Escape restores opener focus', true);
  stage(heading + ' close button and focus restoration');
  await opener.click();
  await panel.locator(':focus').waitFor();
  await close.click();
  await panel.waitFor({ state: 'hidden' });
  await focused(opener);
  check(heading + ' close button restores opener focus', true);
}

async function dashboard({ page, admin, theme, shot, check, stage }) {
  stage('signed-in dashboard and selected session');
  await page.goto(admin ? '/dashboard?session=ses_ui_admin' : '/dashboard?session=ses_ui_owned', { waitUntil: 'domcontentloaded' });
  const account = button(page, admin ? 'Account: UI Admin' : 'Account: UI Member');
  await account.waitFor();
  await page.locator('header h2').filter({ hasText: admin ? 'Unowned admin-only session' : 'Member owned session' }).waitFor();
  const sidebar = page.locator('aside');
  await sidebar.getByText('UI topic', { exact: true }).waitFor();
  check('signed-in dashboard renders selected theme', await page.evaluate(() => document.documentElement.classList.contains('dark')) === (theme === 'dark'));
  if (!admin) check('unowned session absent from dashboard', await page.getByText('Unowned admin-only session', { exact: true }).count() === 0);
  await shot('dashboard');

  stage('account menu and keyboard dismissal');
  await account.click();
  const popup = page.locator('#account-options');
  await role(popup, 'link', 'Profile').waitFor();
  await role(popup, 'link', 'Settings').waitFor();
  await button(popup, 'Logout').waitFor();
  check('account options', await popup.locator('a, button').count() === 3);
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await focused(account);
}

async function visibility({ page, admin, check, stage }) {
  stage('session and project visibility');
  const visible = await page.evaluate(async () => {
    const get = path => fetch('/api/v1/' + path, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const [sessions, session, projects, detail] = await Promise.all([
      get('sessions'), get('sessions/ses_ui_admin'), get('projects'), get('projects/prj_ui'),
    ]);
    const rows = (await sessions.json()).sessions;
    const listed = (await projects.json()).projects;
    return {
      sessions: sessions.ok && Array.isArray(rows),
      owned: Array.isArray(rows) && rows.some(s => s.id === 'ses_ui_owned' && s.topic_id === 'top_ui'),
      unowned: Array.isArray(rows) && rows.some(s => s.id === 'ses_ui_admin'),
      linked: Array.isArray(rows) && rows.some(s => s.id === 'ses_ui_project'),
      session: session.status,
      projects: projects.ok && Array.isArray(listed),
      fixture: Array.isArray(listed) && listed.some(p => p.id === 'prj_ui'),
      detail: detail.status,
    };
  });
  check('owned and unowned session visibility', visible.sessions && visible.owned && visible.unowned === admin && visible.linked === admin);
  check('session detail authorization', visible.session === (admin ? 200 : 403), { status: visible.session });
  check('project list visibility', visible.projects && visible.fixture === admin);
  check('project detail authorization', visible.detail === (admin ? 200 : 403), { status: visible.detail });
}

async function connection(run) {
  const { page, admin, check, stage, shot } = run;
  const id = admin ? 'ses_ui_admin' : 'ses_ui_owned';
  const opener = button(page, 'Session connection');
  await checkDialog(run, 'Connection', opener, async panel => {
    stage('workspace recording URL');
    check('no desktop links or resume prompts', await page.locator('a[href^="codex:"]').count() === 0 && await button(panel, 'Copy resume prompt').count() === 0);
    await panel.getByText('No temporary link yet.', { exact: true }).waitFor();
    check('workspace recording URL belongs to selected session',
      await panel.locator('code').evaluate((el, id) => el.textContent === location.origin + '/r/' + id, id));
    await shot('connection');
    stage('temporary link generation');
    const [response] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/sessions/' + id + '/access-code'),
      button(panel, 'Generate temporary link').click(),
    ]);
    check('temporary link creation', response.status() === 201, { status: response.status() });
    if (response.status() !== 201) return;
    await panel.getByText(/^Expires in .+ \(max 24h\)\.$/).waitFor();
    const link = panel.locator('code').nth(1);
    check('temporary link has a code and expiry', await link.evaluate(el => {
      const url = new URL(el.textContent);
      return /^\/l\/[^/]+$/.test(url.pathname) && ['http:', 'https:'].includes(url.protocol);
    }));
    // The code grants access. Keep it out of screenshots as well as logs.
    await shot('access-link', { mask: [panel.locator('code')] });
  });
}

async function privateMcpPrompt({ page, check, stage }) {
  stage('MCP prompt copy and private fallback');
  // Intercept both writes. Keep all prompt comparisons in the page, out of logs and screenshots.
  const path = '**/api/v1/sessions/*/tokens';
  let issued = 0;
  const fake = route => route.fulfill({ json: { access_token: 'fixture-only-' + ++issued } });
  await page.route(path, fake);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      attempts: 0, matched: false,
      async writeText(value) {
        if (++this.attempts !== 2) throw new DOMException('Blocked', 'NotAllowedError');
        this.matched = value === document.querySelector('[role="dialog"] pre')?.textContent;
      },
    }});
  });
  const prompt = role(page, 'dialog', 'Private MCP prompt. It will not be shown again.');
  async function blocked(id) {
    await button(page, 'Paste fallback to record').click();
    const paste = role(page, 'dialog', 'Paste fallback to record');
    await paste.getByRole('button', { name: /^Agent prompts and fallback formats/ }).click();
    await button(paste, 'Copy prompt: MCP/tool').click();
    await prompt.waitFor();
    check('blocked copy shows only the requested session prompt', await prompt.locator('pre').evaluate(
      (el, { id, issued }) => el.textContent.includes(location.origin + '/r/' + id) &&
        el.textContent.includes('fixture-only-' + issued), { id, issued }));
  }
  try {
    const sidebar = page.locator('aside');
    const topic = sidebar.getByRole('button', { name: /^UI topic \(\d+\)$/ });
    if (await topic.getAttribute('aria-expanded') === 'false') await topic.press('Enter');
    await sidebar.getByText('Member owned session', { exact: true }).click();
    await page.waitForURL('**/dashboard?session=ses_ui_owned');
    await blocked('ses_ui_owned');
    check('no automatic retry', await page.evaluate(() => navigator.clipboard.attempts === 1));
    await button(prompt, 'Copy').click();
    await page.waitForFunction(() => navigator.clipboard.matched && navigator.clipboard.attempts === 2);
    check('explicit retry copies the displayed prompt without minting another token',
      issued === 1);

    stage('MCP prompt dismissal on session and account changes');
    await page.goBack();
    await page.locator('header h2').filter({ hasText: 'Unowned admin-only session' }).waitFor();
    await prompt.waitFor({ state: 'detached' });
    if (!await page.evaluate(() => navigator.clipboard?.matched && navigator.clipboard.attempts === 2))
      throw new Error('Synthetic clipboard missing after session navigation');
    await blocked('ses_ui_admin');
    await page.evaluate(() => {
      const prior = localStorage.getItem('ui_token');
      localStorage.setItem('ui_token', 'changed-fixture-identity');
      try { window.dispatchEvent(new Event('focus')); }
      finally {
        if (prior === null) localStorage.removeItem('ui_token');
        else localStorage.setItem('ui_token', prior);
      }
    });
    await prompt.waitFor({ state: 'detached' });
    check('session and account switches remove private prompts without copying again',
      issued === 2 && await page.evaluate(() => navigator.clipboard.attempts === 3 &&
        !document.body.textContent.includes('fixture-only-')));
  } finally {
    await page.unroute(path, fake);
    await page.evaluate(() => { delete navigator.clipboard; });
  }
  await page.reload();
}

async function profile({ page, check, stage, admin }) {
  stage('personal profile independent of Stats');
  await button(page, admin ? 'Account: UI Admin' : 'Account: UI Member').click();
  const [providerResponse, recoveryResponse] = await Promise.all([
    page.waitForResponse(r => r.url() === base.origin + '/api/v1/profile/provider'),
    page.waitForResponse(r => r.url() === base.origin + '/api/v1/profile/recovery'),
    role(page.locator('#account-options'), 'link', 'Profile').click(),
  ]);
  await page.waitForURL('**/profile');
  const personal = role(page, 'region', 'Personal sessions');
  const storage = role(page, 'region', 'Storage used');
  await personal.waitFor();
  await storage.waitFor();
  const count = personal.locator('dt').filter({ hasText: /^Total sessions$/ }).locator('+ dd');
  check('Profile counts owned sessions only and keeps timeline links separate',
    await count.innerText() === (admin ? '0' : '1') && await page.locator('main a[href*="stats=1"]').count() === 0);
  check('Profile shows registration time, storage and its breakdown',
    await page.locator('dt').filter({ hasText: /^Registered$/ }).locator('+ dd time[datetime]').isVisible() &&
    await storage.getByText('0 B', { exact: true }).count() === 6 &&
    await storage.getByText('Task files and revisions', { exact: true }).isVisible());

  stage('profile security and current device retention');
  const security = role(page, 'region', 'Security');
  const devices = role(security, 'region', 'Signed-in devices');
  await devices.getByText('This browser', { exact: true }).waitFor();
  await devices.getByText('Change sign-in duration', { exact: true }).click();
  const remember = role(devices, 'checkbox', 'Remember this device');
  const hours = devices.getByRole('combobox');
  check('device retention is opt-in', !await remember.isChecked() && await hours.count() === 0);
  await remember.check();
  check('remembered devices are capped at three days idle and thirty days total',
    await hours.inputValue() === '72' &&
    await hours.evaluate(el => Array.from(el.options, o => o.value).join(',') === '12,24,48,72') &&
    await devices.getByText(/up to 30 days from sign-in/).isVisible());
  await hours.selectOption('24');
  check('changing retention requires sign-in and cannot revoke this browser',
    await hours.inputValue() === '24' && await button(devices, 'Sign in again to apply').isVisible() &&
    await devices.getByRole('button', { name: /^Sign out / }).count() === 0 && await fits(page));
  await remember.uncheck();

  stage('profile identity provider and recovery controls');
  const provider = role(security, 'region', 'Identity provider (OIDC)');
  const recovery = role(security, 'region', 'Recovery token');
  const settings = await providerResponse.json();
  await provider.getByRole('status').waitFor({ state: 'hidden' });
  check('provider controls are restricted to eligible administrators',
    providerResponse.ok() && await button(provider, 'Edit provider').isVisible() ===
      Boolean(admin && settings.enabled && settings.canManage && !settings.managed));
  // The standard isolated Docker fixture has no OIDC provider. It must never
  // issue credentials to a synthetic browser session when sign-in is disabled.
  if (!settings.enabled) {
    await recovery.getByRole('alert').waitFor();
    check('disabled provider cannot generate a recovery token',
      await provider.getByText('Provider sign-in is unavailable on this server.').isVisible() &&
      recoveryResponse.status() === 403 && await button(recovery, 'Generate token').count() === 0);
  } else {
    await button(recovery, 'Generate token').click();
    const create = button(recovery, 'Create token');
    await recovery.getByRole('combobox').selectOption('14');
    check('recovery creation requires interaction and offers a retention period',
      recoveryResponse.ok() && await create.isDisabled() && await recovery.getByRole('combobox').inputValue() === '14');
    const collect = button(recovery, 'Collect movement');
    await collect.focus();
    const samples = role(recovery, 'progressbar', 'Interaction samples');
    const remaining = await samples.evaluate(el => el.max - el.value);
    for (let n = 0; n < remaining; n++) await page.keyboard.press('Space');
    check('interaction enables recovery creation', await create.isEnabled());
    await button(recovery, 'Cancel').click();
    await button(recovery, 'Generate token').waitFor();
  }
}

async function approvals({ page, check, stage, shot, phone, admin, theme }) {
  const nav = primary(page);
  const trigger = switcher(nav);
  const panel = pagePanel(nav);
  if (!admin && theme === 'light') {
    stage('Stats and session attachments from navigation');
    await (await navEntry(page, 'Stats')).click();
    await page.waitForURL('**/stats');
    await role(page, 'heading', 'Stats').waitFor();
    const attachments = await navEntry(page, 'Artifacts');
    check('Stats opens its own page and marks the current component',
      await role(phone ? panel : shortcuts(nav), 'link', 'Stats').getAttribute('aria-current') === 'page');
    await attachments.click();
    await page.waitForURL('**/artifacts');
    await role(page, 'heading', 'Artifacts').waitFor();
    await trigger.waitFor();
    check('Artifacts opens its own explorer with the switcher closed',
      await trigger.getAttribute('aria-expanded') === 'false');
    await trigger.click();
    const recent = role(panel, 'region', 'Recent');
    await role(recent, 'link', 'Stats').waitFor();
    check('switcher remembers the previous destination without query strings',
      await recent.getByRole('link').first().getAttribute('href') === '/stats' &&
      await recent.getByRole('link').evaluateAll(links => links.every(link => !link.search && !link.hash)));
    await page.keyboard.press('Escape');
    await focused(trigger);
  }
  stage('Search from navigation');
  await (await navEntry(page, 'Search')).click();
  await page.waitForURL('**/search');
  await role(page, 'heading', 'Search PCP').waitFor();
  await role(shortcuts(nav), 'link', 'Approvals').waitFor();
  check('Search keeps shortcuts and workspace search while hiding only the header search',
    await approvalShortcut(nav) && await nav.getByRole('combobox').count() === 0 &&
    await role(page, 'combobox', 'Search PCP').isVisible() &&
    await role(shortcuts(nav), 'link', 'Sessions').isVisible() && await reachable(nav));
  if (!admin && theme === 'light') {
    stage('Current Search component and keyboard dismissal');
    await trigger.click();
    check('Search is the current component', await role(panel, 'link', 'Search').getAttribute('aria-current') === 'page');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await focused(trigger);
  }
  stage('Keyboard navigation from Search to Approvals');
  await role(nav, 'link', 'ContextShare home').focus();
  for (const name of ['Sessions', 'Projects', 'Approvals']) {
    await page.keyboard.press('Tab');
    await focused(role(shortcuts(nav), 'link', name));
  }
  check('Approvals is directly reachable without expanding another menu',
    await approvalShortcut(nav) && await trigger.getAttribute('aria-expanded') === 'false');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/approvals');
  await page.getByRole('heading', { name: /^Approvals( unavailable)?$/ }).waitFor();
  await nav.getByRole('combobox').waitFor();
  await role(shortcuts(nav), 'link', 'Approvals').waitFor();
  check('Approvals restores header search and marks the current shortcut',
    await approvalShortcut(nav, true) && await trigger.getAttribute('aria-expanded') === 'false');
  // docker-compose.test.yml sets APP_VERSION=test, which intentionally
  // disables Approval. Jenkins runs the versioned image and must load the board.
  const testVersion = await page.evaluate(async () => {
    const health = await fetch('/api/v1/health', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return health.ok && (await health.json()).version === 'test';
  });
  if (testVersion) {
    await role(page, 'heading', 'Approvals unavailable').waitFor();
    await page.getByRole('status').filter({ hasText: 'Unsupported core version. Decide locally.' }).waitFor();
    check('unversioned test image advises local decisions', await button(page, 'Approve all recommended').count() === 0);
    await shot('approvals');
    return;
  }
  // Neither fixture owns the questions seeded for the separate Approval run.
  const inbox = button(page, 'Back to inbox');
  const history = button(page, 'Approval history');
  const approveAll = button(page, 'Approve all recommended');
  await approveAll.waitFor();
  await history.waitFor();
  await page.getByText('0 of 0 eligible', { exact: true }).waitFor();
  check('inbox excludes other owners’ questions', await approveAll.isDisabled());
  check('signed-in Approval board fits the viewport', await fits(page));
  await shot('approvals');
  await history.click();
  await inbox.waitFor();
  await approveAll.waitFor({ state: 'hidden' });
  await inbox.click();
  await approveAll.waitFor();
  check('Approval history and inbox switch', await history.isVisible());
}

async function credentials(run) {
  const { page, admin, check, stage, shot } = run;
  stage('Connections advanced credentials');
  await button(page, admin ? 'Account: UI Admin' : 'Account: UI Member').click();
  await role(page.locator('#account-options'), 'link', 'Settings').click();
  if (page.viewportSize().width < 768) await button(page, 'Settings menu').click();
  await role(role(page, 'navigation', 'Settings'), 'link', 'Connections').click();
  await page.waitForURL('**/settings#installed-plugins');
  const plugins = page.locator('#installed-plugins');
  await plugins.locator('summary').filter({ hasText: 'Advanced' }).click();
  const opener = button(plugins, 'Manage integration credentials');
  await checkDialog(run, 'Token manager', opener, async panel => {
    stage('scoped manager folder tree and initial focus');
    const name = role(panel, 'textbox', 'Token name');
    await focused(name);
    const topic = button(panel, 'UI topic');
    await topic.waitFor();
    const global = button(panel, 'Global (full access)');
    if (admin) await global.waitFor();
    check('only admins have the global scope', await global.count() === (admin ? 1 : 0));
    await shot('token-manager');
    stage('choose a scope and configure permissions');
    await name.fill('ui-check');
    const create = button(panel, 'Create token');
    check('name alone cannot create a token', await name.inputValue() === 'ui-check' && await create.isDisabled());
    if (admin) {
      await global.click();
    } else {
      await topic.click();
      await button(panel, 'Member owned session').click();
    }
    await create.and(panel.locator('button:enabled')).waitFor();
    const permission = role(panel, 'checkbox', 'Read all');
    await permission.check();
    const expiry = panel.getByRole('combobox');
    await expiry.selectOption('1h');
    check('scope, permission and expiration are editable', await permission.isChecked() && await expiry.inputValue() === '1h');
    // Exercise the form without issuing a long-lived integration credential.
  });
}

async function home({ page, check, stage, shot }) {
  stage('signed-in landing page');
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const workspace = role(page, 'region', 'Explore the workspace');
  const sample = role(page, 'region', 'Sample project');
  const guides = role(page, 'navigation', 'Guides');
  const entry = role(page, 'link', 'Open taskboard');
  await entry.waitFor();
  await workspace.locator('a[href="/rules"]').waitFor();
  const links = await workspace.getByRole('link').evaluateAll(items => items.map(item => item.pathname).sort());
  check('home opens the taskboard and enabled tools without another login',
    await entry.getAttribute('href') === '/projects' && await role(primary(page), 'link', 'Login').count() === 0 &&
    links.join() === ['/dashboard', ...Object.values(components)].sort().join());
  check('home links directly to documentation and setup guides',
    await guides.getByRole('link').count() === 4 &&
    await guides.getByRole('link').evaluateAll(items => items.every(item =>
      item.href.startsWith('https://contextshare.github.io/contextshare/') && item.rel.includes('noreferrer'))) &&
    await page.locator('main article[data-markdown]').count() === 0 && await fits(page));
  await shot('home');
  stage('local sample project');
  const task = role(sample, 'checkbox', 'Fix the cart total');
  await task.check();
  check('sample task toggles the progress count', await sample.getByText('2 of 3 complete').isVisible());
  await button(sample, 'Sessions').click();
  await sample.getByRole('button', { name: /Verify the fix/ }).click();
  check('sample sessions show the next task', await sample.getByText(/Check the phone layout next/).isVisible());
  await button(sample, 'Rules').click();
  const file = role(sample, 'combobox', 'Changed file');
  check('sample cart file matches the rule', await sample.getByText('Applies', { exact: true }).isVisible());
  await file.selectOption('docs/checkout.md');
  check('sample docs file skips the rule', await sample.getByText('Skipped', { exact: true }).isVisible());
  await button(sample, 'Approvals').click();
  await button(sample, 'Below the subtotal').click();
  check('sample approval responds without opening a real question',
    await button(sample, 'Below the subtotal').getAttribute('aria-pressed') === 'true' && new URL(page.url()).pathname === '/');
  await button(sample, 'Tasks').click();
  await button(sample, 'Reset example').click();
  check('sample resets and fits the viewport', !await task.isChecked() && await fits(page));
}

// Exercise the real dialogs without creating rows in the shared browser fixture.
async function taskCreation(page, check) {
  const add = button(page, 'Add task');
  await add.focus();
  await page.keyboard.press('Enter');
  const root = role(page, 'dialog', 'Add task');
  const title = role(root, 'textbox', 'Title');
  await focused(title);
  await title.fill('   ');
  check('board dialog names the top-level destination and requires a title',
    await root.getByText('Top-level task · Unassigned').isVisible() &&
    await button(root, 'Create task').isDisabled() && await reachable(root));
  await page.keyboard.press('Escape');
  await focused(add);

  await button(page, 'Category').click();
  const category = page.locator('summary').filter({ hasText: 'UI topic' }).first();
  await category.focus();
  await page.keyboard.press('Enter');
  await add.click();
  await focused(title);
  check('board names the selected category before creation',
    await root.getByText('Top-level task in category · UI topic').isVisible());
  await page.keyboard.press('Escape');
  await button(page, 'Project').click();
  await button(page, 'Maintain local drives').click();
  const drawer = role(page, 'complementary', 'Task detail panel');
  const child = button(drawer, 'Add subtask');
  const modal = role(page, 'dialog', 'Add subtask');
  const name = role(modal, 'textbox', 'Title');
  await child.waitFor();
  if (page.viewportSize().width >= 1024) {
    await add.click();
    await focused(name);
    check('board selection opens a subtask under the displayed parent',
      await modal.getByText('Parent task · Maintain local drives').isVisible());
    await page.keyboard.press('Escape');
    await focused(add);
  }
  await child.click();
  await focused(name);
  check('task details name the same direct parent and fit the viewport',
    await modal.getByText('Parent task · Maintain local drives').isVisible() && await reachable(modal));
  await page.keyboard.press('Escape');
  await focused(child);

  const requests = [];
  const endpoint = '**/api/v1/tasks';
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const intercept = async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    requests.push(req.postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 403, json: { error: 'Test creation denied' } });
    if (requests.length === 3) return route.fulfill({ status: 201, json: { success: true } });
    await hold;
    return route.fulfill({ status: 201, json: {
      success: true, id: 'tsk_ui_child', title: 'Check drives', parent_id: 'tsk_ui_assigned', topic_id: null,
    } });
  };
  await page.route(endpoint, intercept);
  try {
    // This over-limit description stays local and must survive a detail reload.
    const parentDraft = role(drawer, 'textbox', 'Description');
    await parentDraft.fill('x'.repeat(4001));
    await child.click();
    await name.fill('  Check drives  ');
    const priority = role(modal, 'combobox', 'Priority');
    const description = role(modal, 'textbox', 'Description');
    await priority.selectOption('0');
    await description.fill('Check free space');
    await name.press('Enter');
    await modal.getByRole('alert').waitFor();
    const body = requests[0];
    check('failed creation keeps input and sends only the chosen parent and child fields',
      body?.parent_id === 'tsk_ui_assigned' && !('topic_id' in body) && body.title === 'Check drives' &&
      body.priority === 0 && body.description === 'Check free space' && await priority.inputValue() === '0' &&
      await name.inputValue() === '  Check drives  ' && await description.inputValue() === 'Check free space');
    const pending = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/v1/tasks');
    await modal.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await pending;
    await page.keyboard.press('Escape');
    check('pending creation blocks dismissal and repeated submits',
      await button(modal, 'Creating…').isDisabled() && await button(modal, 'Cancel').isDisabled());
    release();
    await focused(child);
    const link = role(drawer, 'link', 'Check drives');
    await link.waitFor();
    check('retry confirms once and leaves the parent open',
      requests.length === 2 && await link.getAttribute('href') === '/tasks/tsk_ui_child' &&
      await role(drawer, 'heading', 'Maintain local drives').isVisible() &&
      await parentDraft.inputValue() === 'x'.repeat(4001) && await fits(page));
    await child.click();
    await name.fill('Unconfirmed child');
    await name.press('Enter');
    await modal.getByRole('alert').waitFor();
    check('an unconfirmed write cannot be submitted again',
      await button(modal, 'Create subtask').isDisabled() && await name.inputValue() === 'Unconfirmed child');
    await page.keyboard.press('Escape');
    await focused(child);
  } finally {
    release();
    await page.unroute(endpoint, intercept);
  }
  await button(drawer, 'Close task detail').click();
}

async function projects({ page, admin, check, stage, shot }) {
  // Each search remounts its table to clear selection. The column widths
  // belong to the table and survive the change of rows.
  async function filterRows(region, field, value, column) {
    const handle = role(region, 'separator', 'Resize ' + column + ' column');
    if (page.viewportSize().width < 1024) {
      await field.fill(value);
      await region.getByRole('table').waitFor();
      check(column + ' table fits without desktop controls', !await handle.count() && await fits(page));
      return;
    }
    await handle.press('ArrowRight');
    await region.locator('colgroup').waitFor({state:'attached'});
    const width = await handle.getAttribute('aria-valuenow');
    await field.fill(value);
    await handle.and(page.locator('[aria-valuenow="' + width + '"]')).waitFor();
    await region.locator('colgroup').waitFor({state:'attached'});
    check(column + ' width survives filtering', Number(width) > 0 && await fits(page));
    await handle.press('Home');
    await region.locator('colgroup').waitFor({state:'detached'});
  }
  stage('Projects task board');
  await role(primary(page), 'link', 'ContextShare home').click();
  await page.waitForURL('**/projects');
  const notice = role(page, 'link', 'Review in Settings');
  await notice.waitFor();
  const gear = role(page, 'link', 'Project settings for Maintenance · Test laptop');
  check('board offers a nonblocking review link and omits settings panels',
    await notice.getAttribute('href') === '/settings#projects' &&
    await notice.evaluate(el => getComputedStyle(el.closest('[role=status]')).pointerEvents === 'none') &&
    await gear.count() === 0 && await page.locator('section[aria-label="Project definitions"],section[aria-label^=Unassigned]').count() === 0);
  await button(page, 'Category').click();
  check('category view omits project gears', await gear.count() === 0);
  await button(page, 'Project').click();
  await button(page, 'Add task').waitFor();
  check('project board loads', await role(page, 'combobox', 'Sort by').isVisible());
  await gear.waitFor();
  check('project view shows bound work while unassigned tasks stay in Settings',
    await button(page, 'Maintain local drives').isVisible() && await button(page, 'Review offline workspace').count() === 0);
  check('right-hand gear targets the matching project on narrow and wide boards',
    await gear.evaluate(el => {
      const box = el.getBoundingClientRect();
      const header = el.closest('summary').getBoundingClientRect();
      const edge = Math.min(header.right, el.closest('.overflow-x-auto').getBoundingClientRect().right);
      return box.left > 0 && edge - box.right >= 0 && edge - box.right <= 16 && box.right <= innerWidth &&
        el.hash === '#definition' && el.pathname.startsWith('/projects/');
    }));
  if (admin && page.viewportSize().width > 768) {
    await notice.waitFor({state:'detached', timeout:5000});
    await button(page, 'List').click();
    await button(page, 'Project').click();
    check('the warning disappears without blocking the board or repeating on view change', await notice.count() === 0);
  }
  await shot('projects', { fullPage: true });
  stage('create a task or direct subtask');
  await taskCreation(page, check);
  stage('local maintenance project');
  await gear.click();
  const localEditor = role(page, 'form', 'Edit project');
  await localEditor.waitFor();
  check('a managed device can be renamed but keeps its local drive scope',
    await localEditor.getByText(/win-ui-check · Local only · All local drives/).isVisible() &&
    await role(localEditor, 'textbox', 'Project name').inputValue() === 'Maintenance · Test laptop' &&
    await role(localEditor, 'textbox', 'Description').isEditable() &&
    await button(localEditor, 'Add remote').count() === 0 && await button(localEditor, 'Add directory').count() === 0);
  await button(localEditor, 'Cancel').click();
  stage('user project settings');
  await button(page, admin ? 'Account: UI Admin' : 'Account: UI Member').click();
  await role(page.locator('#account-options'), 'link', 'Settings').click();
  if (page.viewportSize().width < 768) await button(page, 'Settings menu').click();
  await role(role(page, 'navigation', 'Settings'), 'link', 'Projects').click();
  await page.waitForURL('**/settings#projects');
  const unassigned = role(page, 'region', 'Unassigned tasks');
  const search = role(unassigned, 'searchbox', 'Search unassigned tasks');
  await filterRows(unassigned, search, 'tsk_ui_unlinked', 'Task');
  const task = role(unassigned, 'checkbox', 'Select Review offline workspace');
  await task.check();
  const target = role(unassigned, 'combobox', 'Primary project');
  const maintenance = await target.locator('option').filter({ hasText:'win-ui-check' }).getAttribute('value');
  await target.selectOption(maintenance);
  await button(unassigned, 'Assign project').click();
  await role(unassigned, 'list', 'Tasks to assign').waitFor();
  await focused(role(unassigned, 'heading', 'Assign project · 1'));
  const confirm = button(unassigned, 'Confirm Assign project');
  check('unassigned task review identifies the task and destination before any write',
    await unassigned.getByText('tsk_ui_unlinked', {exact:true}).isVisible() &&
    await confirm.isEnabled() && await fits(page));
  await button(unassigned, 'Cancel').click();
  stage('assignment review selection and account changes');
  await search.fill('Review offline workspace');
  check('changing the search clears selection and destination even when the same row matches',
    !await task.isChecked() && await target.inputValue() === '');
  await task.check();
  await target.selectOption(maintenance);
  await button(unassigned, 'Assign project').click();
  // Simulate a sign-in change in the same turn as confirmation, before a focus
  // or storage event can clear the preview. Never let a write reach the fixture.
  const path = '**/api/v1/tasks/*/projects';
  let writes = 0;
  const block = route => { writes++; return route.fulfill({status:403, json:{error:'Unexpected assignment'}}); };
  await page.route(path, block);
  try {
    await confirm.evaluate(el => {
      const previous = localStorage.getItem('ui_token');
      localStorage.setItem('ui_token', 'changed-fixture-identity');
      try { el.click(); }
      finally {
        if (previous === null) localStorage.removeItem('ui_token');
        else localStorage.setItem('ui_token', previous);
      }
    });
    await unassigned.getByRole('alert').filter({hasText:'Your sign-in changed'}).waitFor();
    check('a stale confirmation drops private rows without writing',
      writes === 0 && await task.count() === 0 && await confirm.count() === 0 && await target.count() === 0);
    await button(unassigned, 'Refresh').click();
    await task.waitFor();
    check('fresh assignment review starts with no selection', !await task.isChecked() && await target.inputValue() === '');
  } finally {
    await page.unroute(path, block);
  }
  await button(page, 'Unassigned sessions').click();
  const sessions = role(page, 'region', 'Unassigned sessions');
  await filterRows(sessions, role(sessions, 'searchbox', 'Search unassigned sessions'), 'ses_ui_owned', 'Session');
  await role(sessions, 'link', 'Member owned session').waitFor();
  check('session review excludes maintenance on a different or unknown device',
    await sessions.locator('option').filter({hasText:'win-ui-check'}).count() === 0 && await fits(page));
  // Projects without tasks remain discoverable independently of board grouping.
  stage('project definitions and selection');
  await button(page, 'Project definitions').click();
  const definitions = role(page, 'region', 'Project definitions');
  await filterRows(definitions, role(definitions, 'searchbox', 'Filter project definitions'), 'prj_ui', 'Project');
  const table = role(definitions, 'table', 'Project definitions');
  await table.waitFor();
  const edit = role(table, 'link', 'Edit circtime');
  const copy = button(definitions, 'Copy project IDs');
  if (!admin) {
    await table.getByText('No matching rows.', { exact: true }).waitFor();
    check('private project absent from member selection and editor',
      await table.getByRole('link').count() === 0 && await copy.isDisabled());
    return;
  }
  await edit.waitFor();
  const select = role(table, 'checkbox', 'Select circtime');
  await select.check();
  check('project definitions support bulk selection and direct editing',
    await copy.isEnabled() && await edit.getAttribute('href') === '/projects/prj_ui#definition' &&
    await role(table, 'link', 'circtime').getAttribute('href') === '/projects/prj_ui' && await fits(page));
  await button(definitions, 'Clear selection').click();
  check('clearing selected projects resets available actions', !await select.isChecked() && await copy.isDisabled());

  stage('project editor, multiple remotes and instance directories');
  await edit.click();
  await page.waitForURL('**/projects/prj_ui#definition');
  const definition = role(page, 'region', 'Project definition');
  const form = role(definition, 'form', 'Edit project');
  const name = role(form, 'textbox', 'Project name');
  const remote = role(form, 'textbox', 'Git remote 1');
  const directories = role(form, 'textbox', 'Absolute working directory');
  const prompt = role(definition, 'link', 'Task rules');
  await form.waitFor();
  await prompt.waitFor();
  check('project prompt opens Conditional Rules with the project selected',
    await prompt.getAttribute('href') === '/rules?project_id=prj_ui' && await prompt.getAttribute('target') === '_blank');
  const paths = await directories.evaluateAll(fields => fields.map(field => field.value));
  check('editor loads the name, remote and both working directories',
    await name.inputValue() === 'circtime' && await remote.inputValue() === 'github.com/example/circtime' &&
    paths.length === 2 && paths.includes('D:/Documents/Github/circtime') &&
    paths.includes('/home/node/.openclaw/workspace/git/circtime'));
  await name.fill('Draft project');
  await button(form, 'Add remote').click();
  await role(form, 'textbox', 'Git remote 2').fill('github.com/example/mirror');
  await button(form, 'Add directory').click();
  const third = role(form, 'group', 'Directory 3');
  await third.getByLabel('Instance ID').fill('openclaw-gateway');
  await third.getByLabel('Absolute working directory').fill('/home/node/other/circtime');
  check('multiple checkouts on one instance fit the editor',
    await directories.count() === 3 && await button(form, 'Save project').isEnabled() && await fits(page));
  await button(form, 'Remove directory 3').click();
  await button(form, 'Remove Git remote 2').click();
  await button(form, 'Cancel').click();
  const opener = button(definition, 'Edit project');
  await focused(opener);
  await opener.click();
  check('cancel discards edits without changing the project',
    await name.inputValue() === 'circtime' && await directories.count() === 2 &&
    await role(form, 'textbox', 'Git remote 2').count() === 0 && new URL(page.url()).hash === '');
  await button(form, 'Cancel').click();

  stage('project detail, workspaces and session');
  await role(page, 'heading', 'circtime').waitFor();
  const session = role(page, 'link', 'Deploy page via GitHub Actions');
  await session.waitFor();
  const detail = await page.locator('main').evaluate(root => {
    const text = root.innerText;
    return text.includes('D:/Documents/Github/circtime') && text.includes('github.com/example/circtime') &&
      text.includes('/home/node/.openclaw/workspace/git/circtime') && text.includes('git clone');
  });
  check('project workspaces, remote, snippets and session', detail && await session.getAttribute('href') === '/dashboard?session=ses_ui_project');
  check('project detail fits the viewport', await fits(page));
  await shot('project-detail', { fullPage: true });
}

async function runChecks(browser, who, viewportName, theme) {
  const prefix = '[' + who + ' ' + viewportName + ' ' + theme + '] ';
  const check = (name, ok, detail) => record(prefix + name, ok, detail);
  let context;
  let current = 'fixture setup';
  try {
    context = await newContext(browser, who, VIEWPORTS[viewportName], theme);
    const page = await context.newPage();
    const run = {
      page, theme, admin: who === 'admin', phone: viewportName === 'phone', check,
      stage: name => { current = name; },
      shot: (name, options = {}) => page.screenshot({
        path: OUT + '/' + [who, name, viewportName, theme].join('-') + '.png', animations: 'disabled', ...options,
      }),
    };
    await dashboard(run);
    await navigation(run);
    await visibility(run);
    await connection(run);
    if (run.admin && !run.phone && theme === 'light') await privateMcpPrompt(run);
    await profile(run);
    await approvals(run);
    await credentials(run);
    await home(run);
    await projects(run);
  } catch (error) {
    check(current, false, { cause: error?.name === 'TimeoutError' ? 'browser wait timed out' : 'browser operation failed' });
  } finally {
    await context?.close();
  }
}

const browser = await chromium.launch();
try {
  for (const viewportName of Object.keys(VIEWPORTS)) {
    for (const theme of ['light', 'dark']) {
      for (const who of ['admin', 'member']) await runChecks(browser, who, viewportName, theme);
    }
  }
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok).length;
console.log(JSON.stringify({ summary: { checks: results.length, failed } }));
process.exitCode = failed ? 1 : 0;
