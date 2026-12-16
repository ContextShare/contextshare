'use client';

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { coverageMs, inRange, type Activity, type Range, type TimedEvent } from '@/lib/stats/activity.mjs';
import { laneInfo } from './activity-labels';
import { clock, duration } from './stats-display';
import { clamp, intervalLabel, packEvents, ratio, sameRange, snapTime, zoomAt } from './stats-window';
import styles from './session-stats.module.css';

type Props = {
  lanes: Activity['lanes'];
  domain: Range;
  view: Range;
  selection: Range | null;
  current: string | null;
  onChoose: (events: TimedEvent[]) => void;
  onRange: (range: Range | null) => void;
  onView: (range: Range) => void;
};

function useTrackSize() {
  const ruler = useRef<HTMLDivElement>(null);
  const [size,setSize] = useState({width:0,touch:false});
  useEffect(() => {
    const el = ruler.current;
    if (!el) return;
    const media = matchMedia('(pointer:coarse)');
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      setSize({width,touch: media.matches || width < 290});
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    media.addEventListener('change',measure);
    measure();
    return () => { observer.disconnect(); media.removeEventListener('change',measure); };
  },[]);
  return {ruler,...size};
}

type TrackProps = Pick<Props,'current'|'selection'|'onChoose'|'view'> & {
  lane: Activity['lanes'][number]; width: number; touch: boolean; ticks: number[];
};

const Track = memo(function Track({lane,view,selection,current,onChoose,width,touch,ticks}: TrackProps) {
  const {id,events}=lane;
  const info = laneInfo[id];
  const group = useMemo(()=>packEvents(events,view,width,touch?44:26), [events,view,width,touch]);
  const range = selection ?? view;
  const summary = useMemo(()=>{
    const rows = events.filter(e=>inRange(e,range));
    return {count:rows.length,ms:coverageMs(rows,range)};
  },[events,range]);
  const chosen = group.findIndex(mark => mark.items.some(e=>e.key === current));
  const rowHeight = touch?44:34;
  const sum = summary.ms === null ? (summary.count ? summary.count+' pt'+(summary.count===1?'':'s') : '—') : duration(summary.ms);
  return <div className={styles.lane} data-lane={id} style={{'--lane':info.color} as CSSProperties}>
    <div className={styles.label} title={info.hint}><i aria-hidden />{info.label}</div>
    <div data-track="" className={styles.track} style={{height:rowHeight*(group.some(g=>g.level>0)?2:1)}}>
      {ticks.map(t=><i key={t} className={styles.line} style={{left:ratio(t,view)*100+'%'}} />)}
      {group.map(({items,left,right,from,to,level}, index) => {
        const item=items[0], cluster=items.length>1, marker=from===to;
        const selected=index===chosen;
        const dim=selection&&!items.some(e=>inRange(e,selection));
        const name=cluster?items.length+' events':(item.row?.tool || info.label);
        const label=name+' at '+clock(item.startMs)+(cluster?'':', '+(item.durationMs===null?'Unmeasured':duration(item.durationMs)));
        return <button type="button" key={item.key} aria-label={label} title={label} aria-pressed={selected}
          data-stats-kind={cluster?'cluster':item.row?.kind??id} data-message-ordinal={cluster?undefined:item.row?.ordinal}
          data-timing={cluster?'cluster':marker?'point':'span'} data-dim={!!dim}
          className={styles.mark} tabIndex={index===Math.max(chosen,0)?0:-1}
          style={{left:left/width*100+'%',width:(right-left)/width*100+'%',top:level*rowHeight,height:rowHeight}}
          onClick={()=>onChoose(items)}
          onKeyDown={e=>{
            if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
            e.preventDefault();
            const n=e.key==='Home'?0:e.key==='End'?group.length-1:index+(e.key==='ArrowLeft'?-1:1);
            const buttons=e.currentTarget.parentElement?.querySelectorAll('button');
            if(group[n]&&buttons){buttons[n].focus();onChoose(group[n].items)}
          }}>
          <span className={marker?styles.point:styles.span} style={{left:(from-left)/(right-left)*100+'%',width:marker?undefined:(to-from)/(right-left)*100+'%'}} />
          {cluster && <b className={styles.cluster}>{items.length>99?'99+':items.length}</b>}
        </button>;
      })}
    </div>
    <div className={styles.sum} title={summary.count+' events in view'}>{sum}</div>
  </div>;
});

type Drag = {id:number; x:number; from:number; moved:boolean; prior:number};
const atTrack = (target: EventTarget | null) => target instanceof Element && target.closest('[data-track]');
const asRange = (a:number,b:number):Range|null => a===b?null:[Math.min(a,b),Math.max(a,b)];

export function ActivityChart({lanes,domain,view,selection,current,onChoose,onRange,onView}:Props) {
  const panel=useRef<HTMLDivElement>(null);
  const {ruler,width,touch}=useTrackSize();
  const [cursor,setCursor]=useState(view[0]);
  const [draft,setDraft]=useState<Range|null>(null);
  const drag=useRef<Drag|null>(null);
  const suppress=useRef(false);
  const anchor=useRef<number|null>(null);
  const active=draft??selection;
  const span=view[1]-view[0];
  const time=clamp(cursor,view[0],view[1]);
  const position=ratio(time,view)*100+'%';
  const origin=domain[0];
  useEffect(()=>{anchor.current=null},[view[0],view[1]]);
  const edges=useMemo(()=>{
    const values=new Set<number>(view);
    for(const lane of lanes)for(const e of lane.events) {
      if(e.startMs>=view[0]&&e.startMs<=view[1])values.add(e.startMs);
      if(e.endMs>=view[0]&&e.endMs<=view[1])values.add(e.endMs);
    }
    return [...values].sort((a,b)=>a-b);
  },[lanes,view]);
  const ticks=useMemo(()=>{
    const available=width<240?1:width<440?2:4;
    const n=Math.min(span,available);
    return Array.from({length:n+1},(_,i)=>view[0]+Math.round(span*i/(n||1)));
  },[view,width,span]);

  function measure(e:PointerEvent) {
    const rect=ruler.current!.getBoundingClientRect();
    const at=view[0]+clamp((e.clientX-rect.left)/Math.max(rect.width,1),0,1)*span;
    const value=snapTime(at,edges,e.altKey?0:3*span/Math.max(rect.width,1));
    setCursor(value);
    return value;
  }
  function cancel() {
    if(!drag.current)return;
    setCursor(drag.current.prior);
    drag.current=null;
    setDraft(null);
    suppress.current=true;
  }
  useEffect(()=>{
    const area=panel.current;
    if(!area)return;
    function wheel(e:WheelEvent){
      const box=ruler.current?.getBoundingClientRect();
      if(!box||!box.width||!span||e.ctrlKey||e.metaKey||!atTrack(e.target)||drag.current)return;
      const factor=clamp((e.clientX-box.left)/box.width,0,1);
      const unit=e.deltaMode===1?16:e.deltaMode===2?300:1;
      const pan=e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY);
      const shift=pan?unit*(e.deltaX||e.deltaY)*span/box.width:0;
      const scale=pan?1:Math.exp(clamp(e.deltaY*unit*.004,-1.1,1.1));
      const next=zoomAt(domain,view,factor,scale,shift);
      if(sameRange(next,view))return;
      e.preventDefault();
      setCursor(Math.round(next[0]+factor*(next[1]-next[0])));
      anchor.current=null;
      onView(next);
    }
    area.addEventListener('wheel',wheel,{passive:false});
    return ()=>area.removeEventListener('wheel',wheel);
  },[domain,view,onView,ruler,span]);

  const line=(t:number)=>({left:ratio(t,view)*100+'%'});
  return <div className={styles.chart} ref={panel} role="group" aria-label="Session timeline"
    onPointerDown={e=>{
      if(e.button!==0||!e.isPrimary||!atTrack(e.target)||!span)return;
      const target=e.target as HTMLElement;
      suppress.current=false;
      const at=measure(e);
      let pivot=e.shiftKey?(anchor.current??time):at;
      if(!e.shiftKey&&selection&&target.tagName==='INPUT'){
        const da=Math.abs(at-selection[0]),db=Math.abs(at-selection[1]);
        if(Math.min(da,db)<=span*7/width)pivot=da<db?selection[1]:selection[0];
      }
      drag.current={id:e.pointerId,x:e.clientX,from:pivot,moved:e.shiftKey,prior:time};
      if(target.tagName==='INPUT'){e.preventDefault();target.focus({preventScroll:true})}
      target.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>{
      const d=drag.current;
      if(!d){if(!e.buttons&&e.pointerType!=='touch'&&atTrack(e.target))measure(e);return}
      if(d.id!==e.pointerId||(!d.moved&&Math.abs(e.clientX-d.x)<3))return;
      d.moved=true;
      setDraft(asRange(d.from,measure(e)));
    }}
    onPointerUp={e=>{
      const d=drag.current;
      if(!d||d.id!==e.pointerId)return;
      drag.current=null;
      const at=measure(e);
      setDraft(null);
      if(d.moved||Math.abs(e.clientX-d.x)>=3){
        suppress.current=true;
        anchor.current=d.from;
        onRange(asRange(d.from,at));
      }else if(!(e.target as HTMLElement).closest('button')){
        anchor.current=at;
        onRange(null);
      }
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onClickCapture={e=>{
      if(suppress.current&&e.detail){e.preventDefault();e.stopPropagation()}
      suppress.current=false;
    }}
    onKeyDown={e=>{if(e.key==='Escape'&&drag.current){e.stopPropagation();e.preventDefault();cancel()}}}>
    <div className={styles.axis}>
      <span>Action</span>
      <div className={styles.ruler} ref={ruler} data-track="">
        <output aria-live="off" className={styles.cursor} style={{left:`clamp(0px, calc(${position} - 48px), 100% - 96px)`}}>
          {draft?'Δ '+intervalLabel(draft[1]-draft[0]):intervalLabel(time-origin)}
        </output>
        <input type="range" aria-label="Time cursor" data-track="" min={view[0]} max={view[1]} step={1}
          aria-valuetext={intervalLabel(time-origin)} value={time} disabled={!span}
          title="Drag to select. Scroll to zoom. Hold Shift to extend with arrows or pan with the wheel. Hold Alt to avoid snapping."
          onChange={event=>{if(!drag.current)setCursor(Number(event.target.value))}}
          onKeyDown={e=>{
            const moves:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:1,ArrowDown:-1,PageUp:1000,PageDown:-1000};
            if(!Object.hasOwn(moves,e.key)&&e.key!=='Home'&&e.key!=='End')return;
            e.preventDefault();
            if(e.shiftKey)anchor.current??=time;else anchor.current=null;
            const at=e.key==='Home'?view[0]:e.key==='End'?view[1]:clamp(time+moves[e.key],view[0],view[1]);
            setCursor(at);
            onRange(anchor.current===null?null:asRange(anchor.current,at));
          }}/>
        {ticks.map((t,i)=><span key={t} className={styles.tick}
          style={{...line(t),transform:i===0?'':i===ticks.length-1?'translateX(-100%)':'translateX(-50%)'}}>
          {intervalLabel(t-origin,span<10000)}</span>)}
      </div>
      <span>{active?'Range':'Time'}</span>
    </div>
    {lanes.map(lane=><Track key={lane.id} {...{lane,view,width,touch,current,onChoose,ticks}} selection={active} />)}
    <div className={styles.overlay}>
      {active&&<div className={styles.brush} style={{...line(active[0]),width:(ratio(active[1],view)-ratio(active[0],view))*100+'%'}}/>}
      <i className={styles.needle} style={{left:position}} />
    </div>
  </div>;
}
