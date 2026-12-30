import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { host, fixtureDatabase, signedPage, reviewerIdentity, fitsScreen, primaryNav, role, help } from './browser_fixture.mjs';

const {
  PCP_UI_SESSION, PCP_UI_CSRF, PCP_PHONE_SESSION, PCP_PHONE_CSRF,
  PCP_OTHER_SESSION, PCP_TEST_BLOB_HASH: hash, PCP_TEST_BLOB_BYTES: size,
} = process.env;
assert.ok(PCP_UI_SESSION && PCP_UI_CSRF && PCP_PHONE_SESSION && PCP_PHONE_CSRF && PCP_OTHER_SESSION);
assert.match(hash, /^[0-9a-f]{64}$/);
assert.ok(Number(size)>0 && Number(size)<1024);
const api = host + '/api/v1/';
const { sql } = await fixtureDatabase({ connectTimeout: null, notices: true });
const sid = 'ses_' + randomUUID(), mid = 'msg_' + randomUUID();
const title = 'Files for release review';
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

const task = 'tsk_' + randomUUID();
const taskTitle = 'Private release ' + randomUUID();
const taskPath = 'artifacts/tasks/' + task;

async function verifyDownload(page, link, expected) {
  const [download] = await Promise.all([page.waitForEvent('download'),link.click()]);
  const digest = createHash('sha256');
  for await (const part of await download.createReadStream()) digest.update(part);
  assert.equal(digest.digest('hex'),expected);
}

async function taskFiles(page, phone) {
  stage = phone ? 'private task folders on phone' : 'private task folders on desktop';
  const token = phone ? PCP_PHONE_SESSION : PCP_UI_SESSION;
  const marker = 'typed-' + randomUUID();
  const text = marker + '\nA private handoff · 雪';
  const name = phone ? 'phone.txt' : 'desktop.md';
  const view = role(page,'region','Private task files');
  const interaction = phone ? 'tap' : 'focus';
  await help(page, role(view,'button','About private task files'), ['Only you can read', 'until you save'], interaction);
  let writes = 0;
  const leaks = [];
  const observe = request => {
    const write = ['POST','PATCH'].includes(request.method()) && request.url().startsWith(api + taskPath);
    if (write) writes++;
    if ((!write && (request.url().includes(marker) || request.postData()?.includes(marker))) ||
      request.url().startsWith(api+'search/')) leaks.push('unexpected request');
  };
  page.on('request',observe);
  await view.getByLabel('Find a task folder').fill(taskTitle);
  await click(view,'Search tasks');
  await click(view,'Open task '+taskTitle);
  await role(view,'heading',taskTitle).waitFor();
  assert.equal(await page.locator('input[type=file]').count(),0);
  await fitsScreen(page, 1, 'Task folder exceeds viewport');
  const media = role(view,'region','Task attachments');
  await click(media,'Next task attachments');
  await verifyDownload(page,role(media,'link','Download attachment pixel-01.png'),hash);
  await click(media,'Previous task attachments');
  await role(media,'link','Download attachment pixel-21.png').waitFor();
  await request(taskPath+'/attachments/'+sid+'-21',PCP_OTHER_SESSION,404);

  stage = 'explicit private UTF-8 save';
  await click(view,'New file');
  const editor = role(view,'region','Task file editor');
  const filename = editor.getByLabel('Filename',{exact:true});
  const contents = editor.getByLabel('File contents',{exact:true});
  await help(page, role(editor,'button','About document imports'), ['UTF-8', '64 KiB'], interaction);
  stage = 'import selected UTF-8 documentation as a local draft';
  async function selectDocument(name, buffer) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),click(editor,'Import document')]);
    await chooser.setFiles({name,buffer,mimeType:'text/plain'});
  }
  await selectDocument('large.md',Buffer.alloc(65537,65));
  await editor.getByRole('alert').filter({hasText:'up to 64 KiB'}).waitFor();
  await selectDocument('binary.md',Buffer.from([0xff,0xfe]));
  await editor.getByRole('alert').filter({hasText:'readable UTF-8'}).waitFor();
  await selectDocument('control.md',Buffer.from('a\0b'));
  await editor.getByRole('alert').filter({hasText:'readable UTF-8'}).waitFor();
  assert.equal(await contents.inputValue(),'');
  await selectDocument(name,Buffer.from(text));
  await editor.getByText('Unsaved changes',{exact:true}).waitFor();
  assert.equal(await contents.inputValue(),text);
  assert.equal(await filename.inputValue(),name);
  assert.ok(await role(editor,'button','Import document').isDisabled());
  await filename.fill('../escape.txt');
  await editor.locator('#asset-name-help').waitFor();
  assert.equal(await role(editor,'button','Save file').isDisabled(),true);
  await filename.fill(name);
  await fitsScreen(page, 1, 'Editor exceeds viewport');
  const find = role(primaryNav(page), 'combobox', 'Find on page');
  await find.fill(marker);
  await page.waitForTimeout(600);
  await find.press('Escape');
  assert.equal(writes,0);
  assert.deepEqual(leaks,[]);
  await click(editor,'Save file');
  await view.getByText('Saved '+name+' · Version 1',{exact:true}).waitFor();
  assert.equal(writes,1);
  assert.ok(await page.evaluate(term =>
    ![localStorage,sessionStorage].some(storage => JSON.stringify(storage).includes(term)),marker));
  const folder = await (await request(taskPath,token,200)).json();
  const file = folder.files.find(f=>f.name===name);
  assert.equal(file?.version,1);
  assert.equal(file?.size,Buffer.byteLength(text));
  assert.ok(!JSON.stringify(folder).includes(marker));
  await request(taskPath+'/'+file.id,PCP_OTHER_SESSION,404);
  await verifyDownload(page,role(view,'link','Download '+name),createHash('sha256').update(text).digest('hex'));

  stage = 'hide a task after its last visible attachment disappears';
  await sql`UPDATE sessions SET archived=true WHERE id=${sid}`;
  try {
    await click(view,'All tasks');
    await view.getByText('No matching tasks with attachments.',{exact:true}).waitFor();
    assert.equal(await role(view,'button','Open task '+taskTitle).count(),0);
    const direct = await (await request(taskPath,token,200)).json();
    assert.equal(direct.task.attachment_count,0);
    assert.ok(direct.files.some(f=>f.id===file.id));
  } finally {
    await sql`UPDATE sessions SET archived=false WHERE id=${sid}`;
  }
  await click(view,'Refresh task files');
  await role(view,'button','Open task '+taskTitle).waitFor();

  stage = 'private task file preview from a search result';
  await page.goto(host+'/artifacts?task_id='+task+'&file_id='+file.id);
  const preview = role(view,'article','Task file preview');
  await preview.waitFor();
  assert.equal(await preview.locator('pre').textContent(),text);
  assert.equal(await editor.count(),0);
  assert.equal(writes,1);
  await click(preview,'Open task folder');
  await role(view,'button','Open file '+name).waitFor();
  stage = 'reopen and versioned edit';
  await page.reload();
  await click(view,'Open file '+name);
  await contents.waitFor();
  assert.equal(await contents.inputValue(),text);
  await contents.fill(text+'\nRevised');
  await click(editor,'Save file');
  await view.getByText('Saved '+name+' · Version 2',{exact:true}).waitFor();
  assert.equal(writes,2);
  if (!phone) {
    stage = 'concurrent saves retain the draft and the newer version';
    await click(view,'Open file '+name);
    await contents.fill(text+'\nMy draft');
    const alternate = await fetch(api+taskPath+'/'+file.id,{method:'PATCH',redirect:'error',
      headers:{cookie:'__Host-pcp_session='+PCP_PHONE_SESSION,'X-PCP-CSRF':PCP_PHONE_CSRF,'Content-Type':'application/json'},
      body:JSON.stringify({version:2,content:'Other tab'})});
    assert.equal(alternate.status,200);
    await click(editor,'Save file');
    await editor.getByRole('alert').filter({hasText:'newer version'}).waitFor();
    assert.equal(await contents.inputValue(),text+'\nMy draft');
    await click(editor,'Save as new file');
    await filename.fill('draft.txt');
    await click(editor,'Save file');
    await view.getByText('Saved draft.txt · Version 1',{exact:true}).waitFor();
    const current = await (await request(taskPath+'/'+file.id,token,200)).json();
    assert.equal(current.content,'Other tab');
    assert.equal(current.file.version,3);

    stage = 'reload a newer version, edit and save against the updated folder';
    await click(view,'Open file '+name);
    await contents.fill('Draft to discard');
    const newer = await fetch(api+taskPath+'/'+file.id,{method:'PATCH',redirect:'error',
      headers:{cookie:'__Host-pcp_session='+PCP_PHONE_SESSION,'X-PCP-CSRF':PCP_PHONE_CSRF,'Content-Type':'application/json'},
      body:JSON.stringify({version:3,content:'Latest saved text'})});
    assert.equal(newer.status,200);
    await click(editor,'Save file');
    await editor.getByRole('alert').filter({hasText:'newer version'}).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await click(editor,'Reload saved version');
    await editor.getByText('Version 4 · Saved',{exact:true}).waitFor();
    assert.equal(await contents.inputValue(),'Latest saved text');
    assert.equal(await editor.getByRole('alert').count(),0);
    await contents.fill('Edited after reload');
    await click(editor,'Save file');
    await view.getByText('Saved '+name+' · Version 5',{exact:true}).waitFor();
    const updated = await (await request(taskPath+'/'+file.id,token,200)).json();
    assert.equal(updated.file.version,5);
    assert.equal(updated.content,'Edited after reload');
  }
  stage = 'review document history, edit a copy and restore the original';
  const filePath = taskPath+'/'+file.id;
  const head = phone ? 2 : 5;
  const initial = writes;
  const before = await (await request(filePath+'?history=1',token,200)).json();
  assert.equal(before.current_version,head);
  assert.equal(before.items.length,head);
  assert.ok(!JSON.stringify(before).includes(marker));
  await request(filePath+'?history=1',PCP_OTHER_SESSION,404);
  await request(filePath+'?version=1',PCP_OTHER_SESSION,404);
  const history = role(page,'dialog','Document history');
  const trigger = 'Document history for '+name;
  const version = number => history.getByLabel('Version '+number+' contents',{exact:true});
  const first = async (scope,latest) => {
    await click(scope,trigger);
    await version(latest).waitFor();
    for (let number=latest-1; number>0; number--) {
      await click(history,'Older version');
      await version(number).waitFor();
    }
  };
  await first(view,head);
  await click(history,'Newer version');
  await version(2).waitFor();
  await click(history,'Cancel');
  await history.waitFor({state:'hidden'});
  assert.equal(writes,initial);
  await click(view,'Open file '+name);
  await first(editor,head);
  const original = version(1);
  assert.equal(await original.textContent(),text);
  await fitsScreen(page, 1, 'Document history exceeds viewport');
  await click(history,'Apply version 1');
  await click(history,'Keep reviewing');
  assert.equal(writes,initial);
  await click(history,'Edit version 1');
  await history.waitFor({state:'hidden'});
  assert.equal(await contents.inputValue(),text);
  assert.ok(await role(editor,'button',trigger).isDisabled());
  assert.equal(writes,initial);
  await contents.fill(text+'\nReviewed');
  await click(editor,'Save file');
  await view.getByText('Saved '+name+' · Version '+(head+1),{exact:true}).waitFor();
  await first(view,head+1);
  await click(history,'Apply version 1');
  assert.equal(writes,initial+1);
  await click(history,'Confirm apply');
  await history.waitFor({state:'hidden'});
  await view.getByText('Saved '+name+' · Version '+(head+2),{exact:true}).waitFor();
  assert.equal(writes,initial+2);
  const restored = await (await request(filePath,token,200)).json();
  assert.equal(restored.file.version,head+2);
  assert.equal(restored.content,text);
  const prior = await (await request(filePath+'?version='+(head+1),token,200)).json();
  assert.equal(prior.content,text+'\nReviewed');
  const pin = await (await request(filePath+'?version=1&sha256='+restored.file.sha256,token,200)).json();
  assert.equal(pin.file.version,1);
  assert.equal(pin.content,text);
  assert.deepEqual(leaks,[]);
  page.off('request',observe);
  stage = 'revoke private task access';
  await sql`UPDATE tasks SET owner_user_id='other' WHERE id=${task} AND owner_user_id='reviewer'`;
  try {
    await click(view,'Refresh task files');
    await view.getByRole('alert').filter({hasText:'unavailable'}).waitFor();
    assert.ok(!(await view.innerText()).includes(taskTitle));
    assert.equal(await role(view,'button','Open file '+name).count(),0);
    await request(taskPath+'/'+file.id,token,404);
    await request(taskPath+'/'+file.id,PCP_OTHER_SESSION,404);
    await request(taskPath+'/attachments/'+sid+'-21',PCP_OTHER_SESSION,404);
  } finally {
    await sql`UPDATE tasks SET owner_user_id='reviewer' WHERE id=${task} AND owner_user_id='other'`;
  }
  await click(page,'Attachments');
}

async function checkFolderChanges(page) {
  stage = 'selection across independent folder pages';
  const older = Array.from({length:12}, () => 'ses_' + randomUUID());
  const renamed = 'Renamed ' + randomUUID();
  await sql.begin(async tx => {
    await tx`INSERT INTO sessions(id,title,owner_user_id)
      SELECT id,'Older folder','reviewer' FROM unnest(${tx.array(older)}::text[]) AS f(id)`;
    await tx`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'msg_'||id,id,1,'user','Folder fixture',now() FROM sessions WHERE id=ANY(${tx.array(older)}::text[])`;
    await tx`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename,created_at)
      SELECT 'att_'||id,id,'msg_'||id,'pixel:'||id,${hash},${hash},${Number(size)},'image/png','older.png',now()-interval '1 day'
      FROM sessions WHERE id=ANY(${tx.array(older)}::text[])`;
  });
  try {
    const folders = role(page,'navigation','Session folders');
    const current = role(page,'navigation','Current folder');
    await click(page,'Refresh files');
    await click(folders,'Next session folders');
    await current.getByText(title,{exact:true}).waitFor();
    assert.equal(await folders.getByText(title,{exact:true}).count(),0);
    await page.getByLabel('Find a file or session').fill('no-such-file');
    await click(page,'Search files');
    await current.getByText('0 files',{exact:true}).waitFor();
    stage = 'renamed off-page folder with no matching files';
    await sql`UPDATE sessions SET title=${renamed} WHERE id=${sid} AND owner_user_id='reviewer'`;
    await click(page,'Refresh files');
    await current.getByText(renamed,{exact:true}).waitFor();
    assert.equal(await current.getByText(title,{exact:true}).count(),0);
    await click(page,'Clear filter');
    await current.getByText('21 files',{exact:true}).waitFor();
    stage = 'withdrawn attachment access';
    await sql`UPDATE sessions SET owner_user_id='other' WHERE id=${sid} AND owner_user_id='reviewer'`;
    await click(page,'Refresh files');
    await current.getByText('Folder unavailable',{exact:true}).waitFor();
    assert.equal(await page.getByText(renamed,{exact:true}).count(),0);
    assert.equal(await role(page,'table','Files').count(),0);
    await request('sessions/'+sid+'/attachments',PCP_UI_SESSION,403);
    await request('attachments/'+sid+'-3/content',PCP_UI_SESSION,403);
    await folders.getByRole('button',{name:/^All attachments/}).click();
    await role(page,'table','Files').getByRole('button',{name:/older.png/}).first().waitFor();
  } finally {
    await sql.begin(async tx => {
      await tx`UPDATE sessions SET owner_user_id='reviewer',title=${title} WHERE id=${sid}`;
      await tx`DELETE FROM attachments WHERE session_id=ANY(${tx.array(older)}::text[])`;
      await tx`DELETE FROM messages WHERE session_id=ANY(${tx.array(older)}::text[])`;
      await tx`DELETE FROM sessions WHERE id=ANY(${tx.array(older)}::text[]) AND owner_user_id='reviewer'`;
    });
  }
}

async function check(phone) {
  stage = phone ? 'phone' : 'desktop';
  const page = await signedPage(browser, errors, reviewerIdentity(phone), {
    mobile: phone, width: phone ? 320 : 1360, height: phone ? 740 : 860, failure: 'browser exception',
  });
  let storageReads = 0;
  page.on('request', req => { if (req.url() === api + 'artifacts/storage') storageReads++; });
  await page.goto(host + '/artifacts');
  await role(page,'heading','Artifacts').waitFor();
  await taskFiles(page,phone);
  assert.equal(await page.getByText(/Configured host directory|Container directory|Shared filesystem|Storage map/).count(),0);
  assert.equal(await page.getByRole('region',{name:/^(Task|Attachment) storage$/}).count(),0);
  const folders = role(page,'navigation','Session folders');
  await folders.getByRole('button',{name:/Files for release review/}).click();
  await click(page, 'Next files');
  const files = role(page,'table','Files');
  await files.getByRole('button',{name:/pixel-01.png/}).waitFor();
  await files.getByRole('rowheader',{name:/pixel-01.png/}).waitFor();
  await click(page,'Previous files');
  await files.getByRole('button',{name:/pixel-21.png/}).waitFor();
  const sorted = files.locator('th[aria-sort]');
  assert.equal(await sorted.getAttribute('aria-label'), 'Added');
  assert.equal(await sorted.getAttribute('aria-sort'), 'descending');
  await page.getByLabel('Sort files').selectOption('name');
  await files.getByRole('button',{name:/pixel-01.png/}).waitFor();
  assert.equal(await sorted.getAttribute('aria-label'), 'Name');
  assert.equal(await sorted.getAttribute('aria-sort'), 'ascending');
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
  assert.ok((await pane.innerText()).includes(hash));
  assert.ok(!(await pane.innerText()).includes(hash.slice(0,2)+'/'+hash));
  assert.equal(storageReads,0);
  await fitsScreen(page, 1, 'File details exceed viewport');
  await verifyDownload(page, role(pane, 'link', 'Download'), hash);
  await click(page,'Close file details');
  await pane.waitFor({state:'hidden'});
  await click(page,'Clear filter');
  await role(page,'navigation','Current folder').getByText('21 files',{exact:true}).waitFor();
  if (!phone) await checkFolderChanges(page);
  await page.context().close();
}

try {
  await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},${taskTitle},'reviewer')`;
  await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES (${sid},${title},${task},'reviewer')`;
  await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
    VALUES (${mid},${sid},1,'user','Private file context fixture',now())`;
  await sql`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename,created_at)
    SELECT ${sid}||'-'||i, ${sid}, ${mid}, 'pixel:'||i, ${hash}, ${hash}, ${Number(size)}, 'image/png',
      'pixel-'||lpad(i::text,2,'0')||'.png', now()- (22-i)*interval '1 minute' FROM generate_series(1,21) g(i)`;
  stage = 'server authorization and mount';
  await request('artifacts', null, 401);
  await request(taskPath,null,401);
  await request(taskPath,PCP_OTHER_SESSION,404);
  const folder = await (await request(taskPath,PCP_UI_SESSION,200)).json();
  assert.equal(folder.task.attachment_count,21);
  assert.deepEqual(folder.storage,{configured:true,mounted:true});
  await request('artifacts/storage', null, 401);
  const storage = await (await request('artifacts/storage',PCP_UI_SESSION,200)).json();
  assert.equal(storage.task.container,'/app/task-assets');
  assert.equal(storage.attachments.container,'/app/blobs');
  for (const map of [storage.task, storage.attachments]) {
    assert.equal(map.host, null);
    assert.equal(map.capacity_bytes, null);
    assert.equal(map.mounted,true);
  }
  assert.ok(!JSON.stringify(folder).includes('Private file context fixture'));
  const scoped = 'artifacts?session=' + sid;
  const listing = await (await request(scoped, PCP_UI_SESSION, 200)).json();
  assert.deepEqual(listing.storage,{configured:true,mounted:true});
  assert.equal(listing.total,21);
  assert.deepEqual(listing.selected_folder,{id:sid,title,count:21});
  assert.equal(listing.files.length,20);
  assert.ok(!JSON.stringify(listing).includes('Private file context fixture'));
  const other = await (await request(scoped, PCP_OTHER_SESSION, 200)).json();
  assert.equal(other.total,0);
  assert.equal(other.selected_folder,null);
  assert.ok(!JSON.stringify(other).includes(sid));
  await request('attachments/'+listing.files[0].id+'/content',PCP_OTHER_SESSION,403);
  browser = await chromium.launch({args:['--no-sandbox']});
  await check(false);
  await check(true);
  assert.deepEqual(errors,[]);
  console.log('Verified private task file saves, conflicts, downloads and revoked access on desktop and phone.');
  console.log('Verified Artifacts mount, account isolation, folder pages, preview and download checksum on desktop and phone.');
} catch (error) {
  console.error('Artifacts check failed during ' + stage);
  throw error;
} finally {
  await browser?.close();
  // Keep only the private task and files for the isolated backup/restore drill.
  try {
    await sql.begin(async tx => {
      await tx`DELETE FROM attachments WHERE session_id=${sid} AND message_id=${mid}`;
      await tx`DELETE FROM messages WHERE session_id=${sid} AND id=${mid}`;
      await tx`DELETE FROM sessions WHERE id=${sid} AND owner_user_id='reviewer'`;
    });
  } finally { await sql.end(); }
}
