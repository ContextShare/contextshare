import { describe, expect, it } from 'vitest';
import { buildForest, splitBranches, visibleSessionCount } from '../src/components/tasks/board/forest';
import type { TaskItem } from '../src/lib/task-types';

function task(id: string, parent_id: string | null, last_activity_at: string): TaskItem {
  return {
    id,
    parent_id,
    topic_id: null,
    topic_title: null,
    title: id,
    description: null,
    completed: false,
    completed_at: null,
    priority: null,
    expected_turns: null,
    due_at: null,
    position: 0,
    created_at: last_activity_at,
    updated_at: last_activity_at,
    last_activity_at,
    project: null,
    project_ids: [],
    subtask_count: 0,
    session_count: 0,
    current_turns: 0,
    progress: null,
  };
}

describe('projects task forest', () => {
  it('counts all nested sessions only while a row is collapsed', () => {
    const root = { ...task('root', null, ''), session_count: 2 };
    const child = task('child', 'root', '');
    const leaf = { ...task('leaf', 'child', ''), session_count: 3 };
    const done = { ...task('done', 'root', ''), session_count: 1, completed: true };
    const other = { ...task('other', null, ''), session_count: 10 };
    const { children } = buildForest([leaf, done, root, child, other]);

    expect(visibleSessionCount(root, children, true)).toBe(6);
    expect(visibleSessionCount(root, children, false)).toBe(2);
    expect(visibleSessionCount(child, children, true)).toBe(3);
    expect(visibleSessionCount(child, children, false)).toBe(0);
    expect(visibleSessionCount(leaf, children, true)).toBe(3);
  });

  it('keeps mixed branches intact and orders open siblings first',()=>{
    const done=(id:string,parent:string|null)=>({...task(id,parent,''),completed:true});
    const {activeForest,archivedForest}=splitBranches([done('root',null),done('closed','root'),task('open','root',''),done('archive',null)]);
    expect(activeForest.roots.map(t=>t.id)).toEqual(['root']);
    expect(activeForest.children.get('root')?.map(t=>t.id)).toEqual(['open','closed']);
    expect(archivedForest.roots.map(t=>t.id)).toEqual(['archive']);
    const dates=splitBranches([done('root',null),done('closed','root'),task('open','root','')],true);
    expect(dates.activeForest.children.get('root')?.map(t=>t.id)).toEqual(['closed','open']);
  });
  it('keeps a recent active parent visible while its children stay available to collapse', () => {
    const forest = buildForest([
      task('child', 'parent', '2026-11-30T19:00:00Z'),
      task('parent', null, '2026-11-30T19:00:00Z'),
      task('other', null, '2026-11-29T19:00:00Z'),
    ]);
    expect(forest.roots.map((item) => item.id)).toEqual(['parent', 'other']);
    expect(forest.children.get('parent')?.map((item) => item.id)).toEqual(['child']);
  });

  it('promotes an orphaned active child when its completed parent is not in the active list', () => {
    const forest = buildForest([task('child', 'completed-parent', '2026-11-30T19:00:00Z')]);
    expect(forest.roots.map((item) => item.id)).toEqual(['child']);
  });
});
