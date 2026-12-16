'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ActivityEvent, Range } from '@/lib/stats/activity.mjs';
import { laneInfo } from './activity-labels';
import { clock, duration, sources, type Entry } from './stats-display';
import { clipDuration, intervalLabel } from './stats-window';
import { TokenBreakdown } from './stats-detail';
import styles from './session-stats.module.css';

type Props = {
  items: ActivityEvent[];
  selected: ActivityEvent | null;
  entries: Map<string, Entry>;
  selection: Range | null;
  origin: number;
  grouped: boolean;
  open: (event: ActivityEvent) => void;
  back: () => void;
  returnToChart: () => void;
  jump: (key: string | null) => void;
};

const missing = 'Unmeasured';

export function ActivityInspector({items,selected,entries,selection,origin,grouped,open,back,returnToChart,jump}: Props) {
  const list=useRef<HTMLOListElement>(null);
  const panel=useRef<HTMLElement>(null);
  const last=useRef<{key:string;scroll:number} | null>(null);
  const [limit,setLimit]=useState(50);
  const position=selected ? items.indexOf(selected) : -1;
  const row=selected?.row;
  const entry=selected ? entries.get(selected.key) : undefined;
  const info=selected ? laneInfo[selected.lane] : null;
  const measured=selected?clipDuration(selected,selection):null;
  const inList=grouped && items.length>1 && !selected;
  const hasList=grouped && items.length>1;
  const header=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(panel.current)panel.current.scrollTop=0;
    if(inList&&list.current&&last.current) {
      const idx=items.findIndex(e=>e.key===last.current?.key);
      if(idx>=0) {
        if(idx>=limit){setLimit(Math.ceil((idx+1)/50)*50);return}
        const target=list.current.querySelectorAll('button')[idx];
        if(panel.current)panel.current.scrollTop=last.current.scroll;
        target?.focus({preventScroll:true});
      }
      last.current=null;
    }
  },[inList,selected?.key]);
  function inspect(e:ActivityEvent) {
    last.current={key:e.key,scroll:panel.current?.scrollTop??0};
    open(e);
    requestAnimationFrame(()=>header.current?.focus({preventScroll:true}));
  }
  const times=(e:ActivityEvent)=>{
    if(e.startMs===null)return 'Time unavailable';
    const start=intervalLabel(e.startMs-origin);
    return e.endMs===null||e.endMs===e.startMs?start:start+' – '+intervalLabel(e.endMs-origin);
  };
  return <aside className={styles.inspector} aria-label="Event inspector" ref={panel}>
    <div className={styles.inspectorHead}>
      {selected&&hasList&&<button type="button" ref={header} onClick={back}>
        <ArrowLeft size={14} aria-hidden />Back to selection
      </button>}
      <button type="button" onClick={returnToChart} className={styles.mobileReturn}>
        <ArrowLeft size={14} aria-hidden />Timeline
      </button>
    </div>
    {inList?<section aria-label="Selected events">
      <h3>{items.length.toLocaleString()} events selected</h3>
      {selection&&<p>{intervalLabel(selection[0]-origin)} – {intervalLabel(selection[1]-origin)}<br/>Durations inside the selection</p>}
      <ol ref={list} className={styles.eventList}>
        {items.slice(0,limit).map(item=>{
          const detail=laneInfo[item.lane],ms=clipDuration(item,selection);
          return <li key={item.key}>
            <button type="button" onClick={()=>inspect(item)}>
              <i aria-hidden style={{backgroundColor:detail.color}}/>
              <span><strong>{detail.label}</strong><small>{entries.get(item.key)?.label}</small>
                <small>{times(item)}</small></span>
              <span>{ms!==null?duration(ms):item.startMs===null?missing:'Point'}</span>
              <ChevronRight size={14} aria-hidden />
            </button>
          </li>;
        })}
      </ol>
      {items.length>limit&&<button type="button" onClick={()=>setLimit(n=>n+50)}>Show more events</button>}
    </section>:selected&&info?<section aria-label="Event details" aria-live="polite">
      {position>=0&&items.length>1&&<div className={styles.pager}>
        <span>{position+1} of {items.length.toLocaleString()}</span>
        <button type="button" disabled={!position} aria-label="Previous event" onClick={()=>open(items[position-1])}>
          <ChevronLeft size={16} aria-hidden/>
        </button>
        <button type="button" disabled={position+1===items.length} aria-label="Next event" onClick={()=>open(items[position+1])}>
          <ChevronRight size={16} aria-hidden/>
        </button>
      </div>}
      <h3>{info.label}</h3>
      <div className={styles.duration}>{selected.durationMs===null?missing:duration(selected.durationMs)}</div>
      {entry&&<p className={styles.operation}>{entry.detail}</p>}
      <dl>
        {selection&&measured!==null&&<div><dt>In selection</dt><dd>{duration(measured)}</dd></div>}
        {row&&<div><dt>State</dt><dd className="capitalize">{row.state}</dd></div>}
        <div><dt>Source</dt><dd>{row?sources[row.timeSource]:selected.lane==='decision'?'Approval timestamps':'Gap in recording'}</dd></div>
        <div><dt>Start</dt><dd>{clock(row?row.startMs:selected.startMs,true)}</dd></div>
        <div><dt>End</dt><dd>{clock(row?row.endMs:selected.endMs,true)}</dd></div>
      </dl>
      {row&&<div className={styles.usage}>{row.measured>0?<TokenBreakdown usage={row.usage}/>:<span>Tokens · Unmeasured</span>}</div>}
      <p>{info.hint}</p>
      {entry&&<button type="button" className={styles.jump} onClick={()=>jump(entry.row.key)}>
        Go to message <ArrowUpRight size={14} aria-hidden/>
      </button>}
    </section>:<section aria-label="Inspect activity">
      <h3>{grouped?'No matching events':'Inspect activity'}</h3>
      <p>{grouped?'Adjust the selected range or reset the filters.':'Select a bar or timestamp for details. Drag across any row to see the events in an interval.'}</p>
      <p>Scroll over the chart to zoom. Shift-scroll to pan. Use the ruler’s arrow keys for 1 ms steps and hold Shift to select.</p>
    </section>}
  </aside>;
}
