import { describe, expect, it } from 'vitest';
import { buildActivity, coverageMs, type Range, type TimedEvent } from '@/lib/stats/activity.mjs';
import { buildTimeline } from '@/lib/stats/timeline.mjs';
import { clipDuration, intervalEvents, intervalLabel, packEvents, ratio, snapTime, zoomAt } from '@/components/dashboard/stats-window';
import { laneInfo } from '@/components/dashboard/activity-labels';

const start=Date.UTC(2026,5,3);
const full: Range=[start,start+120000];
const time=(n:number)=>start+n;
const mark=(n:number,from:number,to=from):TimedEvent=>({
  key:String(n),lane:'read',row:null,startMs:time(from),endMs:time(to),durationMs:from===to?null:to-from,
});

describe('action timeline interactions',()=>{
  it('keeps the time under the cursor stable through zoom and clamps pan and 1 ms limits',()=>{
    const focus=time(30000);
    const view=zoomAt(full,full,.25,.5);
    expect(view).toEqual([time(15000),time(75000)]);
    expect(ratio(focus,view)).toBe(.25);
    expect(zoomAt(full,view,.25,1,-20000)).toEqual([start,time(60000)]);
    expect(zoomAt(full,view,.25,1,99999)).toEqual([time(60000),full[1]]);
    expect(zoomAt(full,view,.25,10)).toEqual(full);
    expect(zoomAt(full,view,0,0)).toEqual([time(15000),time(15001)]);
    expect(zoomAt([start,start],[start,start],0,.5)).toEqual([start,start]);
    expect(intervalLabel(3723004)).toBe('1:02:03.004');
  });
  it('snaps only to a nearby boundary and keeps a timestamp distinct from a zero duration',()=>{
    expect(snapTime(123.7,[0,125,200],2)).toBe(125);
    expect(snapTime(123.7,[0,125,200],0)).toBe(124);
    expect(snapTime(99,[],2)).toBe(99);
    expect(clipDuration(mark(1,4),full)).toBeNull();
    expect(clipDuration(mark(2,0,42),[time(20),time(30)])).toBe(10);
    expect(coverageMs([mark(1,10,17),mark(2,12,18)])).toBe(8);
  });
  it('excludes containing turns and artificial gaps when drill-down has measured events',()=>{
    const events=[{...mark(1,0,100),lane:'turns' as const},mark(2,20,30),mark(3,40),
      {...mark(4,30,100),lane:'unmeasured' as const}];
    expect(intervalEvents(events,[time(24),time(40)]).map(e=>e.key)).toEqual(['2','3']);
    expect(intervalEvents(events,[time(50),time(80)]).map(e=>e.key)).toEqual(['4']);
  });
  it('bounds the marker count for dense sessions without dropping events or overlapping touch targets',()=>{
    const calls=Array.from({length:50000},(_,i)=>mark(i,i*2,i*2+1));
    const packed=packEvents(calls,full,245,44);
    expect(packed.length).toBeLessThanOrEqual(10);
    expect(new Set(packed.flatMap(m=>m.items.map(e=>e.key))).size).toBe(50000);
    for(const level of [0,1]){
      let right=0;
      for(const m of packed.filter(m=>m.level===level)){
        expect(m.left).toBeGreaterThanOrEqual(right);
        expect(m.right-m.left).toBeGreaterThanOrEqual(43.99);
        expect(m.right).toBeLessThanOrEqual(245);
        right=m.right;
      }
    }
    expect(packEvents([mark(0,0)],[start,start],100,44)[0].from).toBe(50);
  });
  it('distinguishes foreground waits from other agent calls and keeps missing tasks unmeasured',()=>{
    const t=buildTimeline([{id:'m',ordinal:1,role:'user'}],[
      {kind:'tool',tool:'agent',action:'agent_wait',message_id:'m',sequence:1,key:'t1',state:'complete',start_ms:start,end_ms:time(90)},
      {kind:'tool',tool:'agent',message_id:'m',sequence:2,key:'t2',state:'complete'},
    ]);
    const a=buildActivity(t);
    expect(a.timedMs).toBe(90);
    expect(laneInfo.agent_wait.wait).toBe(true);
    expect(laneInfo.agent.wait).toBe(false);
    expect(a.unplaced.some(e=>e.lane==='agent'&&e.durationMs===null)).toBe(true);
  });
});
