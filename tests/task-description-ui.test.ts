import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checklistCounts, TaskDescription } from '../src/components/tasks/detail/task-description';
import { descriptionSnapshots, TaskDescriptionHistory } from '../src/components/tasks/detail/task-description-history';
import { TaskVersionHistory } from '../src/components/tasks/detail/task-version-history';

describe('Task descriptions', () => {
  beforeAll(() => { vi.stubGlobal('React', React); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('recognizes checklist lines with CRLF, indentation, optional bullets and mixed case', () => {
    expect(checklistCounts('[ ] Pending\r\n[x] Done\r  - [ ] Pending\n* [X] Complete\n\t+ [x]\tAnother'))
      .toEqual({open:2,finished:3});
    expect(checklistCounts('[]\nEmbedded [x] ignored\n[?] unknown\n[x](link)\n[ ]label\n[  ]\n> [ ] quoted'))
      .toEqual({open:0,finished:0});
    expect(checklistCounts('')).toEqual({open:0,finished:0});
  });

  it('shows a full editable checklist, escapes input and withholds the Rules link before authorization', () => {
    const stored = '[x] First\n[ ] <script>literal</script>\n[ ] Last';
    const html = renderToStaticMarkup(React.createElement(TaskDescription, {id:'task',stored,onSave:async () => true}));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Collapse description');
    expect(html).toContain('2 open');
    expect(html).toContain('1 finished');
    expect(html).toContain('&lt;script&gt;literal&lt;/script&gt;');
    expect(html).not.toContain('View task rules');
    expect(html).not.toContain('View task files');
    expect(html).not.toContain('readonly');
  });

  it('leaves a plain short description unexpanded and without false action counts', () => {
    const html = renderToStaticMarkup(React.createElement(TaskDescription, {
      id:'task', stored:'Mention [ ] in prose.', onSave:async () => true,
    }));
    expect(html).toContain('Mention [ ] in prose.');
    expect(html).not.toContain('Action items');
    expect(html).not.toContain('Collapse description');
  });

  it('offers separate history buttons without exposing private text or write controls', () => {
    const history = renderToStaticMarkup(React.createElement(TaskDescriptionHistory,{taskId:'sensitive-id'}));
    const task = renderToStaticMarkup(React.createElement(TaskVersionHistory,{
      taskId:'sensitive-id',updatedAt:'private time',disabled:false,onSaved:async()=>{},
    }));
    expect(history).toContain('Task description history');
    expect(task).toContain('Task version history');
    for (const trigger of [history,task]) {
      expect(trigger).toContain('<button');
      expect(trigger).toContain('aria-haspopup="dialog"');
      expect(trigger).not.toMatch(/sensitive-id|private time|<textarea|<dialog|<details|Restore this|Apply this description|Apply task version|Edit task/);
    }
  });

  it('keeps original, repeated and deleted descriptions, marking only the actual latest version', () => {
    const change = (id:string,previous:string|null,saved:string|null)=>({id,actor:'owner',created_at:'2026-12-20',previous,saved});
    const recent = {changes:[change('c','B','A'),change('b','A','B')],next:'b'};
    const first = descriptionSnapshots(recent,true,'A');
    expect(first.next).toBe('b');
    expect(first.items.map(item=>[item.id,item.current,item.text])).toEqual([['c',true,'A'],['b',false,'B']]);
    expect(descriptionSnapshots(recent,true,'Another').items.some(item=>item.current)).toBe(false);
    const older = {changes:[change('a',null,'A')],next:null};
    const second = descriptionSnapshots(older,false,'A');
    expect(second.items.map(item=>[item.id,item.current,item.text])).toEqual([['a',false,'A'],['a-before',false,'']]);
    expect(descriptionSnapshots({changes:[change('d','A',null)],next:null},true,'').items[0])
      .toMatchObject({text:'',current:true});
    expect(descriptionSnapshots({changes:[],next:null},true)).toEqual({items:[],next:null});
  });
});
