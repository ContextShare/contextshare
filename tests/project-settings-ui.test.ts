import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectFragments, renderHtml } from './render-html';
import { taskFixture } from './task-fixture';
import {
  projectLabels, projectScope, sessionAcceptsProject, taskAcceptsProject, taskProjectAssignment, unassignedTasks,
} from '../src/components/projects/assignment-options';
import * as assignmentReview from '../src/components/projects/assignment-review';
import { ProjectSettings } from '../src/components/projects/project-settings';
import { copyProjectIds, ProjectApprovalLink, ProjectDefinitions } from '../src/components/projects/project-definitions';
import { DefinitionEditor } from '../src/components/projects/definition-editor';
import * as componentSettings from '../src/lib/use-component-settings';
import { projectRulesHref, type ProjectSummary } from '../src/components/projects/types';
import type { SignedInUser } from '../src/lib/client-auth';
import { UnassignedWarning } from '../src/components/projects/unassigned-warning';
import { BoardGroups, UNASSIGNED_GROUP_KEY } from '../src/components/tasks/board/board-groups';
import { commitProjectTags } from '../src/components/tasks/board/project-tag-input';
import { ProjectPicker } from '../src/components/tasks/detail/project-picker';
import { buildForest } from '../src/components/tasks/board/forest';
import type { RowContext } from '../src/components/tasks/board/types';
import type { TaskItem } from '../src/lib/task-types';

afterEach(() => { vi.unstubAllGlobals(); });

function row(id:string, project_ids:string[], parent_id:string|null=null): TaskItem {
  return taskFixture({
    id, project_ids, parent_id, priority: null, position: 1,
    created_at: '2026-12-19', updated_at: '2026-12-19',
  });
}

describe('Project assignment review', () => {
  const {saveAssignmentBatches} = assignmentReview;
  const rows = ['a','b','c','d'].map(id => ({id}));

  it('requires a successful confirmation of exactly the selected task projects, in any order', () => {
    const {url, body, confirm} = taskProjectAssignment('task #1', ['a','b'], 'b');
    expect(url).toBe('/api/v1/tasks/task%20%231/projects');
    expect(body).toEqual({project_ids:['a','b'], primary_project_id:'b'});
    expect(() => confirm({success:true, project_ids:['b','a']})).not.toThrow();
    expect(() => taskProjectAssignment('task', [], null).confirm({success:true, project_ids:[]})).not.toThrow();
    for (const project_ids of [undefined, 'ab', ['a'], ['a','c'], ['a','a'], ['a','b','c']]) {
      expect(() => confirm({success:true, project_ids})).toThrow('did not confirm');
    }
    expect(() => confirm({project_ids:['a','b']})).toThrow('did not confirm');
  });

  it('counts verified sessions across batches while keeping skipped rows', async () => {
    const result = await saveAssignmentBatches(rows, {
      kind:'sessions', batchSize:2,
      async save([first, second]) { return {assigned:[first.id], skipped:[second.id]}; },
    }, () => true);
    expect(result).toEqual({failedIds:['b','d'], message:'2 assigned, 2 skipped. Review the remaining sessions.'});
  });

  it('stops on a rejected task and reports skipped, rejected and unattempted rows', async () => {
    const save = vi.fn().mockResolvedValueOnce({assigned:['a'], skipped:[]})
      .mockResolvedValueOnce({assigned:[], skipped:['b']}).mockResolvedValueOnce('Save rejected.');
    const result = await saveAssignmentBatches(rows, {kind:'tasks', batchSize:1, save}, () => true);
    expect(save).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      failedIds:['b','c','d'], message:'1 assigned. 1 changed or unavailable. Review the remaining tasks. Save rejected.',
    });
  });

  it.each([
    {assigned:['c'], skipped:[]},
    {assigned:['c','d'], skipped:['c']},
    {assigned:['c','a'], skipped:[]},
  ])('rejects an entire malformed session batch without losing earlier successes', async invalid => {
    const save = vi.fn().mockResolvedValueOnce({assigned:['a','b'], skipped:[]}).mockResolvedValueOnce(invalid);
    expect(await saveAssignmentBatches(rows, {kind:'sessions', batchSize:2, save}, () => true)).toEqual({
      failedIds:['c','d'], message:'2 assigned. Could not verify the last batch. Review the refreshed sessions before retrying.',
    });
  });

  it('does not submit another batch or publish a result when a review becomes inactive', async () => {
    let active = true;
    const save = vi.fn(async () => { active = false; return {assigned:['a'], skipped:[]}; });
    const options = {kind:'tasks' as const, batchSize:1, save};
    expect(await saveAssignmentBatches(rows, options, () => active)).toBeUndefined();
    expect(await saveAssignmentBatches(rows, options, () => active)).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('Project settings', () => {
  const user: SignedInUser = {user_id:'owner', display_name:'Owner', picture_url:null, is_admin:false,
    method:'oidc', session_expires_at:null, server_time:'2026-12-01'};
  const twins = [
    {id:'north',display_name:'Twin',canonical_key:'name:north'},
    {id:'south',display_name:'Twin',canonical_key:'name:south'},
    {id:'custom',display_name:'Twin · name:north',canonical_key:'name:custom'},
  ];

  it('reserves authored names before generating labels, including normalized and archived labels', () => {
    const expected = {north:'Twin · name:north (2)',south:'Twin · name:south',custom:'Twin · name:north'};
    for (const catalog of [twins,[...twins].reverse()]) {
      expect(Object.fromEntries(projectLabels(catalog))).toEqual(expected);
      expect(projectLabels(catalog,'choice').get('north')).toBe(expected.north);
    }
    const labels = projectLabels([...twins,
      {id:'next',display_name:'Ｔｗｉｎ  · NAME:north (2)',canonical_key:'name:next'},
      {id:'old',display_name:'Old',canonical_key:'name:old',archived:true},
      {id:'active',display_name:'Old · Archived',canonical_key:'name:active'},
    ]);
    expect(labels.get('north')).toBe('Twin · name:north (3)');
    expect(labels.get('old')).toBe('Old · Archived (2)');
    expect(labels.get('active')).toBe('Old · Archived');
  });

  it('assigns identical generated choices by project ID regardless of catalog order', () => {
    const choices = [
      {id:'a',name:'Twin',key:'name:north · name:main'},
      {id:'b',name:'Twin · name:north',key:'name:main'},
    ];
    for (const catalog of [choices,[...choices].reverse()]) {
      expect(Object.fromEntries(projectLabels(catalog,'choice'))).toEqual({
        a:'Twin · name:north · name:main',b:'Twin · name:north · name:main (2)',
      });
    }
  });

  it('keeps project links and controls distinct after filtering without changing editable names', () => {
    const projects: ProjectSummary[] = twins.map(row => ({
      ...row,editable:row.id!=='south',owner_user_id:'owner',archived:false,description:null,git_remotes:[],
      session_count:0,workspace_count:0,device_kinds:[],last_activity_at:null,updated_at:'2026-12-01',
    }));
    const snapshot = {projects,current:()=>true};
    const review = vi.spyOn(assignmentReview,'useAssignmentReview');
    const enabled = vi.spyOn(componentSettings,'useComponentEnabled').mockReturnValue(true);
    const render = (term='') => {
      review.mockReturnValue({
        snapshot,busy:false,assign:async()=>undefined,target:'',choose:vi.fn(),term,
        toolbar:{query:term,search:vi.fn(),choose:vi.fn(),busy:false,reload:vi.fn(),notice:undefined,error:''},
      });
      return renderHtml(ProjectDefinitions,{user});
    };
    try {
      const html = render();
      expectFragments(html,'>Twin · name:north (2)</a>','>Twin · name:south</a>','>Twin · name:north</a>',
        'aria-label="View Twin · name:south"','aria-label="Select Twin · name:north"','href="/projects/custom#definition"');
      const filtered = render('twin · name:north (2)');
      expectFragments(filtered,'href="/projects/north#definition"','href="/rules?project_id=north"',
        'aria-label="Select Twin · name:north (2)"','aria-label="Rules for Twin · name:north (2)"',
        'aria-label="Approval previews for Twin · name:north (2)"','aria-label="Edit Twin · name:north (2)"');
      expect(filtered).not.toContain('/projects/custom');
      expect(filtered).not.toContain('/projects/south');
      expect(projects.map(p=>p.display_name)).toEqual(['Twin','Twin','Twin · name:north']);
    } finally { review.mockRestore(); enabled.mockRestore(); }
  });

  it('links eligible owners to new task rules for the exact project', () => {
    const project = {id:'project #1', editable:true, owner_user_id:'owner', archived:false} as ProjectSummary;
    expect(projectRulesHref(project,user)).toBe('/rules?project_id=project%20%231');
    expect(projectRulesHref({...project,archived:true},user)).toBeNull();
    expect(projectRulesHref({...project,editable:false},user)).toBeNull();
    expect(projectRulesHref(project,{...user,method:'recovery'})).toBeNull();
    expect(projectRulesHref(project,{...user,method:'break_glass',is_admin:true})).toBeNull();
    expect(projectRulesHref({...project,owner_user_id:'other'},{...user,is_admin:true})).toBeNull();
    expect(projectRulesHref({...project,owner_user_id:null},{...user,is_admin:true})).toBe('/rules?project_id=project%20%231');
  });

  it('separates task review from definitions and unassigned recordings', () => {
    const html=renderHtml(ProjectSettings, {user});
    expectFragments(html, 'Project definitions', 'Unassigned sessions', 'Search unassigned tasks');
    expect(html).not.toContain('Search unassigned sessions');
  });

  it('rejects every selected project without copying IDs from a stale account', async () => {
    const writeText = vi.fn();
    vi.stubGlobal('navigator', {clipboard:{writeText}});
    const result = await copyProjectIds([{id:'second'}, {id:'first'}], () => false);
    expect(writeText).not.toHaveBeenCalled();
    expect(result).toEqual({
      failedIds:['second','first'], keepSelection:true, message:expect.stringContaining('sign-in changed'),
    });
  });

  it('only confirms a copy if the project review is still current when the clipboard finishes', async () => {
    let current = true;
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { current = false; });
    vi.stubGlobal('navigator', {clipboard:{writeText}});
    const rows = [{id:'second'}, {id:'first'}];
    expect(await copyProjectIds(rows, () => current)).toEqual({keepSelection:true, message:'Copied 2 project IDs.'});
    expect(writeText).toHaveBeenCalledWith('second\nfirst');
    expect(await copyProjectIds(rows, () => current)).toMatchObject({
      failedIds:['second','first'], message:expect.stringContaining('sign-in changed'),
    });
  });

  it('links only active owned projects to private approval folders from settings and project detail', () => {
    const project = {id:'project:one',display_name:'Example',editable:true,owner_user_id:'owner',archived:false} as ProjectSummary;
    const render = (row=project,account=user) => [
      renderHtml(ProjectApprovalLink, {project:row,user:account}),
      renderHtml(DefinitionEditor, {user:account,reload:async()=>true,detail:{
        project:{...row,aliases:[]},revision:'1',sessions:[],conflicts:[],workspaces:[],
      }}),
    ];
    const hidden = (pages:string[]) => pages.forEach(html=>expect(html).not.toContain('approval_folder='));
    hidden(render());
    const enabled = vi.spyOn(componentSettings,'useComponentEnabled');
    try {
      for (const only of ['contextapproval','contextartifacts']) {
        enabled.mockImplementation(id=>id===only);
        hidden(render());
      }
      enabled.mockImplementation(id=>id==='contextapproval' || id==='contextartifacts');
      for (const html of render()) expect(html).toContain('href="/artifacts?approval_folder=all&amp;project_id=project%3Aone"');
      expect(render()[0]).toContain('aria-label="Approval previews for Example"');
      hidden(render({...project,archived:true}));
      hidden(render({...project,editable:false}));
      hidden(render(project,{...user,method:'recovery'}));
      hidden(render(project,{...user,user_id:'admin',is_admin:true,method:'break_glass'}));
      for (const owner_user_id of ['other',null]) hidden(render({...project,owner_user_id},{...user,is_admin:true}));
    } finally { enabled.mockRestore(); }
  });

  it('warns only about tasks missing all project links, independent of category and primary', () => {
    const loose={...row('loose',[]),topic_id:'top'};
    const multi=row('multi',['p1','p2']);
    const warn=(tasks:TaskItem[]) => renderHtml(UnassignedWarning, {tasks});
    expect(unassignedTasks([loose,multi])).toEqual([loose]);
    expect(warn([multi])).toBe('');
    expect(warn([loose,multi])).toContain('1 task has');
    expect(warn([loose])).toContain('href="/settings#projects"');
  });

  it('keeps children under their parent by category and shows them under each matching project', () => {
    const tasks=[
      {...row('First root',[]),topic_id:'work',session_count:1,current_turns:3,expected_turns:6,progress:0.5},
      {...row('Tagged child',['p1','p2'],'First root'),session_count:2},
      row('Loose task',[]),
      {...row('Second root',[]),topic_id:'work'},
    ];
    const projects=['p1','p2'].map(id=>({id,canonical_key:id,display_name:'Twin'}));
    const categories=['work','empty'].map(id=>({id,title:id,open_count:0,completed_count:0}));
    const render=(view:'category'|'project',collapsed=true) => renderHtml(BoardGroups, {
      view, chronological:false, forest:buildForest(tasks), allTasks:tasks, categories, selectedKey:null,
      state:{collapsed:{'First root':collapsed},selectedId:null,rowProps:{projects} as RowContext},
      onSelectCategory:vi.fn(),onRenameCategory:vi.fn(),onDropCategory:vi.fn(),
    });
    // A task has its own disclosure for sessions and turns inside its group.
    const group=(html:string,id:string) => html.split('data-board-group="').find(part=>part.startsWith(id+'"')) ?? '';
    const project=render('project');
    expect(project.match(/>Tagged child</g)).toHaveLength(2);
    expect(project).not.toContain('First root');
    expect(project).not.toContain('Loose task');
    for(const id of ['p1','p2']) expectFragments(group(project,id),'href="/projects/'+id+'#definition"',
      'Project settings for Twin · '+id,'>Tagged child<','title="Twin · p1, Twin · p2"');
    const collapsed=render('category');
    expect(collapsed).not.toContain('Tagged child');
    expectFragments(group(collapsed,'work'),'3 sessions','1 directly linked and 2 in subtasks.','50% of target');
    const category=render('category',false);
    expect(category).not.toContain('#definition');
    expect(category.match(/>Tagged child</g)).toHaveLength(1);
    expectFragments(group(category,'empty'), '>empty</span>', '0 tasks', 'No tasks.');
    expectFragments(group(category,UNASSIGNED_GROUP_KEY), '>Unassigned</span>', '1 task', '>Loose task<');
    expect(group(category,'work')).toMatch(/>work<.*2 tasks.*>First root<.*1 session.*>Tagged child<.*2 sessions.*>Second root</);
  });

  it('distinguishes duplicate names across the full catalog without guessing a project from a pasted name', async () => {
    const projects=[
      {id:'p1',display_name:'Twin',canonical_key:'name:north'},
      {id:'p2',display_name:'twin',canonical_key:'name:south'},
      {id:'p3',display_name:'Solo',canonical_key:'name:solo'},
      {id:'p4',display_name:'Old',canonical_key:'name:old',archived:true},
    ];
    const picker=renderHtml(ProjectPicker,{task:row('picker',['p1','p2','p3','p4']),projects,busy:false,onSave:vi.fn()});
    expectFragments(picker,'Twin · name:north','twin · name:south','>Solo<','Old · Archived');
    expect(picker).not.toContain('name:solo');
    const save=vi.fn();
    expect(await commitProjectTags(row('new',[]),projects,'Twin',save)).toEqual({token:'Twin',create:undefined});
    expect(save).not.toHaveBeenCalled();
    const assignments=projects.map(({id,display_name:name,canonical_key:key})=>({id,name,key}));
    const labels=projectLabels(assignments);
    expect(labels.get('p1')).toBe('Twin · name:north');
    expect(labels.get('p2')).toBe('twin · name:south');
    const devices=assignments.slice(0,2).map(p=>({...p,maintenance_device_id:'same-device'}));
    const local=projectLabels(devices);
    expect(local.get('p1')).toBe('Twin · same-device · p1');
    expect(local.get('p2')).toBe('twin · same-device · p2');
    const choices=projectLabels(devices,'choice');
    expect(choices.get('p1')).toBe('Twin · same-device · Local only · All local drives · p1');
    expect(choices.get('p2')).toBe('twin · same-device · Local only · All local drives · p2');
  });

  it('limits maintenance choices to the reviewed project even if different accounts share a device name', () => {
    const local={id:'p1',maintenance_device_id:'win-one'};
    const session={device_id:'win-one',maintenance_project_id:local.id};
    expect(projectScope(local)).toBe('win-one · Local only · All local drives');
    expect(sessionAcceptsProject(session,local)).toBe(true);
    expect(sessionAcceptsProject({...session,device_id:null},local)).toBe(false);
    expect(sessionAcceptsProject({...session,device_id:'linux-two'},local)).toBe(false);
    expect(sessionAcceptsProject({...session,maintenance_project_id:'p2'},local)).toBe(false);
    expect(taskAcceptsProject({maintenance_project_ids:['p1']},local)).toBe(true);
    expect(taskAcceptsProject({maintenance_project_ids:['p2']},local)).toBe(false);
    expect(taskAcceptsProject({},local)).toBe(false);
    expect(taskAcceptsProject({}, {id:'p2'})).toBe(true);
    expect(taskAcceptsProject({}, {id:'p2',archived:true})).toBe(false);
  });

  it('saves one replacement for a paste and keeps its primary, pending creation and unresolved names', async () => {
    const projects = ['Current','Alpha','Beta','Twin','Twin','First PC','Second PC','Wrong PC','Archived']
      .map((display_name,i) => ({id:String(i), display_name, canonical_key:String(i),
        maintenance_device_id: display_name.endsWith('PC') ? String(i) : null, archived: i===8}));
    const task = {...row('task',['0']), project:projects[0], maintenance_project_ids:['5','6']};
    const save = vi.fn(async () => true);
    const result = await commitProjectTags(task, projects,
      ' alpha, New Name, Twin, current, First PC, Second PC, Wrong PC, Archived, Another, alpha, Beta', save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(['0','1','5','2'],'0');
    expect(task.project_ids).toEqual(['0']);
    expect(result).toEqual({create:'New Name', token:'Twin, Second PC, Wrong PC, Archived, Another'});
  });

  it('skips duplicate assignments and keeps the original selection available after a failed paste', async () => {
    const projects = ['One','Two','Three'].map(id => ({id,display_name:id,canonical_key:id}));
    const task = row('task',['One','Two']);
    const save = vi.fn(async () => false);
    await commitProjectTags(task, projects, 'One, two, ,', save);
    expect(save).not.toHaveBeenCalled();
    expect(await commitProjectTags(task, projects, 'Three, Pending', save)).toBeNull();
    expect(save).toHaveBeenCalledWith(['One','Two','Three'],null);
    expect(task.project_ids).toEqual(['One','Two']);
    await commitProjectTags(row('new',[]), projects, 'Two, One', save);
    expect(save).toHaveBeenLastCalledWith(['Two','One'],'Two');
  });
});
