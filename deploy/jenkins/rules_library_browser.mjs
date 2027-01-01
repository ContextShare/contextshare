import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, role, button, region, text as exact, fitsScreen, fitsHorizontally, hash, help,
  expectResponse, expectVisibleAfter, expectHiddenAfter, touchTargets } from './browser_fixture.mjs';

const table = page => role(page,'table','Published rules');
// Host changes land before the component. Require the new behavior as soon
// as the verified runtime manifest selects the new Rules package.
const version=process.env.PCP_RULES_COMPONENT_VERSION;
assert.match(version ?? '',/^\d+\.\d+\.\d+$/);
const [major,minor,patch]=version.split('.').map(Number);
const rulesAtLeast=minimum=>major>0 || minor>4 || (minor===4 && patch>=minimum);
export const standardRules=rulesAtLeast(21);
const fullReview=rulesAtLeast(22);
export const openDrafts=rulesAtLeast(23);
export const refreshedCounts=rulesAtLeast(24);
export const testScope='Checkout screens and tests only.';

export async function checkLayout(page, paged = false) {
  const original=page.viewportSize();
  const left=region(page,'Your projects');
  const right=region(page,'Project settings');
  const choose=button(left,'Choose project');
  await right.waitFor();
  for (const width of [2560,1920,1280,768,390,320]) {
    await page.setViewportSize({width,height:original.height});
    await fitsScreen(page);
    if (width>=1024) {
      const sidebar=await left.boundingBox(), content=await right.boundingBox();
      assert.ok(sidebar.x>=0 && sidebar.x<=24);
      assert.ok(content.x+content.width>=width-25);
      assert.ok(content.x>=sidebar.x+sidebar.width);
      assert.equal(await choose.count(),0);
    } else {
      await choose.waitFor();
      if (paged && openDrafts) {
        const row=table(page).getByRole('row').filter({has:page.getByRole('rowheader')}).first();
        await touchTargets(choose,button(page,'Next rules'),button(page,'Previous rules'),
          role(page,'combobox','Rules per page'),button(page,'Copy to project'),
          button(right,'0 drafts'),
          role(page,'checkbox','Select rules on this page').locator('..'),
          row.getByRole('checkbox').locator('..'),...await row.getByRole('button').all());
      }
    }
  }
  await page.setViewportSize(original);
}

export async function checkGrouping(page,sql,{root,globalRule,change}) {
  const settings=region(page,'PCP global settings');
  const disclosure=settings.locator('summary').filter({hasText:'Task grouping'});
  await disclosure.click();
  await help(page,button(settings,'About task grouping'),['Group new tasks','An unknown label']);
  await settings.getByText(/Agents with history access can discover/).waitFor();
  await role(settings,'combobox','Published rule').selectOption(globalRule+'/2');
  const save=button(settings,'Save task grouping');
  assert.ok(await save.isDisabled());
  await button(settings,'Add label').click();
  const search=role(settings,'searchbox','Find a parent task');
  if (await search.count()) await search.fill('Rule check root');
  const parent=role(settings,'combobox','Parent task');
  const unlabeled=role(settings,'combobox','Unlabeled tasks');
  await parent.selectOption(root);
  await role(settings,'textbox','Label').fill('General life');
  await unlabeled.selectOption('0');
  await expectVisibleAfter(change(page,save),exact(settings,'Task grouping saved.'));
  const mappings=()=>sql`SELECT parent_id,label,is_default,revision FROM rule_task_grouping
    WHERE owner_id='reviewer' AND node_id=${globalRule}`;
  assert.deepEqual([...(await mappings())],[{parent_id:root,label:'General life',is_default:true,revision:2}]);
  await disclosure.click();
  assert.equal(await parent.inputValue(),root);
  assert.equal(await unlabeled.inputValue(),'0');
  await change(page,button(settings,'Disable grouping'));
  assert.equal((await mappings()).length,0);
}

async function markdown(page,label,filename) {
  const [download]=await Promise.all([page.waitForEvent('download'),button(page,label).click()]);
  assert.equal(download.suggestedFilename(),filename);
  const stream=await download.createReadStream();
  const chunks=[];
  for await (const chunk of stream) chunks.push(chunk);
  await download.delete();
  return Buffer.concat(chunks).toString('utf8');
}

export async function checkDownloads(page,{project,ruleId,name,leaf,recording,taskText,projectText,defaultText,omit}) {
  const grid=table(page);
  await button(grid,'Export Markdown for '+name).waitFor();
  const headings=['Action','Condition','Triggered','Applied','Reads','Last activity'];
  if (standardRules) headings.push('Summary','Scope of change');
  for (const heading of headings) {
    assert.equal(await role(grid,'columnheader',heading).count(),1);
  }
  const row=grid.getByRole('row').filter({has:button(page,'Properties for '+name)});
  const values=await row.locator('td > span.font-semibold').allTextContents();
  assert.deepEqual(values,['1','1','1']);
  await exact(row,'1 report').waitFor();
  const one=await markdown(page,'Export Markdown for '+name,'rule-'+ruleId+'.md');
  const full=await markdown(page,'Export Markdown','conditional-rules-'+project+'.md');
  for (const text of [one,full]) {
    assert.ok(text.includes('## '+name+'\n'));
    if (standardRules) {
      assert.ok(text.includes('### Summary\n\n'+name+'\n'));
      assert.ok(text.includes('### Scope of change\n\n'+testScope+'\n'));
    }
    assert.ok(text.includes('### Condition\n\nWhen the task updates this project.\n'));
    assert.ok(text.includes('### Action\n\n'+taskText+'\n'));
    assert.ok(text.includes('| Triggered | Applied task and session pairs |'));
    assert.ok(text.includes('| 1 | 1 |'));
    assert.ok(text.includes('| Task | Session |'));
    assert.ok(text.includes(leaf) && text.includes('Test exception') && text.includes(recording));
    for (const excluded of omit) assert.ok(!text.includes(excluded));
  }
  assert.equal(one.match(/^### Statistics$/gm).length,1);
  assert.equal(full.match(/^### Statistics$/gm).length,3);
  assert.ok(!one.includes(projectText) && !one.includes(defaultText));
  assert.ok(full.includes(projectText) && full.includes(defaultText) && full.includes('src/**'));
}

const selectRule=(page,name)=>role(table(page),'checkbox','Select '+name);
const destination=dialog=>role(dialog,'combobox','Destination project');
const copyDialog=page=>role(page,'dialog','Copy to project');

async function reviewCopy(page,source,target) {
  const dialog=copyDialog(page);
  const history=[];
  const record=request=>{
    const url=new URL(request.url());
    if (url.pathname==='/api/v1/rules/library' && url.searchParams.has('rule_id')) history.push(request);
  };
  page.on('request',record);
  try {
    await expectVisibleAfter(button(page,'Copy to project').press('Enter'),dialog);
    await destination(dialog).waitFor();
    assert.equal(history.length,0,'Copy review must not preload action history');
  } finally { page.off('request',record); }
  const options=await destination(dialog).locator('option').evaluateAll(nodes=>nodes.map(node=>node.value));
  assert.ok(!options.includes(source) && !options.includes('pcp:global'));
  assert.equal(options.filter(id=>id===target).length,1);
  assert.equal(new Set(options).size,options.length);
  assert.ok(await button(dialog,'Copy drafts').isDisabled());
  await destination(dialog).selectOption(target);
  return dialog;
}

async function readAction(page,{project,id,title,revision,text,task,latest=revision}) {
  const dialog=copyDialog(page);
  const trigger=button(dialog,'Full action for '+title);
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  const params=new URLSearchParams({project_id:project,rule_id:id,before:String(revision+1),limit:'1'});
  if (task) params.set('task_id',task);
  const reply=await expectResponse(page,'GET',api('rules/library?'+params),200,()=>trigger.press('Enter'));
  const history=await reply.json();
  assert.equal(history.latest,latest);
  assert.deepEqual(history.revisions.map(r=>[r.id,r.state,r.revision,r.text]),[[id,'published',revision,text]]);
  const panel=dialog.locator('[id="'+await trigger.getAttribute('aria-controls')+'"]');
  await panel.getByText(text.split('\n').at(-1).replace(/^- /,''),{exact:true}).waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  await fitsHorizontally(dialog);
  await fitsHorizontally(panel);
  await expectHiddenAfter(trigger.press('Space'),panel);
  await trigger.and(page.locator(':focus')).waitFor();
}

async function copyDrafts(page,change,copied,skipped,publishedOnly=false) {
  const result=await change(page,button(copyDialog(page),'Copy drafts'));
  assert.deepEqual([result.copied,result.skipped],[copied,skipped]);
  assert.equal(result.publishedOnly,publishedOnly || undefined);
  await page.getByRole('status').filter({hasText:
    copied+(copied===1?' draft':' drafts')+' copied · '+skipped+(skipped===1?' duplicate':' duplicates')+' skipped.'}).waitFor();
  assert.equal(await table(page).getByRole('checkbox',{checked:true}).count(),0);
  if (fullReview) await page.getByRole('link',{name:publishedOnly ? /^Open project / : /^Review drafts in /})
    .and(page.locator(':focus')).waitFor();
}

export async function checkGlobalCopy(page,sql,{host,project,name,change}) {
  const target=project+'-from-global';
  await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
    VALUES(${target},${'git:example.test/owner/'+target},'Global copy destination','reviewer')`;
  try {
    await page.goto(host+'/rules?view=global');
    await button(region(page,'PCP global settings'),'Activity').click();
    await selectRule(page,name).check();
    const dialog=await reviewCopy(page,'pcp:global',target);
    assert.equal(await destination(dialog).locator('option:checked').innerText(),'Global copy destination');
    await exact(dialog,'Account · All eligible tasks').waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(),0);
    await copyDrafts(page,change,1,0);
    const rows=await sql`SELECT v.title,v.state,v.revision,n.task_id FROM rule_nodes n
      JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
      WHERE n.project_id=${target} AND n.owner_id='reviewer'`;
    assert.deepEqual([...rows],[{title:name,state:'draft',revision:1,task_id:null}]);
  } finally {
    await sql`DELETE FROM projects WHERE id=${target} AND owner_user_id='reviewer'`;
  }
}

export async function checkProjectCopy(page,sql,{host,project,taskTitle,projectTitle,taskText,projectText,change,taskRule,leaf}) {
  const target=project+'-drafts', twin=project+'-twin';
  const label='Copy destination';
  const original=page.viewportSize();
  const source=host+'/rules?project_id='+project;
  await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
    VALUES(${target},${'git:example.test/owner/'+target},${label},'reviewer'),
      (${twin},${'git:example.test/owner/'+twin},${label},'reviewer')`;
  try {
    await page.goto(source);
    const task=selectRule(page,taskTitle);
    await task.check();
    if (fullReview) {
      const sidebar=region(page,'Your projects');
      await exact(region(page,'Project settings'),'3 published').waitFor();
      await exact(page,'1–3 of 3 rules').waitFor();
      await sidebar.locator('button[aria-pressed=true]').getByText(/^3 published ·/).waitFor();
      for (const id of [target,twin]) {
        await button(sidebar,label+' · '+id+' 0 published · 0 drafts').waitFor();
      }
    }
    await selectRule(page,projectTitle).check();
    const dialog=await reviewCopy(page,project,target);
    const names=await destination(dialog).locator('option').allTextContents();
    for (const id of [target,twin]) assert.ok(names.includes(label+' · '+id));
    await dialog.getByText(/Copy 2 published rules/).waitFor();
    await exact(dialog,'src/**').waitFor();
    assert.equal(await dialog.getByText('Scope of change · '+testScope,{exact:true}).count(),2);
    const confirm=button(dialog,'Copy drafts');
    assert.ok(await confirm.isDisabled());
    const acknowledge=dialog.getByRole('checkbox',{name:/broaden their scope/});
    await acknowledge.check();
    await destination(dialog).selectOption(twin);
    assert.ok(!(await acknowledge.isChecked()) && await confirm.isDisabled());
    await destination(dialog).selectOption(target);
    await page.setViewportSize({width:320,height:680});
    if (openDrafts) await touchTargets(confirm,button(dialog,'Cancel'),destination(dialog),
      button(dialog,'Full action for '+taskTitle),acknowledge.locator('..'));
    if (fullReview) await readAction(page,{project,id:taskRule.id,revision:taskRule.revision,
      title:taskTitle,text:taskText,task:leaf});
    await fitsScreen(page);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await acknowledge.check();
    await copyDrafts(page,change,2,0);
    await page.setViewportSize(original);
    if (openDrafts) {
      const sidebar=region(page,'Your projects');
      await button(sidebar,label+' · '+target+' 0 published · 2 drafts').waitFor();
      await button(sidebar,label+' · '+twin+' 0 published · 0 drafts').waitFor();
    }
    const link=role(page,'link','Review drafts in '+label+' · '+target);
    const projectPath='/rules?project_id='+target;
    assert.equal(await link.getAttribute('href'),projectPath+(openDrafts?'&drafts=1':''));
    const copies=await sql`SELECT n.project_id,n.task_id,v.revision,v.state,v.title,v.applicability,v.change_scope,v.paths,b.body
      FROM rule_nodes n JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
      JOIN rule_bodies b ON b.digest=v.digest AND b.owner_id=n.owner_id
      WHERE n.owner_id='reviewer' AND n.project_id IN (${target},${twin})`;
    assert.equal(copies.length,2);
    for (const [name,body,paths] of [[taskTitle,taskText,[]],[projectTitle,projectText,['src/**']]]) {
      const row=copies.find(item=>item.title===name);
      assert.ok(row && row.project_id===target && row.task_id===null && row.state==='draft' && row.revision===1);
      assert.deepEqual([row.body,row.paths,row.applicability,row.change_scope],
        [body,paths,'When the task updates this project.',testScope]);
    }
    await link.click();
    await exact(region(page,'Project settings'),'0 published').waitFor();
    if (!openDrafts) await button(page,'2 drafts').click();
    const drafts=region(page,'Rules in scope');
    for (const title of [taskTitle,projectTitle]) await drafts.locator('summary').filter({hasText:title}).waitFor();
    if (openDrafts) {
      const scope=role(page,'combobox','Task in project');
      assert.equal(await scope.inputValue(),'');
      await page.reload();
      await drafts.locator('summary').filter({hasText:taskTitle}).waitFor();
      await page.goBack();
      await selectRule(page,taskTitle).waitFor();
      assert.equal(page.url(),source);
      await page.goForward();
      await drafts.locator('summary').filter({hasText:projectTitle}).waitFor();
      await button(page,'Back to activity').press('Enter');
      await scope.locator('option:checked').filter({hasText:'All project rules'}).waitFor({state:'attached'});
      await page.waitForURL(host+projectPath);
      for (const flag of ['0','1&drafts=1']) {
        await page.goto(source+'&drafts='+flag);
        await selectRule(page,taskTitle).waitFor();
        assert.equal(await drafts.count(),0);
      }
      console.log('Verified destination draft review on arrival, reload, history and return to all published rules.');
    }
  } finally {
    await page.setViewportSize(original);
    await sql`DELETE FROM projects WHERE id IN (${target},${twin}) AND owner_user_id='reviewer'`;
  }
  await page.goto(source);
  await selectRule(page,taskTitle).waitFor();
}

async function pagedCopy(page,sql,{id,target,change,rules,draft}) {
  const first=table(page).getByRole('rowheader').first().locator('h3');
  const firstTitle=await first.innerText();
  await selectRule(page,firstTitle).check();
  const pageSelection=role(page,'checkbox','Select rules on this page');
  assert.equal(await pageSelection.getAttribute('aria-checked'),'mixed');
  await expectVisibleAfter(button(page,'Next rules').click(),exact(page,'11–13 of 13 rules'));
  assert.ok(!(await pageSelection.isChecked()));
  await pageSelection.check();
  await exact(page,'4 selected · Limit 50').waitFor();
  const title=await first.innerText();
  const published=rules.find(rule=>rule.title===title);
  if (fullReview) {
    // Leave the first page's stale-publication test independent of this draft.
    await sql`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('reviewer',${hash(draft)},${draft})`;
    await sql`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
      SELECT owner_id,node_id,2,title,'draft',${hash(draft)},paths,'Pending review',applicability
      FROM rule_revisions WHERE node_id=${published.id} AND owner_id='reviewer' AND revision=1`;
  }
  await expectVisibleAfter(button(page,'Previous rules').click(),exact(page,'1–10 of 13 rules'));
  assert.ok(await selectRule(page,firstTitle).isChecked());
  const dialog=await reviewCopy(page,id,target);
  await dialog.getByText(/Copy 4 published rules/).waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(),0);
  if (fullReview) {
    await readAction(page,{...published,project:id,revision:1,latest:2});
    assert.ok(!(await dialog.innerText()).includes(draft));
  }
  await dialog.press('Escape');
  await dialog.waitFor({state:'hidden'});
  if (fullReview) await button(page,'Copy to project').and(page.locator(':focus')).waitFor();
  assert.ok(await selectRule(page,firstTitle).isChecked());
  await reviewCopy(page,id,target);
  await copyDrafts(page,change,4,0);
  if (fullReview) {
    const rows=await sql`SELECT v.digest FROM rule_nodes n JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
      WHERE n.project_id=${target} AND n.owner_id='reviewer' AND v.title=${title}`;
    assert.deepEqual([...rows],[{digest:published.digest}]);
    console.log('Verified project counts, lazy action review, keyboard focus and a published copy with a newer draft.');
  }
  await selectRule(page,firstTitle).check();
  await table(page).getByRole('checkbox').nth(1).check();
  await reviewCopy(page,id,target);
  await copyDrafts(page,change,1,1);
  await selectRule(page,firstTitle).check();
  await reviewCopy(page,id,target);
  await copyDrafts(page,change,0,1);
  if (openDrafts) {
    const sidebar=region(page,'Your projects');
    await button(sidebar,'Copied pages 0 published · 5 drafts').waitFor();
    // Publish one synthetic destination draft. A repeated copy must link
    // to the matching publication even while unrelated drafts still exist.
    const published=await sql`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,change_scope)
      SELECT v.owner_id,v.node_id,2,v.title,'published',v.digest,v.paths,'Reviewed',v.applicability,v.change_scope
      FROM rule_nodes n JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
      WHERE n.project_id=${target} AND n.owner_id='reviewer' AND v.title=${firstTitle} AND v.revision=1 RETURNING node_id`;
    assert.equal(published.length,1);
    await selectRule(page,firstTitle).check();
    await reviewCopy(page,id,target);
    await copyDrafts(page,change,0,1,true);
    assert.equal(await role(page,'link','Open project Copied pages').getAttribute('href'),'/rules?project_id='+target);
    if (refreshedCounts) {
      await button(sidebar,'Copied pages 1 published · 4 drafts').waitFor();
      await role(page,'link','Open project Copied pages').and(page.locator(':focus')).waitFor();
      console.log('Verified updated destination totals after a publication in another tab and a duplicate copy.');
    }
    console.log('Verified live draft counts and the published-only destination for duplicate copies.');
  }
  await selectRule(page,firstTitle).check();
  await reviewCopy(page,id,target);
  await sql`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,change_scope)
    SELECT v.owner_id,v.node_id,2,v.title,'published',v.digest,v.paths,'Newer revision',v.applicability,v.change_scope
    FROM rule_nodes n JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
    WHERE n.project_id=${id} AND n.owner_id='reviewer' AND v.title=${firstTitle} AND v.revision=1`;
  await change(page,button(dialog,'Copy drafts'),409);
  await page.getByText(/rule or its scope changed/).waitFor();
  assert.equal(await dialog.count(),0);
  const copies=await sql`SELECT v.state,v.revision FROM rule_nodes n JOIN rule_revisions v ON v.node_id=n.id AND v.owner_id=n.owner_id
    WHERE n.project_id=${target} AND n.owner_id='reviewer'`;
  assert.equal(copies.length,openDrafts?6:5);
  assert.equal(copies.filter(row=>row.revision===1 && row.state==='draft').length,5);
  if (openDrafts) assert.equal(copies.filter(row=>row.revision===2 && row.state==='published').length,1);
}

export async function checkPagination(page,sql,{host,project,change}) {
  const id=project+'-pages', repository='git:example.test/owner/'+id;
  const target=id+'-drafts';
  const draft='Do not display this pending edit for '+id;
  const rules=Array.from({length:13},(_,i)=>{
    const text='Perform step '+(i+1)+' for '+id+'.\n\n- **Check** the result.\n- Keep the complete action.';
    return { id: randomUUID(), title:'Phase '+i, text, digest: hash(text) };
  });
  await sql.begin(async tx=>{
    await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES(${id},${repository},'Paged project','reviewer')`;
    if (standardRules) await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES(${target},${repository+'-drafts'},'Copied pages','reviewer')`;
    for (const [i,rule] of rules.entries()) {
      await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
        VALUES(${rule.id},'reviewer',${id},${repository},'addition')`;
      await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('reviewer',${rule.digest},${rule.text})`;
      await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
        VALUES('reviewer',${rule.id},1,${rule.title},'published',${rule.digest},'[]','Review',${'When starting phase '+i+'.'})`;
    }
  });
  try {
    const rows=table(page).getByRole('rowheader');
    const previous=button(page,'Previous rules'), next=button(page,'Next rules');
    const limit=role(page,'combobox','Rules per page');
    const rowsAfter=async (action,label,count)=>{
      await expectVisibleAfter(action,exact(page,label));
      assert.equal(await rows.count(),count);
      return rows.allTextContents();
    };
    const first=await rowsAfter(page.goto(host+'/rules?project_id='+id),'1–10 of 13 rules',10);
    assert.ok(await previous.isDisabled());
    const second=await rowsAfter(next.press('Enter'),'11–13 of 13 rules',3);
    assert.ok(await next.isDisabled());
    assert.equal(new Set([...first,...second]).size,13);
    const all=await markdown(page,'Export Markdown','conditional-rules-'+id+'.md');
    assert.equal(all.match(/^### Statistics$/gm).length,13);
    for (const rule of rules) assert.ok(all.includes(rule.text));
    assert.deepEqual(await rowsAfter(previous.click(),'1–10 of 13 rules',10),first);
    await rowsAfter(limit.selectOption('25'),'1–13 of 13 rules',13);
    assert.equal(await next.count(),0);
    await rowsAfter(limit.selectOption('10'),'1–10 of 13 rules',10);
    await checkLayout(page,true);
    if (standardRules) await pagedCopy(page,sql,{id,target,change,rules,draft});
  } finally {
    await sql`DELETE FROM projects WHERE id IN (${id},${target}) AND owner_user_id='reviewer'`;
    await sql`DELETE FROM rule_bodies WHERE owner_id='reviewer' AND digest IN ${sql([...rules.map(r=>r.digest),hash(draft)])}`;
  }
}
