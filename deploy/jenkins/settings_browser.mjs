// Run only against the disposable Jenkins app. Never read or mutate a real account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import {
  host, fixtureDatabase, signIn, fixturePage, addWebSession, role, button as btn, randomSecret as secret,
  selectedSettings as panel, settingsNav as sidebar, fitsScreen, expectResponse, waitForTexts, assertFields,
  dismissWithEscape, accountRequest, reviewerIdentity, expectVisibleAfter, expectHiddenAfter, text as exact, assertAbsent, region,
} from './browser_fixture.mjs';

const api = host + '/api/v1/';
const reviewer = reviewerIdentity(false);
assert.ok(reviewer.session && reviewer.csrf && process.env.PCP_ADMIN_TOKEN);
const { sql } = await fixtureDatabase({ connectTimeout: null });
const browser = await chromium.launch({args:['--no-sandbox']});
const uid = 'settings-'+randomUUID();
const administrator = { session: secret(), csrf: secret() };
const errors = [];
const link = (p,n) => role(sidebar(p),'link',n);
const heading = (p,n) => role(panel(p),'heading',n);
let phase = 'setup';
async function pageFor(width,admin=false,recovery=false) {
  const context = await browser.newContext({viewport:{width,height:810},hasTouch:width===320,isMobile:width===320});
  if (!recovery) {
    await signIn(context, admin ? administrator : reviewer);
  } else {
    await context.addInitScript(token=>localStorage.setItem('ui_token',token),process.env.PCP_ADMIN_TOKEN);
  }
  return fixturePage(context, errors, 12000, 'client exception');
}
async function fits(page) {
  await fitsScreen(page);
  assert.equal(await page.locator('[id]').evaluateAll(els=>{
    const ids = els.filter(e=>e.id).map(e=>e.id);
    return ids.length-new Set(ids).size;
  }),0,'Duplicate element IDs');
}

const siteEndpoint = api+'admin/settings';
const adminEntries = [['Site colors','site-colors'],['Live sessions & refresh','refresh'],['Access','access'],['Deployment','deployment']];
const primary = p => role(panel(p),'textbox','Primary color');
const secondary = p => role(panel(p),'textbox','Secondary color');
const cutoff = p => role(panel(p),'spinbutton','Inactivity cutoff');
const interval = p => role(panel(p),'spinbutton','Live session refresh');
const palette = p => p.evaluate(()=>['primary','secondary'].map(k=>getComputedStyle(document.documentElement).getPropertyValue('--pcp-'+k).trim()));
async function saveSite(p,button) {
  const result = await expectResponse(p, 'PUT', siteEndpoint, 200, () => btn(panel(p),button).click());
  await exact(panel(p),button==='Save colors'?'Site colors saved.':'Refresh settings saved.').waitFor();
  return (await result.json()).settings;
}

async function verifyStorage(page,admin) {
  const settings = panel(page);
  await heading(page,'Storage map').waitFor();
  for (const [name,path] of [['Task storage','/app/task-assets'],['Attachment storage','/app/blobs']]) {
    const group = region(settings,name);
    await waitForTexts(group, 'Mounted', path);
    for (const text of ['Shared filesystem','Configured host directory']) {
      assert.equal(await exact(group,text).count(),admin?1:0);
    }
    assert.equal(await group.locator('meter').count(),admin?1:0);
  }
  await fits(page);
}
const entries = [
  ['Approvals','approvals'],['Stats','stats'],['Search','search'],['Artifacts','artifacts'],['Conditional Rules','rules'],
];
try {
  await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
    VALUES (${uid},'https://id.test',${uid},'Settings administrator',true)`;
  await addWebSession(sql, uid, administrator, 15);
  phase = 'desktop general';
  const page = await pageFor(1024);
  const reads = [];
  page.on('request',req=>{ if(req.url().startsWith(api)) reads.push(req.url().slice(api.length)); });
  await expectVisibleAfter(page.goto(host+'/settings'),heading(page,'General'));
  await waitForTexts(sidebar(page),'Application Settings','Component Settings','Developer Settings');
  assert.equal(await sidebar(page).locator('a[aria-current="page"]').count(),1);
  await expectVisibleAfter(btn(panel(page),'Re-enable move-task warning').click(),exact(page,'Move-task warning re-enabled.'));
  assert.ok(!reads.some(path=>/^(?:events|diagnostics|artifacts\/storage|plugin-instances|search\/status|notifications\/providers)/.test(path)));
  await link(page,'Overview').focus();
  await expectVisibleAfter(page.keyboard.press('Enter'),region(panel(page),'Components'),role(panel(page),'checkbox','Stats'));
  assert.equal(await panel(page).getByRole('checkbox').count(),5);
  for (const [label,key] of entries) {
    phase = label + ' component';
    const entry = link(page,label);
    assert.equal(await entry.getAttribute('href'),'#'+key);
    await expectVisibleAfter(entry.click(),heading(page,label+' settings'),role(panel(page),'checkbox',label));
    assert.equal(await panel(page).getByRole('checkbox').count(),1);
    assert.equal(await entry.getAttribute('aria-current'),'page');
    assert.equal(new URL(page.url()).hash,'#'+key);
    if (key==='artifacts') await verifyStorage(page,false);
    else assert.equal(await role(page,'heading','Storage map').count(),0);
    if (key==='search') assert.equal(await role(panel(page),'link','Check index health').getAttribute('href'),'#diagnostics');
    await assertAbsent(region(panel(page),'OpenSearch'));
    await fits(page);
  }
  phase = 'history and account panels';
  await page.goBack();
  await verifyStorage(page,false);
  await expectVisibleAfter(page.goForward(),heading(page,'Conditional Rules settings'));
  await link(page,'Approvals').click();
  await expectVisibleAfter(role(panel(page),'link','Choose notification events').click(),heading(page,'Notifications'));
  await link(page,'Connections').click();
  await expectVisibleAfter(page.waitForURL('**/settings#installed-plugins'),heading(page,'Connections'));
  assert.equal(await page.locator('#installed-plugins').count(),1);
  assert.equal(await link(page,'Session launch').count(),0);
  await link(page,'Integration credentials').click();
  const dialog = role(page,'dialog','Token manager');
  await expectVisibleAfter(btn(panel(page),'Manage scoped tokens').click(),dialog);
  assert.equal(await btn(dialog,'Global (full access)').count(),0);
  await dismissWithEscape(page, dialog);
  assert.ok(!reads.includes('search/status'));
  await expectVisibleAfter(link(page,'Health & diagnostics').click(),
    heading(page,'Health & diagnostics'),heading(page,'Installed version'),region(panel(page),'Session health'),
    region(panel(page),'OpenSearch'),heading(page,'Event log'));
  await assertAbsent(heading(page,'Deployment diagnostics'));
  phase = 'member admin route denial';
  await expectVisibleAfter(page.goto(host+'/settings#site-colors'),heading(page,'General'));
  await assertAbsent(exact(sidebar(page),'Admin Settings'),...adminEntries.map(([name])=>link(page,name)));
  assert.ok(!reads.includes('admin/settings'));
  for (const method of ['GET','PUT']) {
    const res = await accountRequest(siteEndpoint, reviewer, method,
      method === 'PUT' ? { revision: 0, primary: '#123456', secondary: '#abcdef' } : undefined);
    assert.equal(res.status,403);
  }

  phase = 'desktop administrator group and color preview';
  const admin = await pageFor(1280,true);
  await expectVisibleAfter(admin.goto(host+'/settings#site-colors'),primary(admin));
  assert.equal(await sidebar(admin).locator('p').last().innerText(),'Admin Settings');
  for (const [name,key] of adminEntries) assert.equal(await link(admin,name).getAttribute('href'),'#'+key);
  const original = await palette(admin);
  const custom = ['#005533','#993311'];
  await primary(admin).fill(custom[0]);
  await secondary(admin).fill(custom[1]);
  assert.deepEqual(await palette(admin),original);
  assert.equal(await panel(admin).getByLabel('Pick primary color',{exact:true}).inputValue(),custom[0]);
  await saveSite(admin,'Save colors');
  await expectVisibleAfter(admin.reload(),primary(admin));
  assert.deepEqual(await palette(admin),custom);
  assert.equal(await secondary(admin).inputValue(),custom[1]);
  await expectVisibleAfter(page.reload(),heading(page,'General'));
  assert.deepEqual(await palette(page),custom);
  assert.equal(await primary(page).count(),0);
  await page.context().close();

  phase = 'administrator refresh settings';
  await link(admin,'Live sessions & refresh').click();
  const cutoffHelp = btn(panel(admin),'About Inactivity cutoff');
  await cutoffHelp.focus();
  // A second navigation event may arrive after keyboard focus has already
  // entered the new panel. Let the scheduled navigation frame finish.
  assert.ok(await cutoffHelp.evaluate(async control => {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.activeElement === control;
  }), 'Refresh navigation took focus away from the inactivity help button');
  await panel(admin).getByRole('tooltip').filter({hasText:'working heartbeat'}).waitFor();
  await dismissWithEscape(admin, panel(admin).getByRole('tooltip'));
  await cutoff(admin).fill('45');
  await interval(admin).fill('3');
  const saved = await saveSite(admin,'Save intervals');
  const intervals = { cutoffSeconds: 45, refreshSeconds: 3 };
  assertFields(saved, { ...intervals, primary: custom[0] }, 'saved');
  const visible = await fetch(api+'presence',{redirect:'error',headers:{cookie:'__Host-pcp_session='+reviewer.session}}).then(r=>r.json());
  assertFields(visible, intervals, 'presence');

  phase = 'phone administrator persistence and reset';
  const compact = await pageFor(320,true);
  await expectVisibleAfter(compact.goto(host+'/settings#refresh'),cutoff(compact));
  assert.equal(await cutoff(compact).inputValue(),'45');
  assert.equal(await interval(compact).inputValue(),'3');
  await fits(compact);
  await btn(panel(compact),'Reset to defaults').tap();
  const reset = await saveSite(compact,'Save intervals');
  assertFields(reset, { cutoffSeconds: 30, refreshSeconds: 5 }, 'reset');
  await btn(compact,'Settings menu').tap();
  await expectVisibleAfter(link(compact,'Site colors').tap(),primary(compact));
  assert.deepEqual(await palette(compact),custom);
  assert.equal(await primary(compact).inputValue(),custom[0]);
  await fits(compact);
  await btn(panel(compact),'Reset to defaults').tap();
  await saveSite(compact,'Save colors');
  assert.equal(new URL(compact.url()).hash,"#site-colors");
  await expectVisibleAfter(compact.reload(),primary(compact));
  assert.deepEqual(await palette(compact),original);
  await compact.context().close();

  phase = 'administrator access';
  await expectVisibleAfter(link(admin,'Access').click(),
    heading(admin,'Global tokens'),heading(admin,'Linked identities'),heading(admin,'Service credentials'));
  await fits(admin);
  phase = 'administrator deployment policy';
  await expectVisibleAfter(link(admin,'Deployment').click(),heading(admin,'Deployment'));
  assert.equal(await panel(admin).locator('input,select,textarea').count(),0);
  await fits(admin);
  const debug = role(panel(admin),'switch','Debug mode');
  async function toggleDebug(previous, notice, diagnostic) {
    assert.equal(await debug.getAttribute('aria-checked'), previous);
    await expectVisibleAfter(debug.click(),exact(panel(admin),notice));
    await expectVisibleAfter(link(admin,'Health & diagnostics').click(),heading(admin,diagnostic));
  }
  await toggleDebug('false', 'Debug mode is on.', 'Deployment diagnostics');
  await link(admin,'Deployment').click();
  await toggleDebug('true', 'Debug mode is off.', 'Installed version');
  await panel(admin).getByText(/Debug mode is off\. Enable it/).waitFor();
  phase = 'feature homepage and signed-in server status';
  const landing = await pageFor(320,true);
  const setupCalls = [];
  landing.on('request', req => { if (req.url().startsWith(api+'setup/')) setupCalls.push(req.url()); });
  await expectVisibleAfter(landing.goto(host+'/'),role(landing.locator('header'),'heading','ContextShare'),
    role(landing,'heading','Explore the workspace'),role(landing,'link','Open taskboard'));
  await fits(landing);
  assert.deepEqual(setupCalls,[]);
  assert.equal(await role(landing,'heading','Setup status').count(),0);
  await role(landing.locator('footer'),'link','Server status').click();
  await expectVisibleAfter(landing.waitForURL('**/server-status'),role(landing,'heading','Setup status'));
  await waitForTexts(landing, 'App initialized', 'Signed in as Settings administrator.');
  assert.equal(await role(landing,'link','Open sessions').getAttribute('href'),'/dashboard');
  assert.equal(await role(landing,'heading','Deployment configuration').count(),0);
  await role(landing,'link','Health & diagnostics').click();
  await expectVisibleAfter(landing.waitForURL('**/settings#diagnostics'),
    heading(landing,'Health & diagnostics'),region(panel(landing),'Session health'),heading(landing,'Event log'));
  await fits(landing);
  await landing.context().close();
  phase = 'direct admin link, refresh after loss of administrator access';
  await admin.goto(host+'/settings#artifacts');
  await verifyStorage(admin,true);
  await sql`UPDATE users SET is_admin=false WHERE id=${uid}`;
  const revoked = await accountRequest(siteEndpoint, administrator, 'PUT',
    { revision: reset.revision + 1, primary: custom[0], secondary: custom[1] });
  assert.equal(revoked.status,403);
  const again = admin.waitForResponse(r=>r.url()===api+'artifacts/storage'&&r.ok());
  await btn(admin,'Refresh storage').click();
  const body = await (await again).json();
  assert.equal(body.attachments.host,null);
  assert.equal(body.task.host,null);
  await verifyStorage(admin,false);
  phase = 'disable Artifacts and re-enable';
  const checkbox = role(panel(admin),'checkbox','Artifacts');
  for (const enabled of [false,true]) {
    await expectResponse(admin, 'PATCH', api + 'components', 200, () => checkbox.click());
    await panel(admin).getByRole('checkbox',{name:'Artifacts',exact:true,checked:enabled}).waitFor();
    if (enabled) await verifyStorage(admin,false);
    else await assertAbsent(heading(admin,'Storage map'));
  }
  await admin.context().close();

  phase = 'read-only project assignment filters';
  await sql`UPDATE web_sessions SET auth_method='recovery' WHERE user_id=${uid}`;
  const readOnly = await pageFor(1152,true);
  await readOnly.route(api+'tasks', route => route.fulfill({json:{
    projects:[], tasks:[{id:'loose', title:'Loose task', project_ids:[], session_count:0}],
  }}));
  const session = {reason:'workspace', blocked:null, revision:'a'.repeat(64), candidates:[]};
  await readOnly.route(api+'projects/assignments', route => route.fulfill({json:{
    projects:[{id:'p', name:'Project match', key:'project'}],
    sessions:[{...session, id:'one', title:'Matched session', project_id:'p'},
      {...session, id:'two', title:'Unmatched session', project_id:null}],
  }}));
  const unassigned = region(panel(readOnly),'Unassigned tasks');
  await expectVisibleAfter(readOnly.goto(host+'/settings#projects'),role(unassigned,'link','Loose task'));
  await assertAbsent(unassigned.getByRole('checkbox'),btn(unassigned,'Assign project'),btn(unassigned,'About Unassigned tasks'));
  const sessions = region(panel(readOnly),'Unassigned sessions');
  const matched = role(sessions,'link','Matched session');
  const unmatched = role(sessions,'link','Unmatched session');
  await expectVisibleAfter(btn(panel(readOnly),'Unassigned sessions').click(),matched,unmatched);
  await assertAbsent(sessions.getByRole('checkbox'),btn(sessions,'Apply suggestions'),btn(sessions,'Assign to chosen project'),
    btn(sessions,'About Unassigned sessions'),btn(sessions,'Clear selection'));
  const filter = role(sessions,'combobox','Filter unassigned sessions');
  await expectHiddenAfter(filter.selectOption('suggested'),unmatched);
  await matched.waitFor();
  await expectVisibleAfter(filter.selectOption('review'),unmatched);
  await assertAbsent(matched);
  await readOnly.context().close();

  phase = 'phone sidebar';
  const phone = await pageFor(320);
  await phone.goto(host+'/settings#storage');
  await verifyStorage(phone,false);
  const menu = btn(phone,'Settings menu');
  await expectVisibleAfter(menu.tap(),link(phone,'Search'));
  await dismissWithEscape(phone, sidebar(phone));
  await menu.tap();
  const stats = heading(phone,'Stats settings');
  await expectVisibleAfter(link(phone,'Stats').tap(),stats);
  assert.equal(await menu.getAttribute('aria-expanded'),'false');
  await fits(phone);
  await expectVisibleAfter(phone.reload(),stats);
  await phone.context().close();

  phase = 'break-glass account';
  const recovery = await pageFor(1152,false,true);
  await expectVisibleAfter(recovery.goto(host+'/settings#notifications'),heading(recovery,'Admin token'));
  for (const item of ['Notifications','Connections','ChatGPT import','Integration credentials']) {
    assert.equal(await link(recovery,item).count(),0);
  }
  const artifacts = role(panel(recovery),'checkbox','Artifacts');
  await expectVisibleAfter(link(recovery,'Artifacts').click(),artifacts);
  await assertAbsent(heading(recovery,'Storage map'));
  assert.ok(await artifacts.isDisabled());
  await expectVisibleAfter(link(recovery,'Health & diagnostics').click(),heading(recovery,'Health & diagnostics'));
  await assertAbsent(region(panel(recovery),'Session health'));
  await recovery.context().close();
  assert.deepEqual(errors,[]);
  console.log('Verified Settings groups, five individual panels, keyboard, history, mobile menu, scopes, storage privacy, admin-only colors and live refresh settings.');
} catch (err) {
  console.error('Settings failed during '+phase+'.');
  throw err;
} finally {
  await browser.close();
  await sql`DELETE FROM users WHERE id=${uid}`;
  await sql.end({timeout:3});
}
