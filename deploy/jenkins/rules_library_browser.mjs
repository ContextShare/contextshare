import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { role, button, region, text as exact, fitsScreen, hash, help, expectVisibleAfter } from './browser_fixture.mjs';

const table = page => role(page,'table','Published rules');

export async function checkLayout(page) {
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
  for (const heading of ['Action','Condition','Triggered','Applied','Reads','Last activity']) {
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

export async function checkPagination(page,sql,{host,project}) {
  const id=project+'-pages', repository='git:example.test/owner/'+id;
  const rules=Array.from({length:13},(_,i)=>{
    const text='Perform step '+(i+1)+' for '+id+'.\n\n- **Check** the result.\n- Keep the complete action.';
    return { id: randomUUID(), text, digest: hash(text) };
  });
  await sql.begin(async tx=>{
    await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES(${id},${repository},'Paged project','reviewer')`;
    for (const [i,rule] of rules.entries()) {
      await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
        VALUES(${rule.id},'reviewer',${id},${repository},'addition')`;
      await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('reviewer',${rule.digest},${rule.text})`;
      await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
        VALUES('reviewer',${rule.id},1,${'Phase '+i},'published',${rule.digest},'[]','Review',${'When starting phase '+i+'.'})`;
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
    await checkLayout(page);
  } finally {
    await sql`DELETE FROM projects WHERE id=${id} AND owner_user_id='reviewer'`;
    await sql`DELETE FROM rule_bodies WHERE owner_id='reviewer' AND digest IN ${sql(rules.map(r=>r.digest))}`;
  }
}
