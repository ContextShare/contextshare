import { describe, expect, it } from 'vitest';
import type { ForestTask, StatsForest } from '../src/lib/stats-forest';
import { card, clampCamera, fit, makeModel, markerSize, pitch, point, projectsOf, scaleAt } from '../src/components/stats/forest/model';
import { hitTask, sceneFor, wireIndices } from '../src/components/stats/forest/scene';
import { bindingLabel } from '../src/components/stats/forest/bindings';

function task(id: string, parent_id: string | null = null, completed = false, project?: string): ForestTask {
  return {id, title: id, parent_id, completed, updated_at:'2026-01-01T00:00:00.000Z', session_count: 0, health: 'unmeasured', round_count: null,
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
  it('distinguishes excluded sessions, empty tasks and descendant work across project filters', () => {
    const empty = {direct:0,unowned:0,archived:0,group:0,key_elsewhere:false};
    const root = {...task('parent',null,true,'X'), binding:empty};
    const imported = {...task('mirror','middle',true,'Y'),binding:{...empty,direct:2,unowned:2}};
    const model = makeModel({tasks:[root,task('middle','parent'),imported],references:[]},'X');
    expect(model.nodes).toHaveLength(1);
    expect(bindingLabel(root,model.recordedBelow.has(root.id))).toBe('Sessions in descendants only');
    expect(bindingLabel(imported,false)).toBe('Bound outside personal Stats');
    expect(bindingLabel({...root,binding:{...empty,key_elsewhere:true}},false)).toBe('Matching session elsewhere');
    expect(bindingLabel(root,false)).toBe('No session found');
    expect(bindingLabel(task('private'),false)).toBe('No personal sessions');
    expect(bindingLabel({...task('unmeasured'),session_count:1},false)).toBeNull();
  });
  it('uses a point per descendant, expanding only the selected one without moving its neighbors', () => {
    const initial = makeModel(data,'');
    const expanded = makeModel(data,'','done');
    expect(initial.nodes).toEqual(expanded.nodes);
    for (const n of initial.nodes) {
      expect(markerSize(n)).toBe(n.depth ? point : card);
      expect(markerSize(n,'done')).toBe(n.depth && n.task.id!=='done' ? point : card);
    }
    expect(pitch.x/2).toBeGreaterThan(point.width);
    expect(pitch.x).toBeLessThan(card.width);
    const done = initial.byId.get('done')!;
    const camera = {x:done.x,y:done.y,zoom:1};
    const size = {width:600,height:400};
    const withinCard = {x:350,y:200};
    expect(hitTask(initial.nodes,camera,size,withinCard)).toBeUndefined();
    expect(hitTask(expanded.nodes,camera,size,withinCard,'done')).toBe(expanded.byId.get('done'));
    const path = (model: typeof initial) => model.wires.find(w => w.from==='root' && w.to==='done')!.path;
    expect(path(initial)).toMatch(new RegExp(' V'+(done.y-point.height/2)+'$'));
    expect(path(expanded)).toMatch(new RegExp(' V'+(done.y-card.height/2)+'$'));
  });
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
      x:model.center-model.width/2,y:model.middle+model.height/2});
  });
  it('fills the available height for an asymmetric tree without clipping cards', () => {
    const model = makeModel(data,'X');
    const size = {width:1050,height:465};
    const view = fit(model,size);
    expect(view.y).toBe(-pitch.y);
    expect(view.zoom).toBeCloseTo(size.height/(5*pitch.y+point.height+56));
    for (const n of model.nodes) {
      expect((Math.abs(n.y-view.y)+card.height/2)*view.zoom).toBeLessThan(size.height/2);
    }
    const branch = makeModel({tasks:[task('one'),task('two','one'),task('three','two')],references:[
      {from:'one',to:'two',type:'inherited_brief',revision:1},
      {from:'one',to:'two',type:'source_session',revision:null},
      {from:'one',to:'two',type:'linked_session',revision:null},
      {from:'one',to:'three',type:'inherited_brief',revision:1},
    ]},'');
    expect(new Set(branch.wires.map(w=>w.path)).size).toBe(6);
    expect(new Set(branch.wires.filter(w=>w.from==='one' && w.to==='two')
      .map(w=>w.path.split(' C')[0])).size).toBe(4);
  });
  it('supports a dense overview with hit testing and bounded neighborhoods on zoom', () => {
    const tasks = Array.from({length:1101}, (_,i) => task('task-'+i, i ? 'task-0' : null));
    const references = tasks.slice(1).map(n=>({from:'task-0',to:n.id,type:'inherited_brief' as const,revision:2}));
    const model = makeModel({tasks,references},'');
    const size = {width:960,height:440};
    const fitted = fit(model,size);
    const full = sceneFor(model,fitted,size);
    expect(full.overview).toBe(true);
    expect(full.visible.length).toBe(tasks.length);
    expect(Array.from(wireIndices(model,full.near))).toHaveLength(2200);
    const target = model.byId.get('task-0')!;
    const point = {x:size.width/2,y:size.height/2+(target.y-fitted.y)*fitted.zoom};
    expect(hitTask(full.near,fitted,size,point)).toBe(target);
    expect(hitTask(full.near,fitted,size,{x:0,y:0})).toBeUndefined();
    const closeup = sceneFor(model,{x:model.byId.get('task-1')!.x, y:0, zoom:1},size);
    expect(closeup.overview).toBe(false);
    // With a 28px minimum pitch, a 480px half-screen plus the card
    // margin can contain up to 25 points along the left edge.
    expect(closeup.near.length).toBeGreaterThan(10);
    expect(closeup.near.length).toBeLessThanOrEqual(25);
    const localWires = Array.from(wireIndices(model,closeup.near));
    expect(localWires).toHaveLength(closeup.near.length*2);
    expect(Array.from(wireIndices(model,[target,closeup.near[0]]))).toHaveLength(2200);
  });
  it('fits measured siblings on a phone and reclaims room after closing a card', () => {
    const tasks = [task('root'), ...[90,10,90,70,15,65,70,1].map((round_count,i) =>
      ({...task('s'+i,'root'),round_count})),{...task('child','s0'),round_count:0}];
    const source = {tasks,references:[]};
    const model = makeModel(source,'');
    expect(model.byId.get('s0')!.y).toBeCloseTo(-1.9*pitch.y);
    expect(model.byId.get('s1')!.y).toBeCloseTo(-1.1*pitch.y);
    expect(model.byId.get('child')!.y).toBe(-3*pitch.y);
    expect(model.width).toBeLessThan(440);
    for (const task of tasks) {
      const selected = task.id;
      const expanded = makeModel(source,'',selected);
      expect(expanded.byId.get(selected)).toEqual(model.byId.get(selected));
      for (const node of expanded.nodes) {
        const shape = markerSize(node,selected);
        for (const other of expanded.nodes) {
          if (node===other) continue;
          const neighbor = markerSize(other,selected);
          const x = Math.abs(node.x-other.x), y = Math.abs(node.y-other.y);
          expect(x >= (shape.width+neighbor.width)/2+4 || y >= (shape.height+neighbor.height)/2+4).toBe(true);
        }
      }
    }
    expect(makeModel({...source,tasks:[...tasks].reverse()},'').nodes).toEqual(model.nodes);
  });
  it('starts close to the root of the most recent work on a phone', () => {
    const tasks = [task('another'),task('root'),task('first','root'),task('done','root',true),
      {...task('second','first'),updated_at:'2026-02-10T12:00:00Z'}];
    const model = makeModel({tasks,references:[]},'');
    const view = fit(model,{width:286,height:360},true);
    expect(view.x).toBe(model.byId.get('root')!.x);
    expect(view.y).toBe(0);
    expect(card.width*view.zoom).toBeGreaterThan(150);
  });
  it('keeps the longest first generation in view on short phone and landscape screens', () => {
    const tasks = [task('root'),{...task('a','root'),round_count:120,updated_at:'2026-02-01T00:00:00Z'},
      {...task('b','root',true),round_count:100},task('deep','a')];
    const model = makeModel({tasks,references:[]},'');
    const mobile = fit(model,{width:320,height:350},true);
    for (const id of ['root','a','b']) {
      const n = model.byId.get(id)!;
      expect((Math.abs(n.y-mobile.y)+markerSize(n).height/2)*mobile.zoom).toBeLessThan(175);
    }
    const wide = fit(model,{width:860,height:350},true);
    expect(wide.y).toBe(-pitch.y);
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
