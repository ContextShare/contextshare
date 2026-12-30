// Run only against the disposable Jenkins app. Never read or mutate a real account.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const api = host + '/api/v1/';
const {PCP_TEST_DATABASE_URL, GIT_COMMIT, PCP_UI_SESSION, PCP_UI_CSRF, PCP_ADMIN_TOKEN} = process.env;
const target = new URL(PCP_TEST_DATABASE_URL);
assert.equal(process.env.PCP_UI_BASE,host);
assert.equal(target.protocol,'postgresql:');
assert.match(target.host,/^pcp-approval-\d+-\d+-db:5432$/);
assert.equal(target.pathname,'/pcp_test');
assert.ok(!target.hash && !target.search && GIT_COMMIT && PCP_UI_SESSION && PCP_UI_CSRF && PCP_ADMIN_TOKEN);
const health = await (await fetch(api+'health',{redirect:'error'})).json();
assert.equal(health.build.target,'jenkins-ci');
assert.equal(health.build.commit,GIT_COMMIT);
const sql = postgres(target.href,{max:1,onnotice(){}});
const browser = await chromium.launch({args:['--no-sandbox']});
const uid = 'settings-'+randomUUID();
const secret = () => randomBytes(32).toString('hex');
const session = secret(), csrf = secret();
const sha = s => createHash('sha256').update(s).digest('hex');
const errors = [];
const role = (e,r,name) => e.getByRole(r,{name,exact:true});
const btn = (e,n) => role(e,'button',n);
const sidebar = p => role(p,'navigation','Settings');
const panel = p => role(p,'region','Selected settings');
const link = (p,n) => role(sidebar(p),'link',n);
let phase = 'setup';
async function pageFor(width,admin=false,recovery=false) {
  const context = await browser.newContext({viewport:{width,height:810},hasTouch:width===320,isMobile:width===320});
  if (!recovery) {
    const cookie = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
    await context.addCookies([
      {...cookie,name:'__Host-pcp_session',value:admin?session:PCP_UI_SESSION,httpOnly:true},
      {...cookie,name:'__Host-pcp_csrf',value:admin?csrf:PCP_UI_CSRF},
    ]);
  } else {
    await context.addInitScript(token=>localStorage.setItem('ui_token',token),PCP_ADMIN_TOKEN);
  }
  const page = await context.newPage();
  page.on('pageerror',()=>errors.push('client exception'));
  page.setDefaultTimeout(12000);
  return page;
}
async function fits(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Horizontal overflow');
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
  const put = p.waitForResponse(r=>r.url()===siteEndpoint && r.request().method()==='PUT');
  await btn(panel(p),button).click();
  const result = await put;
  assert.equal(result.status(),200);
  await panel(p).getByText(button==='Save colors'?'Site colors saved.':'Refresh settings saved.',{exact:true}).waitFor();
  return (await result.json()).settings;
}

async function verifyStorage(page,admin) {
  const settings = panel(page);
  await role(settings,'heading','Storage map').waitFor();
  for (const [name,path] of [['Task storage','/app/task-assets'],['Attachment storage','/app/blobs']]) {
    const group = role(settings,'region',name);
    await group.getByText('Mounted',{exact:true}).waitFor();
    await group.getByText(path,{exact:true}).waitFor();
    for (const text of ['Shared filesystem','Configured host directory']) {
      assert.equal(await group.getByText(text,{exact:true}).count(),admin?1:0);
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
  await sql`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
    VALUES (${sha(session)},${uid},${sha(csrf)},now()+interval '15 minutes')`;
  phase = 'desktop general';
  const page = await pageFor(1024);
  const reads = [];
  page.on('request',req=>{ if(req.url().startsWith(api)) reads.push(req.url().slice(api.length)); });
  await page.goto(host+'/settings');
  await role(panel(page),'heading','General').waitFor();
  for (const label of ['Application Settings','Component Settings','Developer Settings']) {
    await sidebar(page).getByText(label,{exact:true}).waitFor();
  }
  assert.equal(await sidebar(page).locator('a[aria-current="page"]').count(),1);
  await btn(panel(page),'Re-enable move-task warning').click();
  await page.getByText('Move-task warning re-enabled.',{exact:true}).waitFor();
  assert.ok(!reads.some(path=>/^(?:events|diagnostics|artifacts\/storage|plugin-instances|search\/status|notifications\/providers)/.test(path)));
  await link(page,'Overview').focus();
  await page.keyboard.press('Enter');
  await role(panel(page),'region','Components').waitFor();
  await role(panel(page),'checkbox','Stats').waitFor();
  assert.equal(await panel(page).getByRole('checkbox').count(),5);
  for (const [label,key] of entries) {
    phase = label + ' component';
    assert.equal(await link(page,label).getAttribute('href'),'#'+key);
    await link(page,label).click();
    await role(panel(page),'heading',label+' settings').waitFor();
    await role(panel(page),'checkbox',label).waitFor();
    assert.equal(await panel(page).getByRole('checkbox').count(),1);
    assert.equal(await link(page,label).getAttribute('aria-current'),'page');
    assert.equal(new URL(page.url()).hash,'#'+key);
    if (key==='artifacts') await verifyStorage(page,false);
    else assert.equal(await role(page,'heading','Storage map').count(),0);
    if (key==='search') assert.equal(await role(panel(page),'link','Check index health').getAttribute('href'),'#diagnostics');
    assert.equal(await role(panel(page),'region','OpenSearch').count(),0);
    await fits(page);
  }
  phase = 'history and account panels';
  await page.goBack();
  await verifyStorage(page,false);
  await page.goForward();
  await role(panel(page),'heading','Conditional Rules settings').waitFor();
  await link(page,'Approvals').click();
  await role(panel(page),'link','Choose notification events').click();
  await role(panel(page),'heading','Notifications').waitFor();
  await link(page,'Connections').click();
  await page.waitForURL('**/settings#installed-plugins');
  await role(panel(page),'heading','Connections').waitFor();
  assert.equal(await page.locator('#installed-plugins').count(),1);
  assert.equal(await link(page,'Session launch').count(),0);
  await link(page,'Integration credentials').click();
  await btn(panel(page),'Manage scoped tokens').click();
  const dialog = role(page,'dialog','Token manager');
  await dialog.waitFor();
  assert.equal(await btn(dialog,'Global (full access)').count(),0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.ok(!reads.includes('search/status'));
  await link(page,'Health & diagnostics').click();
  await role(panel(page),'heading','Health & diagnostics').waitFor();
  await role(panel(page),'heading','Installed version').waitFor();
  await role(panel(page),'region','Session health').waitFor();
  await role(panel(page),'region','OpenSearch').waitFor();
  await role(panel(page),'heading','Event log').waitFor();
  assert.equal(await role(panel(page),'heading','Deployment diagnostics').count(),0);
  phase = 'member admin route denial';
  await page.goto(host+'/settings#site-colors');
  await role(panel(page),'heading','General').waitFor();
  assert.equal(await sidebar(page).getByText('Admin Settings',{exact:true}).count(),0);
  for (const [name] of adminEntries) assert.equal(await link(page,name).count(),0);
  assert.ok(!reads.includes('admin/settings'));
  for (const method of ['GET','PUT']) {
    const res = await fetch(siteEndpoint,{method,redirect:'error',headers:{
      cookie:'__Host-pcp_session='+PCP_UI_SESSION,'X-PCP-CSRF':PCP_UI_CSRF,'Content-Type':'application/json'},
      body:method==='PUT'?JSON.stringify({revision:0,primary:'#123456',secondary:'#abcdef'}):undefined});
    assert.equal(res.status,403);
  }

  phase = 'desktop administrator group and color preview';
  const admin = await pageFor(1280,true);
  await admin.goto(host+'/settings#site-colors');
  await primary(admin).waitFor();
  assert.equal(await sidebar(admin).locator('p').last().innerText(),'Admin Settings');
  for (const [name,key] of adminEntries) assert.equal(await link(admin,name).getAttribute('href'),'#'+key);
  const original = await palette(admin);
  const custom = ['#005533','#993311'];
  await primary(admin).fill(custom[0]);
  await secondary(admin).fill(custom[1]);
  assert.deepEqual(await palette(admin),original);
  assert.equal(await panel(admin).getByLabel('Pick primary color',{exact:true}).inputValue(),custom[0]);
  await saveSite(admin,'Save colors');
  await admin.reload();
  await primary(admin).waitFor();
  assert.deepEqual(await palette(admin),custom);
  assert.equal(await secondary(admin).inputValue(),custom[1]);
  await page.reload();
  await role(panel(page),'heading','General').waitFor();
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
  await admin.keyboard.press('Escape');
  await panel(admin).getByRole('tooltip').waitFor({state:'hidden'});
  await cutoff(admin).fill('45');
  await interval(admin).fill('3');
  const saved = await saveSite(admin,'Save intervals');
  assert.equal(saved.cutoffSeconds,45);
  assert.equal(saved.refreshSeconds,3);
  assert.equal(saved.primary,custom[0]);
  const visible = await fetch(api+'presence',{headers:{cookie:'__Host-pcp_session='+PCP_UI_SESSION}}).then(r=>r.json());
  assert.equal(visible.cutoffSeconds,45);
  assert.equal(visible.refreshSeconds,3);

  phase = 'phone administrator persistence and reset';
  const compact = await pageFor(320,true);
  await compact.goto(host+'/settings#refresh');
  await cutoff(compact).waitFor();
  assert.equal(await cutoff(compact).inputValue(),'45');
  assert.equal(await interval(compact).inputValue(),'3');
  await fits(compact);
  await btn(panel(compact),'Reset to defaults').tap();
  const reset = await saveSite(compact,'Save intervals');
  assert.equal(reset.cutoffSeconds,30);
  assert.equal(reset.refreshSeconds,5);
  await btn(compact,'Settings menu').tap();
  await link(compact,'Site colors').tap();
  await primary(compact).waitFor();
  assert.deepEqual(await palette(compact),custom);
  assert.equal(await primary(compact).inputValue(),custom[0]);
  await fits(compact);
  await btn(panel(compact),'Reset to defaults').tap();
  await saveSite(compact,'Save colors');
  assert.equal(new URL(compact.url()).hash,"#site-colors");
  await compact.reload();
  await primary(compact).waitFor();
  assert.deepEqual(await palette(compact),original);
  await compact.context().close();

  phase = 'administrator access';
  await link(admin,'Access').click();
  for (const name of ['Global tokens','Linked identities','Service credentials']) {
    await role(panel(admin),'heading',name).waitFor();
  }
  await fits(admin);
  phase = 'administrator deployment policy';
  await link(admin,'Deployment').click();
  await role(panel(admin),'heading','Deployment').waitFor();
  assert.equal(await panel(admin).locator('input,select,textarea').count(),0);
  await fits(admin);
  const debug = role(panel(admin),'switch','Debug mode');
  assert.equal(await debug.getAttribute('aria-checked'),'false');
  await debug.click();
  await panel(admin).getByText('Debug mode is on.',{exact:true}).waitFor();
  await link(admin,'Health & diagnostics').click();
  await role(panel(admin),'heading','Deployment diagnostics').waitFor();
  await link(admin,'Deployment').click();
  assert.equal(await debug.getAttribute('aria-checked'),'true');
  await debug.click();
  await panel(admin).getByText('Debug mode is off.',{exact:true}).waitFor();
  await link(admin,'Health & diagnostics').click();
  await role(panel(admin),'heading','Installed version').waitFor();
  await panel(admin).getByText(/Debug mode is off\. Enable it/).waitFor();
  phase = 'feature homepage and signed-in server status';
  const landing = await pageFor(320,true);
  const setupCalls = [];
  landing.on('request', req => { if (req.url().startsWith(api+'setup/')) setupCalls.push(req.url()); });
  await landing.goto(host+'/');
  await role(landing.locator('header'),'heading','ContextShare').waitFor();
  await role(landing,'heading','Explore the workspace').waitFor();
  await role(landing,'link','Open taskboard').waitFor();
  await fits(landing);
  assert.deepEqual(setupCalls,[]);
  assert.equal(await role(landing,'heading','Setup status').count(),0);
  await role(landing.locator('footer'),'link','Server status').click();
  await landing.waitForURL('**/server-status');
  await role(landing,'heading','Setup status').waitFor();
  await landing.getByText('App initialized',{exact:true}).waitFor();
  await landing.getByText('Signed in as Settings administrator.',{exact:true}).waitFor();
  assert.equal(await role(landing,'link','Open sessions').getAttribute('href'),'/dashboard');
  assert.equal(await role(landing,'heading','Deployment configuration').count(),0);
  await role(landing,'link','Health & diagnostics').click();
  await landing.waitForURL('**/settings#diagnostics');
  await role(panel(landing),'heading','Health & diagnostics').waitFor();
  await role(panel(landing),'region','Session health').waitFor();
  await role(panel(landing),'heading','Event log').waitFor();
  await fits(landing);
  await landing.context().close();
  phase = 'direct admin link, refresh after loss of administrator access';
  await admin.goto(host+'/settings#artifacts');
  await verifyStorage(admin,true);
  await sql`UPDATE users SET is_admin=false WHERE id=${uid}`;
  const revoked = await fetch(siteEndpoint,{method:'PUT',redirect:'error',headers:{
    cookie:'__Host-pcp_session='+session,'X-PCP-CSRF':csrf,'Content-Type':'application/json'},
    body:JSON.stringify({revision:reset.revision+1,primary:custom[0],secondary:custom[1]})});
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
    const result = admin.waitForResponse(r=>r.url()===api+'components'&&r.request().method()==='PATCH');
    await checkbox.click();
    assert.equal((await result).status(),200);
    await panel(admin).getByRole('checkbox',{name:'Artifacts',exact:true,checked:enabled}).waitFor();
    if (enabled) await verifyStorage(admin,false);
    else assert.equal(await role(panel(admin),'heading','Storage map').count(),0);
  }
  await admin.context().close();

  phase = 'phone sidebar';
  const phone = await pageFor(320);
  await phone.goto(host+'/settings#storage');
  await verifyStorage(phone,false);
  const menu = btn(phone,'Settings menu');
  await menu.tap();
  await link(phone,'Search').waitFor();
  await phone.keyboard.press('Escape');
  await sidebar(phone).waitFor({state:'hidden'});
  await menu.tap();
  await link(phone,'Stats').tap();
  await role(panel(phone),'heading','Stats settings').waitFor();
  assert.equal(await menu.getAttribute('aria-expanded'),'false');
  await fits(phone);
  await phone.reload();
  await role(panel(phone),'heading','Stats settings').waitFor();
  await phone.context().close();

  phase = 'recovery account';
  const recovery = await pageFor(1152,false,true);
  await recovery.goto(host+'/settings#notifications');
  await role(panel(recovery),'heading','Admin token').waitFor();
  for (const item of ['Notifications','Connections','ChatGPT import','Integration credentials']) {
    assert.equal(await link(recovery,item).count(),0);
  }
  await link(recovery,'Artifacts').click();
  await role(panel(recovery),'checkbox','Artifacts').waitFor();
  assert.equal(await role(panel(recovery),'heading','Storage map').count(),0);
  assert.ok(await role(panel(recovery),'checkbox','Artifacts').isDisabled());
  await link(recovery,'Health & diagnostics').click();
  await role(panel(recovery),'heading','Health & diagnostics').waitFor();
  assert.equal(await role(panel(recovery),'region','Session health').count(),0);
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
