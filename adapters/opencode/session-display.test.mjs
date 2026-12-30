import assert from 'node:assert/strict';
import test from 'node:test';
import { panelEntries, panelSettings, projectMenu, rowAction, sessionTime } from './session-manager/lib/session-manager-display.ts';

test('settings preserve field order, action IDs, protected token and independent pending counts', () => {
  const settings = (total, unpushed) => panelSettings({
    config: {baseURL:'https://example.invalid', scopedToken:'fixture', exportDir:''}, exportDir:'/archives',
    syncConfig: {directory:'/sync', mode:'auto'}, counts: {total, imported:3, empty:1}, rescanMinutes:10, unpushed,
  });
  const fields = settings(6, 3);
  assert.deepEqual(fields.map(f => f.key), ['sync.directory','sync.mode','sync-directory','scan','import-all',
    'exportDir','archive-all','import-archive','baseURL','scopedToken','export-all']);
  assert.deepEqual(fields.filter(f => f.secret).map(f => f.key), ['scopedToken']);
  assert.deepEqual(fields.filter(f => f.expanded).map(f => f.key), ['sync.directory','import-all','exportDir','baseURL']);
  for (const field of fields.filter(f => f.type === 'action')) assert.equal(field.action, field.key);
  assert.equal(fields[5].placeholder, '/archives');
  assert.equal(fields[4].label, 'Import 2 pending sessions');
  assert.equal(fields[10].label, 'Push 3 sessions to PCP');
  assert.equal(settings(4, 0)[4].label, 'Import pending sessions');
  assert.equal(settings(4, 0)[10].label, 'Push sessions to PCP');
});

test('project menu excludes self and passes the complete folder URL to the selected project', async () => {
  const targets = [{value:'one', label:'One'}, {value:'two', label:'Two'}];
  const menu = projectMenu({id:'one', name:'One'}, targets);
  assert.deepEqual(menu.map(m => m.action), ['open-project','rename-project','add-directory','merge-project']);
  assert.deepEqual(menu[3].options, [targets[1]]);
  assert.equal(menu[1].value, 'One');
  const add = rowAction('Add folder', 'Missing folder', (id, url) => id + ' ' + url);
  await assert.rejects(add.run('one='), /Missing folder/);
  assert.equal(await add.run(menu[2].input + '=https://example.invalid/?a=b'), 'one https://example.invalid/?a=b');
});

test('one index snapshot drives project totals and newest-first review, including empty and unowned rows', () => {
  const projects = [{id:'one', worktree:'C:/code', directories:['/extra']}];
  const entry = (modified, directory, extra) => ({modified, directory, fingerprint:'now', ...extra});
  const { backlog, review } = panelEntries(projects, [
    entry(1, 'c:\\CODE\\'), entry(4, '/other', {conflict:'grown', imported:{projectID:'one'}}),
    entry(5, '/extra', {missing:true}), entry(3, '/extra', {emptyAt:'now'}), entry(2, '/other'),
  ]);
  assert.deepEqual(backlog.get('one'), {pending:1, conflicts:1, imported:0});
  assert.deepEqual(review.map(e => e.modified), [4,3,2,1]);
  assert.deepEqual(panelEntries(projects, []).review, []);
  assert.equal(sessionTime('2026-12-30T09:04:30-06:00'), '2026-12-30 15:04');
});
