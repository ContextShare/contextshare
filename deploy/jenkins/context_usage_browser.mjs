import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const endpoint = host+'/api/v1/stats/context-usage';
const { PCP_TEST_DATABASE_URL:database, PCP_UI_BASE, GIT_COMMIT, PCP_OTHER_SESSION } = process.env;
const owner = 'ctx_'+randomUUID(), task = 'tsk_'+owner, empty = task+'_empty';
const [home,steady,unknown,locked,minimal,below] = Array.from({length:6},()=> 'ses_'+randomUUID());
const earlier = Array.from({length:5},()=> 'ses_'+randomUUID());
const session = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const errors = [];
let phase = 'isolated runtime';
const role = (parent,kind,name) => parent.getByRole(kind,{name,exact:true});
const region = (parent,name) => role(parent,'region',name);
const button = (parent,name) => role(parent,'button',name);
const exact = (parent,label) => parent.getByText(label,{exact:true});

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES (${owner},'https://id.test',${owner},'Usage reviewer')`;
    await tx`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
      VALUES (${hash(session)},${owner},${hash(csrf)},now()+interval '20 minutes')`;
    await tx`INSERT INTO tasks(id,title,owner_user_id) VALUES
      (${task},'Measured task',${owner}),(${empty},'Unmeasured task',${owner})`;
    await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,class) VALUES
      (${home},'Context reader',${task},${owner},'trusted'),
      (${steady},'Local reader',${task},${owner},'trusted'),
      (${minimal},'Empty refresh',${task},${owner},'trusted'),
      (${below},'Own history',${task},${owner},'trusted'),
      (${unknown},'No evidence',${empty},${owner},'trusted'),
      (${locked},'Locked recording',${empty},${owner},'trusted')`;
    await tx`UPDATE sessions SET mode='locked' WHERE id=${locked}`;
    await tx`INSERT INTO session_presence(session_id,reporter,run_id,state,activity)
      VALUES (${home},'codex','stats-review','synced','working')`;
    const anchor = 'msg_'+randomUUID(), key = hash(steady)+':1';
    await tx`INSERT INTO messages(id,session_id,ordinal,role,content,external_message_id,observed_at)
      VALUES (${anchor},${steady},1,'assistant','omit-private-message',${key},now())`;
    await tx`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,
        end_ms,input_tokens,output_tokens,cached_tokens,reasoning_tokens,total_tokens)
      VALUES (${steady},${hash(anchor)},${anchor},${key},'model','complete',1,
        floor(extract(epoch FROM now())*1000)::bigint,2386,54,1100,18,2440)`;
    async function event(id,kind,level,bytes,other_task_bytes,other_session_bytes,tasks,sessions,days,l1,receipt) {
      const other_tasks = tasks.map(x=>'omit-task-'+x), other_sessions = sessions.map(x=>'omit-session-'+x);
      const history = kind==='history';
      const data = {task_id:task,kind,level,bytes,other_task_bytes,other_session_bytes,other_tasks,other_sessions};
      const json = tx.json(id===steady ? {v:1,...data} : {v:receipt ? 3 : 2,...data,l1,...receipt?.text,
        content_bytes:history ? 300000 : 0,external_content_bytes:history && (tasks.length || sessions.length) ? 300000 : 0,
        read_tasks:history ? other_tasks : [],read_sessions:history ? other_sessions : []});
      const eventId = 'evt_'+randomUUID();
      await tx`INSERT INTO events(id,session_id,action,actor,details_json,created_at)
        VALUES (${eventId},${id},'context.usage',${'user:'+owner},${json},now()-${days}::int*interval '1 day'
          +${receipt?.index ?? 0}::int*interval '1 second')`;
      if (receipt) await tx`INSERT INTO context_retrievals(event_id,owner_id,session_id,task_id,instance_id,run_id,home_hash,
          received_at,method,definition_included,history_included,rules_included,rule_digest,feedback,feedback_at)
        VALUES (${eventId},${owner},${id},${task},'omit-instance','omit-run',repeat('a',64),now()-interval '1 hour',
          ${receipt.method},${receipt.method==='hook'},${receipt.method==='read'},false,repeat('b',64),${receipt.feedback},now())`;
    }
    await event(home,'L1','L1',6000,0,0,[],[],1,{result:'history',full_bytes:6000,history_saved_bytes:0,rules_saved_bytes:0},
      {text:{definition_bytes:1200,history_bytes:2000,rule_bytes:300},index:2,method:'hook',feedback:'useful'});
    await event(home,'L1','L1',3000,0,0,[],[],1,{result:'rules_only',full_bytes:6000,history_saved_bytes:3000,rules_saved_bytes:0});
    await event(home,'L1','L1',1000,0,0,[],[],1,{result:'unchanged',full_bytes:6000,history_saved_bytes:3000,rules_saved_bytes:2000});
    await event(home,'list','L2',20000,10000,0,[1,2],[],1);
    await event(home,'list','L3',30000,20000,0,[2,3,4,5],[],1);
    await event(home,'history','direct',340000,270000,320000,[1],[1,2],1,undefined,
      {text:{definition_bytes:0,history_bytes:300000,rule_bytes:0},index:1,method:'read',feedback:'not_useful'});
    await event(steady,'L1','L1',100000,0,0,[],[],14);
    await event(minimal,'L1','L1',0,0,0,[],[],60,{result:'unchanged',no_content:true,full_bytes:6000,history_saved_bytes:5000,rules_saved_bytes:1000});
    await event(below,'history','direct',340000,0,0,[],[],60);
    for (const [index,id] of earlier.entries()) {
      await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,class,created_at)
        VALUES (${id},${'Earlier reader '+(index+1)},${task},${owner},'trusted',now()-interval '100 days')`;
      await event(id,'history','direct',340000,0,320000,[],[1,2,3,4,5],40+index);
    }
  });
}

async function read(query,cookie=session,status=200) {
  const response = await fetch(endpoint+query,{redirect:'error',signal:AbortSignal.timeout(10000),
    headers:cookie ? {cookie:'__Host-pcp_session='+cookie} : {}});
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control') || '',/no-store/i);
  const text = await response.text();
  assert.doesNotMatch(text,/omit-|Measured task|Locked recording|rule_digest|event_id|home_hash|run_id|"receipt"/);
  if (!query.includes('session_page=') || cookie!==session) assert.doesNotMatch(text,/Local reader/);
  if ((!query.includes('warning_page=') && !query.includes('session_page=')) || cookie!==session)
    assert.doesNotMatch(text,/Context reader|Earlier reader/);
  return JSON.parse(text);
}

async function checkScope() {
  await read('',null,401);
  await read('?session_id='+home,PCP_OTHER_SESSION,404);
  await read('?task_id='+task,PCP_OTHER_SESSION,404);
  const intersection = '?task_id='+task+'&session_id='+home;
  assert.equal((await read(intersection)).requests,6);
  assert.equal((await read('?task_id='+empty+'&session_id='+home)).status,'unmeasured');
  await read(intersection,PCP_OTHER_SESSION,404);
  await read(intersection+'&task_id='+empty,session,400);
  const overview = await read('?days=30');
  assert.equal(overview.bytes,500000);
  assert.equal(overview.home_sessions,2);
  assert.equal(overview.content_sessions,1);
  assert.equal(overview.warning_sessions,1);
  assert.equal(overview.other_tasks,5);
  assert.equal(overview.other_sessions,2);
  assert.deepEqual([...overview.reasons].sort(),['share','volume']);
  const selected = await read('?session_id='+home);
  assert.equal(overview.legacy_requests,1);
  assert.equal(selected.requests,6);
  assert.equal(selected.legacy_requests,0);
  assert.equal(selected.content_reads,1);
  assert.equal(selected.external_content_bytes,300000);
  const last_history_at = selected.l1.last_history_at;
  assert.ok(Number.isFinite(Date.parse(last_history_at)));
  assert.deepEqual(selected.l1,{requests:3,history:1,last_history_at,rules_only:1,unchanged:1,bytes:10000,
    full_bytes:18000,history_saved_bytes:6000,rules_saved_bytes:2000});
  assert.equal(selected.bytes,400000);
  assert.equal(selected.other_task_bytes,300000);
  assert.equal(selected.other_session_bytes,320000);
  assert.equal((await read('?task_id='+task+'&days=7')).bytes,400000);
  assert.equal((await read('?session_id='+steady)).status,'measured');
  const zero = await read('?days=90&session_id='+minimal);
  assert.equal(zero.status,'measured');
  assert.equal(zero.bytes,0);
  assert.equal(zero.content_sessions,0);
  const evaluated = await read('?days=90&session_id='+below);
  assert.equal(evaluated.status,'measured');
  assert.equal(evaluated.content_sessions,1);
  assert.equal(evaluated.warning_sessions,0);
  assert.equal((await read('?task_id='+empty)).status,'unmeasured');
  assert.ok(!Object.hasOwn(overview,'warning_page'));
  assert.ok(!Object.hasOwn(overview,'session_page'));
  const ranking = await read('?session_page=1');
  assert.deepEqual(ranking.session_page.items.map(row=>row.session_id),[home,steady]);
  assert.equal(ranking.session_page.items[0].bytes,400000);
  assert.equal(ranking.session_page.items[1].definition_bytes,null);
  const history = await read('?session_id='+home+'&retrieval_page=1');
  assert.equal(history.retrieval_page.items.length,5);
  assert.deepEqual(history.retrieval,{measured:2,tracked:2,received:2,rendered:1,useful:1,not_useful:1,
    definition_bytes:1200,history_bytes:302000,rule_bytes:300});
  assert.equal(history.retrieval_page.items[0].method,'hook');
  assert.equal(history.retrieval_page.items[0].history_included,false);
  await read('?retrieval_page=1',session,400);
  await read('?session_id='+home+'&retrieval_page=1',PCP_OTHER_SESSION,404);
  await read('?warning_page=0',session,400);
  await read('?warning_page=1&task_id='+task,PCP_OTHER_SESSION,404);
  const flagged = await read('?warning_page=1&days=90&task_id='+task);
  assert.equal(flagged.warning_sessions,6);
  assert.deepEqual(flagged.warning_page.items.map(item=>item.session_id),[home,...earlier.slice(0,4)]);
  assert.equal(flagged.warning_page.items[0].read_tasks,1);
  assert.equal(flagged.warning_page.items[0].read_sessions,2);
  const last = await read('?warning_page=2&days=90&task_id='+task);
  assert.deepEqual(last.warning_page.items.map(item=>item.session_id),earlier.slice(4));
  assert.deepEqual(last.warning_page.items[0].reasons,['breadth','volume','share']);
}

async function showBreakdown(scope,touch) {
  const control = scope.locator('summary').filter({hasText:'Context breakdown'});
  if (touch) await control.tap(); else await control.press('Enter');
}

async function breakdown(scope) {
  const bootstrap = role(scope,'group','Home context');
  await exact(bootstrap,'L1 home context returned in 1 of 3 requests').waitFor();
  await exact(bootstrap,'Rules only · 1 · Unchanged · 1').waitFor();
  assert.ok(Number.isFinite(Date.parse(await bootstrap.locator('time').getAttribute('datetime'))));
  await exact(bootstrap,'8,000 bytes avoided').waitFor();
  assert.match(await bootstrap.innerText(),/10,000 bytes returned · 18,000 bytes/);
  assert.match(await bootstrap.innerText(),/6,000 bytes · Rules 2,000 bytes/);
  assert.match(await scope.innerText(),/300,000 bytes from other tasks or sessions/);
  const levels = role(scope,'group','Retrieval level');
  await levels.waitFor();
  assert.deepEqual(await levels.locator('dt').allTextContents(),
    ['L1 · Home','L2 · Nearby tasks and bridges','L3 · Tree and shared projects','Direct · Known ID']);
  await exact(levels,'1 request · 340,000 bytes').waitFor();
  await exact(role(scope,'group','Operation'),'2 requests · 50,000 bytes').waitFor();
  const text = await scope.innerText();
  assert.match(text,/5 distinct other tasks/);
  assert.match(text,/2 distinct other sessions/);
  assert.doesNotMatch(text,/omit-/);
  assert.ok(await scope.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left>=-1 && box.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
  }));
}

async function verify(browser,touch,sql) {
  const context = await browser.newContext({locale:'en-US',...(touch
    ? {viewport:{width:320,height:740},isMobile:true,hasTouch:true,colorScheme:'dark'}
    : {viewport:{width:1280,height:850}})});
  const base = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
  await context.addCookies([
    {...base,name:'__Host-pcp_session',value:session,httpOnly:true},
    {...base,name:'__Host-pcp_csrf',value:csrf},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.name));
  const activate = async element => touch ? element.tap() : element.click();
  const device = touch ? 'phone' : 'desktop';
  phase = device+' byte-weighted overview and warning reasons';
  await page.bringToFront();
  await page.goto(host+'/stats');
  const overview = region(page,'Context usage overview');
  await exact(overview,'7 requests · 500,000 bytes').waitFor();
  const ranking = role(overview,'group','Sessions by response size');
  const top = ranking.getByRole('link').first();
  assert.match(await top.innerText(),/Context reader/);
  assert.match(await top.innerText(),/80%/);
  assert.equal(await top.getAttribute('href'),'/dashboard?session='+home+'&stats=1&stats_view=context');
  assert.equal(await ranking.getByRole('link').count(),2);
  assert.doesNotMatch(await overview.innerText(),/Partial coverage|Drift evaluated|Access is unchanged/);
  await exact(overview,'2 of 2 received').waitFor();
  await exact(overview,'1 of 2 rated useful').waitFor();
  await showBreakdown(overview,touch);
  assert.match(await overview.innerText(),/Partial coverage/);
  await exact(overview,'Drift evaluated in 1 of 2 sessions with recorded requests.').waitFor();
  await exact(overview,'Share of response bytes').waitFor();
  assert.match(await overview.innerText(),/window uses request dates/);
  await exact(overview,'60%').waitFor();
  await exact(overview,'64%').waitFor();
  const warning = overview.getByRole('status');
  assert.match(await warning.innerText(),/Possible drift in 1 of 1 session with direct history text/);
  assert.equal(await warning.locator('li').count(),2);
  assert.match(await warning.innerText(),/Access is unchanged/);
  await breakdown(overview,touch);

  phase = device+' owner-only warning evidence and bounded session pages';
  const flagged = role(overview,'group','Flagged sessions');
  const timeline = scope => scope.getByRole('link',{name:/Context reader.*Full timeline/});
  await exact(flagged,'1 other task · 2 other sessions').waitFor();
  assert.equal(await timeline(flagged).getAttribute('href'),'/dashboard?session='+home+'&stats=1');
  assert.match(await flagged.innerText(),/300,000 bytes external \(100%\) of 300,000 bytes direct text/);
  assert.doesNotMatch(await flagged.innerText(),/omit-|Earlier reader|Local reader/);
  const ranges = role(page,'group','Session activity window');
  await activate(button(ranges,'90 days'));
  const rankPager = role(ranking,'navigation','Sessions by response size pages');
  await activate(button(rankPager,'Next Sessions by response size'));
  await exact(ranking,'6–9 of 9').waitFor();
  assert.equal(await ranking.getByRole('link').count(),4);
  await activate(button(rankPager,'Previous Sessions by response size'));
  await exact(ranking,'1–5 of 9').waitFor();
  await showBreakdown(overview,touch);
  await exact(flagged,'Flagged sessions · 1–5 of 6').waitFor();
  assert.equal(await flagged.getByRole('link').count(),5);
  const pager = role(flagged,'navigation','Flagged session pages');
  const turn = async name => touch ? button(pager,name+' Flagged session').tap() : button(pager,name+' Flagged session').press('Enter');
  await turn('Next');
  await exact(flagged,'Flagged sessions · 6–6 of 6').waitFor();
  if (!touch) await flagged.locator('h4:focus').waitFor();
  assert.equal(await flagged.getByRole('link').count(),1);
  assert.equal(await flagged.getByRole('link').getAttribute('href'),'/dashboard?session='+earlier[4]+'&stats=1&stats_days=90');
  assert.match(await flagged.innerText(),/Triggered by session count · external volume · external share/);
  await exact(flagged,'0 other tasks · 5 other sessions').waitFor();
  assert.ok(await button(pager,'Next Flagged session').isDisabled());
  await turn('Previous');
  await exact(flagged,'Flagged sessions · 1–5 of 6').waitFor();
  assert.ok(await button(pager,'Previous Flagged session').isDisabled());
  assert.ok(await flagged.evaluate(el=>el.scrollWidth<=el.clientWidth+1));

  phase = device+' reporting window and measured session';
  await activate(button(ranges,'7 days'));
  await exact(overview,'6 requests · 400,000 bytes').waitFor();
  await showBreakdown(overview,touch);
  assert.doesNotMatch(await overview.innerText(),/Partial coverage/);
  await exact(overview,'75%').waitFor();
  await exact(overview,'80%').waitFor();
  await sql`UPDATE session_presence SET seen_at=now() WHERE session_id=${home}`;
  await activate(button(ranges,'30 days'));
  await exact(overview,'7 requests · 500,000 bytes').waitFor();
  const compare = region(page,'Compare sessions');
  const row = title => compare.getByRole('row').filter({has:role(page,'heading',title)});
  phase = device+' comparison with measured context, model input and health explanations';
  const signal = button(row('Context reader'),'Working');
  if (touch) await signal.tap(); else await signal.focus();
  const tooltip = row('Context reader').getByRole('tooltip');
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(),/reported active work/);
  if (touch) await exact(compare,'Compare sessions').tap(); else await signal.press('Escape');
  await tooltip.waitFor({state:'hidden'});
  assert.doesNotMatch(await compare.innerText(),/Unassigned|Activity unknown|Recording unverified/);
  const table = role(compare,'table','Session comparison');
  const first = table.locator('tbody tr').first();
  const sort = role(compare,'combobox','Sort sessions');
  async function sortBy(key) {
    const request = page.waitForResponse(response=>response.url().startsWith(host+'/api/v1/stats?') &&
      new URL(response.url()).searchParams.get('sort')===key);
    await sort.selectOption(key);
    assert.equal((await request).status(),200);
    await compare.locator('table[aria-busy=false]').waitFor();
  }
  assert.equal(await sort.inputValue(),'input');
  await role(first,'heading','Local reader').waitFor();
  await exact(first,'2,386').waitFor();
  await role(table.locator('tbody').getByRole('row').nth(1),'heading','Context reader').waitFor();
  assert.equal(await role(compare,'combobox','Sessions per page').count(),0);
  const measured=role(compare,'checkbox','Only measured');
  assert.equal(await measured.isChecked(),false);
  await activate(measured);
  await row('Context reader').waitFor({state:'hidden'});
  assert.equal(await table.getByRole('link',{name:'View timeline'}).count(),1);
  await sortBy('context');
  await role(first,'heading','Context reader').waitFor();
  assert.equal(await role(first,'link','390.6 KiB').getAttribute('href'),'/dashboard?session='+home+'&stats=1&stats_view=context');
  assert.equal(await first.locator('[data-metric]').first().getAttribute('data-metric'),'context');
  assert.equal(await table.locator('[data-metric="failures"]').count(),0);
  assert.ok(await measured.isChecked());
  assert.equal(await table.getByRole('link',{name:'View timeline'}).count(),2);
  await activate(measured);
  await table.locator('tbody').getByRole('heading',{name:'No evidence',exact:true}).waitFor();
  await activate(measured);
  await table.locator('tbody').getByRole('heading',{name:'No evidence',exact:true}).waitFor({state:'hidden'});
  assert.equal(await exact(compare,'How to read metrics').count(),0);
  const help = button(compare,'About Only measured');
  const hint = compare.getByRole('tooltip').filter({hasText:'keeps recorded zeros'});
  if (touch) await help.tap(); else await help.focus();
  await hint.waitFor();
  const box = await hint.boundingBox();
  assert.ok(box && box.x >= 0 && box.x+box.width <= page.viewportSize().width);
  if (touch) await exact(compare,'Compare sessions').tap(); else await help.press('Escape');
  await hint.waitFor({state:'hidden'});
  const separator = role(table,'separator','Resize Session column');
  if (touch) {
    assert.equal(await separator.isVisible(),false);
  } else {
    const width = async () => Number(await separator.getAttribute('aria-valuenow'));
    const initial = await width();
    assert.ok(initial>0);
    await separator.press('ArrowRight');
    assert.equal(await width(),initial+8);
    await separator.press('Home');
    assert.equal(await width(),initial);
  }
  await activate(button(row('Context reader'),'Details'));
  const selected = region(compare,'Session context usage');
  await exact(selected,'6 requests · 400,000 bytes').waitFor();
  await role(compare,'link','Check sync').waitFor();
  const history = role(selected,'group','Retrieval history');
  await exact(history,'Prompt rendered').waitFor();
  await exact(history,'Client read').waitFor();
  await exact(history,'Useful').waitFor();
  await exact(history,'Not useful').waitFor();
  await activate(history.locator('summary').first());
  await exact(history,'1,200 bytes sent · Included').waitFor();
  await exact(history,'2,000 bytes sent · Omitted').waitFor();
  await exact(history,'300 bytes sent · Omitted').waitFor();
  assert.doesNotMatch(await history.innerText(),/omit-/);
  const historyPager = role(history,'navigation','Retrieval history pages');
  await activate(button(historyPager,'Next Retrieval history'));
  await exact(history,'6–6 of 6').waitFor();
  assert.equal(await history.getByRole('listitem').count(),1);
  await activate(button(historyPager,'Previous Retrieval history'));
  await exact(history,'1–5 of 6').waitFor();
  await showBreakdown(selected,touch);
  await exact(selected,'Includes requests across all task assignments.').waitFor();
  await exact(selected,'1 other task · 2 other sessions').waitFor();
  await breakdown(selected,touch);
  phase = device+' legacy-only measurement';
  await activate(button(row('Local reader'),'Details'));
  // A single request also has the same total in the two breakdown lists.
  await selected.locator('p').filter({hasText:/^1 request · 100,000 bytes$/}).waitFor();
  await exact(history,'Sent').waitFor();
  assert.doesNotMatch(await history.innerText(),/received|useful|Prompt rendered/i);
  await showBreakdown(selected,touch);
  assert.match(await selected.innerText(),/Drift · Unmeasured · Older records contain traffic counts only/);
  assert.doesNotMatch(await selected.innerText(),/No drift threshold|Partial coverage/);
  assert.equal(await selected.getByRole('status').count(),0);
  phase = device+' absent session measurements';
  await activate(measured);
  await activate(button(row('No evidence'),'Details'));
  await selected.getByText(/No context requests were recorded/).waitFor();
  assert.equal(await history.count(),0);
  assert.equal(await selected.getByRole('status').count(),0);
  assert.equal(await exact(selected,'Context breakdown').count(),0);
  phase = device+' locked session hides the panel';
  const unavailable = page.waitForResponse(response=>response.url().startsWith(endpoint) &&
    new URL(response.url()).searchParams.get('session_id')===locked);
  await activate(button(row('Locked recording'),'Details'));
  assert.equal((await unavailable).status(),404);
  await selected.waitFor({state:'hidden'});
  assert.equal(await button(compare,'Retry').count(),0);

  phase = device+' selected task context and unmeasured task';
  const forest = region(page,'Task forest');
  async function selectTask(name) {
    await role(forest,'searchbox','Find a task').fill(name);
    await activate(button(forest,'Go to '+name));
  }
  await selectTask('Measured task');
  const taskPanel = region(forest,'Task context usage');
  await exact(taskPanel,'7 requests · 500,000 bytes').waitFor();
  await showBreakdown(taskPanel,touch);
  assert.match(await taskPanel.innerText(),/Requests count under this task even if the session later moved/);
  await exact(taskPanel,'Drift evaluated in 1 of 2 sessions with recorded requests.').waitFor();
  assert.equal(await timeline(taskPanel).getAttribute('href'),'/dashboard?session='+home+'&stats=1&stats_task='+task);
  await breakdown(taskPanel,touch);
  const refreshed = page.waitForResponse(response=>response.url().startsWith(endpoint) &&
    new URL(response.url()).searchParams.get('task_id')===task);
  await activate(button(forest,'Refresh forest'));
  assert.equal((await refreshed).status(),200);
  await exact(taskPanel,'7 requests · 500,000 bytes').waitFor();
  await role(taskPanel,'group','Sessions by response size').waitFor();
  await selectTask('Unmeasured task');
  await taskPanel.getByText(/No context requests were recorded/).waitFor();
  assert.equal(await taskPanel.getByRole('status').count(),0);

  phase = device+' dashboard session details preserve the selected context window';
  assert.equal(await role(row('Context reader'),'link','View timeline').getAttribute('href'),'/dashboard?session='+home+'&stats=1');
  const days = touch ? 7 : 90;
  if (touch) {
    phase = device+' return to measured task through the graph finder';
    await selectTask('Measured task');
    await role(taskPanel,'group','Sessions by response size').waitFor();
  }
  await activate(button(ranges,days+' days'));
  await exact(overview,'All sessions · Last '+days+' days').waitFor();
  phase = device+' follow the updated reporting window to the timeline';
  if (touch) {
    await showBreakdown(taskPanel,touch);
    await page.waitForFunction(expected => document.querySelector('[data-forest-details] a[href*="stats_task="]:not([href*="stats_view="])')?.getAttribute('href') === expected,
      '/dashboard?session='+home+'&stats=1&stats_days='+days+'&stats_task='+task);
    await timeline(taskPanel).tap();
  } else {
    await showBreakdown(overview,touch);
    await timeline(flagged).press('Enter');
  }
  const dashboard = host+'/dashboard?session='+home;
  const full = dashboard+'&stats=1&stats_days='+days;
  await page.waitForURL(full+(touch ? '&stats_task='+task : ''));
  const dock = region(page,'Session stats panel');
  const sessionPanel = region(dock,'Session context usage');
  await exact(sessionPanel,'Session · Last '+days+' days').waitFor();
  await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();
  await role(dock,'searchbox','Filter session stats').waitFor();
  await activate(button(dock,'Context retrieval'));
  await button(dock,'Timeline').waitFor();
  await role(sessionPanel,'group','Retrieval history').waitFor();
  assert.equal(await role(dock,'searchbox','Filter session stats').count(),0);
  await activate(button(dock,'Timeline'));
  await role(dock,'searchbox','Filter session stats').waitFor();
  await showBreakdown(sessionPanel,touch);
  await breakdown(sessionPanel,touch);
  if (touch) {
    assert.equal(await role(sessionPanel,'link',task).getAttribute('href'),'/tasks/'+task);
    await activate(role(sessionPanel,'link','Show context for all tasks'));
    await page.waitForURL(full);
    await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();
    assert.equal(await role(sessionPanel,'link',task).count(),0);
  }
  await activate(button(page,'Close session stats'));
  await page.waitForURL(dashboard);
  await page.goto(full+'&stats_task='+task+'&stats_task='+empty);
  await page.getByRole('alert').filter({hasText:'Invalid task filter'}).waitFor();
  assert.equal(await sessionPanel.count(),0);
  await activate(button(page,'Close session stats'));
  await page.waitForURL(dashboard);
  if (!touch) {
    await page.goto(full+'&stats_task=missing-'+task);
    await page.getByText(/Context for this task and session is unavailable/).waitFor();
    await exact(page,'Show context for all tasks').waitFor();
    assert.equal(await sessionPanel.count(),0);
    await activate(role(page,'link','Show context for all tasks'));
    await page.waitForURL(full);
    await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();
  }
  await page.goto(dashboard+'&stats=1&stats_days='+(touch ? '07' : '90&stats_days=7'));
  await exact(sessionPanel,'Session · Last 30 days').waitFor();
  await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();

  phase = device+' measured empty responses and below-threshold history';
  await page.goto(host+'/dashboard?session='+minimal+'&stats=1&stats_days=90');
  await sessionPanel.locator('p').filter({hasText:/^1 request · 0 bytes$/}).waitFor();
  await showBreakdown(sessionPanel,touch);
  await exact(sessionPanel,'No response body to apportion.').waitFor();
  assert.match(await sessionPanel.innerText(),/Drift · Unmeasured · No direct history text was measured/);
  assert.match(await sessionPanel.innerText(),/6,000 bytes avoided \(100%\)/);
  assert.doesNotMatch(await sessionPanel.innerText(),/Other tasks|Other sessions|No drift threshold/);
  await page.goto(host+'/dashboard?session='+below+'&stats=1&stats_days=90');
  await showBreakdown(sessionPanel,touch);
  await exact(sessionPanel,'No drift threshold reached for the measured text.').waitFor();
  assert.match(await sessionPanel.innerText(),/0 bytes from other tasks or sessions \(0%\)/);
  assert.equal(await sessionPanel.getByRole('status').count(),0);

  phase = device+' independent transcript failure and manual refresh';
  const review = host+'/api/v1/sessions/'+home+'/review';
  await page.route(review,route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
  await page.goto(full);
  const failed = dock.getByRole('alert').filter({hasText:'Unable to load messages'});
  await failed.waitFor();
  await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();
  await showBreakdown(sessionPanel,touch);
  assert.match(await sessionPanel.getByRole('status').innerText(),/Possible drift in 1 of 1 session/);
  await page.unroute(review);
  const retried = page.waitForResponse(response=>response.url().startsWith(endpoint) &&
    new URL(response.url()).searchParams.get('session_id')===home);
  await activate(button(dock,'Refresh session stats'));
  assert.equal((await retried).status(),200);
  await failed.waitFor({state:'hidden'});
  await role(dock,'searchbox','Filter session stats').waitFor();
  await exact(sessionPanel,'6 requests · 400,000 bytes').waitFor();
  phase = device+' direct link to retrieval history';
  await page.goto(full+'&stats_view=context');
  await button(dock,'Timeline').waitFor();
  await role(sessionPanel,'group','Retrieval history').waitFor();
  assert.ok(await dock.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await activate(button(page,'Close session stats'));
  await page.waitForURL(dashboard);
  await context.close();
}

async function main() {
  assert.match(database ?? '',/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(GIT_COMMIT && PCP_UI_BASE===host && PCP_OTHER_SESSION);
  const health = await (await fetch(host+'/api/v1/health',{redirect:'error',signal:AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target,'jenkins-ci');
  assert.equal(health.build.commit,GIT_COMMIT);
  const sql = postgres(database,{max:1,connect_timeout:5,onnotice() {}});
  let browser,seeded = false;
  try {
    phase = 'private owner and core usage evidence';
    await seed(sql);
    seeded = true;
    phase = 'owner scope, weighting and data minimization';
    await checkScope();
    browser = await chromium.launch({headless:true});
    await verify(browser,false,sql);
    await verify(browser,true,sql);
    assert.deepEqual(errors,[]);
    console.log('Verified desktop and phone input and context ranking, health help, receipts, ratings, savings, warning pages and retrieval history.');
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if (seeded) await sql.begin(async tx => {
          await tx`DELETE FROM session_stats WHERE session_id=${steady}`;
          await tx`DELETE FROM messages WHERE session_id=${steady}`;
          await tx`DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE owner_user_id=${owner})`;
          await tx`DELETE FROM sessions WHERE owner_user_id=${owner}`;
          await tx`DELETE FROM tasks WHERE owner_user_id=${owner}`;
          await tx`DELETE FROM users WHERE id=${owner}`;
        });
      } finally { await sql.end({timeout:3}); }
    }
  }
}

main().catch(error=>{
  // Keep browser data, request URLs and the test credentials out of logs.
  const line=error.stack?.match(/context_usage_browser[.]mjs:(\d+:\d+)/)?.[1] ?? 'unknown';
  const mode=error.message?.includes('strict mode violation') ? 'ambiguous locator' : error.name;
  console.error('Context usage verification failed during '+phase+' ('+mode+' at '+line+').');
  process.exitCode = 1;
});
