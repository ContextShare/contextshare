import { describe, expect, it } from 'vitest';
import type { ForestTask, StatsForest } from '../src/lib/stats-forest';
import { clampCamera, fit, makeModel, projectsOf, scaleAt } from '../src/components/stats/forest/model';

function task(id: string, parent_id: string | null = null, completed = false, project?: string): ForestTask {
  return {id, title: id, parent_id, completed, updated_at:'2026-01-01T00:00:00.000Z', session_count: 0,
    projects: project ? [{id:project, name:project}] : []};
}
const data: StatsForest = {
  tasks: [task('root'),task('done','root',true),task('open','root'),task('reopened','done',false,'X'),
    task('elsewhere', null, true,'Y'),task('third')],
  references: [
    {from:'root',to:'reopened',type:'inherited_brief',revision:3},
    {from:'third',to:'elsewhere',type:'linked_session',revision:null},
    {from:'open',to:'done',type:'linked_session',revision:null},
  ],
};

describe('Stats task forest interactions', () => {
  it('filters by project without losing its roots or attaching out-of-view links', () => {
    expect(projectsOf(data.tasks)).toEqual([['X','X'],['Y','Y']]);
    const model = makeModel(data,'X');
    expect(model.nodes.map(n => n.task.id)).toEqual(['root','done','reopened']);
    expect(model.children.get('done')).toEqual(['reopened']);
    expect(model.references).toEqual([data.references[0]]);
    expect(model.links.get('reopened')).toEqual([data.references[0]]);
    expect(model.byId.get('root')?.y).toBe(0);
    expect(model.byId.get('done')!.y).toBeGreaterThan(0);
    expect(model.byId.get('reopened')!.y).toBeLessThan(0);
  });
  it('routes references separately from solid hierarchy even between tasks in the same column', () => {
    const model = makeModel(data,'');
    expect(model.wires).toHaveLength(6);
    expect(model.wires.every(w => w.path.startsWith('M') && !/NaN|undefined|Infinity/.test(w.path))).toBe(true);
    expect(model.wires.filter(w => w.reference)).toHaveLength(3);
    const size = {width:300,height:410};
    const view = fit(model,size);
    expect(model.width*view.zoom).toBeLessThanOrEqual(size.width+.01);
    expect(model.height*view.zoom).toBeLessThanOrEqual(size.height+.01);
    expect(fit(model,size,true).zoom).toBeGreaterThan(view.zoom);
    expect(clampCamera({...view,x:-999999,y:999999},model)).toMatchObject({
      x:model.center-model.width/2,y:model.height/2});
  });
  it('retains the task under the cursor on zoom and handles empty projects', () => {
    const view = {x:50, y:23, zoom:.75};
    const point = {x:95,y:-32};
    const next = scaleAt(view,1.25,point,.35);
    for (const dim of ['x','y'] as const) {
      expect(view[dim]+point[dim]/view.zoom).toBeCloseTo(next[dim]+point[dim]/next.zoom);
    }
    expect(makeModel(data,'other').nodes).toEqual([]);
    expect(makeModel(data,'other').references).toEqual([]);
  });
});
