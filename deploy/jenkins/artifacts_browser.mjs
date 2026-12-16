import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const {
  PCP_TEST_DATABASE_URL, PCP_UI_SESSION, PCP_UI_CSRF, PCP_PHONE_SESSION, PCP_PHONE_CSRF,
  PCP_OTHER_SESSION, PCP_TEST_BLOB_HASH: hash, PCP_TEST_BLOB_BYTES: size, GIT_COMMIT,
} = process.env;
const url = new URL(PCP_TEST_DATABASE_URL);
assert.equal(process.env.PCP_UI_BASE, host);
assert.match(url.host, /^pcp-approval-\d+-\d+-db:5432$/);
assert.equal(url.protocol, 'postgresql:');
assert.equal(url.username, 'postgres');
assert.equal(url.pathname, '/pcp_test');
assert.ok(!url.search && !url.hash && GIT_COMMIT && PCP_UI_SESSION && PCP_UI_CSRF &&
  PCP_PHONE_SESSION && PCP_PHONE_CSRF && PCP_OTHER_SESSION);
assert.match(hash, /^[0-9a-f]{64}$/);
assert.ok(Number(size)>0 && Number(size)<1024);
const api = host + '/api/v1/';
const health = await (await fetch(api+'health', {redirect: 'error'})).json();
assert.equal(health.build.target, 'jenkins-ci');
assert.equal(health.build.commit, GIT_COMMIT);

const sql = postgres(url.toString(), {max: 1});
const sid = 'ses_' + randomUUID(), mid = 'msg_' + randomUUID();
const title = 'Files for release review';
const role = (page, kind, name) => page.getByRole(kind, {name, exact: true});
const click = (page, label) => role(page, 'button', label).click();
const errors = [];
let stage = 'synthetic file references';
let browser;

async function request(path, token, status) {
  const response = await fetch(api + path, {redirect:'error', signal: AbortSignal.timeout(10000),
    headers: token ? {cookie:'__Host-pcp_session='+token} : {}});
  assert.equal(response.status, status);
  if (path.startsWith('artifacts')) assert.equal(response.headers.get('cache-control'), 'private, no-store');
  return response;
}

async function check(phone) {
  stage = phone ? 'phone' : 'desktop';
  const context = await browser.newContext(phone
    ? {viewport:{width:320, height:740}, hasTouch:true, isMobile:true}
    : {viewport:{width:1360, height:860}});
  const cookie = {url:'https://127.0.0.1:3000/', secure:true, sameSite:'Lax'};
  await context.addCookies([
    {...cookie, name:'__Host-pcp_session', value:phone ? PCP_PHONE_SESSION : PCP_UI_SESSION, httpOnly:true},
    {...cookie, name:'__Host-pcp_csrf', value:phone ? PCP_PHONE_CSRF : PCP_UI_CSRF},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', () => errors.push('browser exception'));
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1);
  await page.goto(host + '/artifacts');
  await role(page,'heading','Artifacts').waitFor();
  const map = role(page,'region','Attachment storage');
  await map.getByText('Mounted', {exact:true}).waitFor();
  await map.getByText('Storage map', {exact:true}).click();
  await map.getByText('Container directory',{exact:true}).waitFor();
  assert.equal(await map.getByText('Configured host directory').count(),0);
  assert.ok(await fits(), 'Storage map exceeds viewport');
  const folders = role(page,'navigation','Session folders');
  await folders.getByRole('button',{name:/Files for release review/}).click();
  await click(page, 'Next files');
  const files = role(page,'table','Files');
  await files.getByRole('button',{name:/pixel-01.png/}).waitFor();
  await click(page,'Previous files');
  await files.getByRole('button',{name:/pixel-21.png/}).waitFor();
  await page.getByLabel('Sort files').selectOption('name');
  await files.getByRole('button',{name:/pixel-01.png/}).waitFor();
  const search = page.getByLabel('Find a file or session');
  await search.fill('PIXEL-03');
  await click(page,'Search files');
  await role(page,'navigation','Current folder').getByText('1 file',{exact:true}).waitFor();
  assert.equal(await files.getByRole('button').count(),1);
  await files.getByRole('button',{name:/pixel-03.png/}).click();
  const pane = role(page,'region','File details');
  await role(pane,'img','pixel-03.png').waitFor();
  await page.waitForFunction(() => document.querySelector('img[alt="pixel-03.png"]')?.naturalWidth===1);
  assert.equal(await role(pane,'link','Open session').getAttribute('href'),'/dashboard?session='+sid);
  assert.ok((await pane.innerText()).includes(hash.slice(0,2)+'/'+hash));
  assert.ok(await fits(), 'File details exceed viewport');
  const [download] = await Promise.all([page.waitForEvent('download'),role(pane,'link','Download').click()]);
  const stream = await download.createReadStream();
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk);
  assert.equal(digest.digest('hex'),hash);
  await click(page,'Close file details');
  await pane.waitFor({state:'hidden'});
  await click(page,'Clear filter');
  await role(page,'navigation','Current folder').getByText('21 files',{exact:true}).waitFor();
  await context.close();
}

try {
  await sql`INSERT INTO sessions(id,title,owner_user_id) VALUES (${sid},${title},'reviewer')`;
  await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
    VALUES (${mid},${sid},1,'user','Private file context fixture',now())`;
  await sql`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename,created_at)
    SELECT ${sid}||'-'||i, ${sid}, ${mid}, 'pixel:'||i, ${hash}, ${hash}, ${Number(size)}, 'image/png',
      'pixel-'||lpad(i::text,2,'0')||'.png', now()- (22-i)*interval '1 minute' FROM generate_series(1,21) g(i)`;
  stage = 'server authorization and mount';
  await request('artifacts', null, 401);
  const scoped = 'artifacts?session=' + sid;
  const listing = await (await request(scoped, PCP_UI_SESSION, 200)).json();
  assert.equal(listing.storage.container, '/app/blobs');
  assert.equal(listing.storage.host, null);
  assert.equal(listing.storage.mounted, true);
  assert.equal(listing.total,21);
  assert.equal(listing.files.length,20);
  assert.ok(!JSON.stringify(listing).includes('Private file context fixture'));
  const other = await (await request(scoped, PCP_OTHER_SESSION, 200)).json();
  assert.equal(other.total,0);
  assert.ok(!JSON.stringify(other).includes(sid));
  await request('attachments/'+listing.files[0].id+'/content',PCP_OTHER_SESSION,403);
  browser = await chromium.launch({args:['--no-sandbox']});
  await check(false);
  await check(true);
  assert.deepEqual(errors,[]);
  console.log('Verified Artifacts mount, account isolation, folder pages, preview and download checksum on desktop and phone.');
} catch (error) {
  console.error('Artifacts check failed during ' + stage);
  throw error;
} finally {
  await browser?.close();
  try {
    await sql.begin(async tx => {
      await tx`DELETE FROM attachments WHERE session_id=${sid} AND message_id=${mid}`;
      await tx`DELETE FROM messages WHERE session_id=${sid} AND id=${mid}`;
      await tx`DELETE FROM sessions WHERE id=${sid} AND owner_user_id='reviewer'`;
    });
  } finally { await sql.end(); }
}
