'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BarChart3, ChevronDown, ChevronUp, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { buildActivity, inRange, type ActivityEvent, type DecisionWait, type Range, type TimedEvent } from '@/lib/stats/activity.mjs';
import type { Timeline, TimelineRow } from '@/lib/stats/timeline.mjs';
import { clock, duration, type Entry, type Spotlight } from './stats-display';
import { TokenBreakdown } from './stats-detail';
import { ActivityChart } from './activity-chart';
import { ActivityInspector } from './activity-inspector';
import { ContextUsagePanel } from '../stats/context-usage';
import { laneInfo, waiting } from './activity-labels';
import { clipDuration, intervalEvents, intervalLabel, sameRange, zoomAt } from './stats-window';
import styles from './session-stats.module.css';

const action = 'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800';
const initialSize = 62;
const empty: Entry[] = [];
const none: ActivityEvent[] = [];
const timed = (ms: number | null) => ms === null ? 'Unmeasured' : duration(ms);

function Summary({timeline:t, activity, turn}: {timeline:Timeline;activity:ReturnType<typeof buildActivity>;turn?:TimelineRow}) {
  const totals=turn??t;
  return <details className={styles.summary}>
    <summary>
      <span>Elapsed <strong>{timed(activity.elapsedMs)}</strong></span>
      <span>Timed <strong>{timed(activity.timedMs)}</strong></span>
      <span>Unmeasured <strong>{activity.unmeasuredMs===null?'—':duration(activity.unmeasuredMs)}</strong></span>
      <span>Tokens <strong>{totals.usage.total?.toLocaleString()??'Unmeasured'}</strong></span>
      <span>{turn?'Turn '+turn.round:t.rounds.toLocaleString()+(t.rounds===1?' turn':' turns')}</span>
      <ChevronDown size={14} aria-hidden />
    </summary>
    <p>{turn?'Turn':'Session'} totals stay fixed as you zoom. Timed actions count overlapping intervals once.
      {' '}Turn time {timed(turn?turn.durationMs:t.activeMs)} includes waits. Missing durations are unmeasured.</p>
    {activity.range&&<p>Start {clock(activity.range[0],true)} · End {clock(activity.range[1],true)} (local time)</p>}
    <TokenBreakdown usage={totals.usage}/>
    <p>Cached input and reasoning output are already included. A point gives one timestamp.
      Drag across any row to select, scroll to zoom and Shift-scroll to pan. Use Shift and arrow keys on the ruler for millisecond selection.</p>
  </details>;
}

type Props = {
  sessionId: string;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  busy: boolean;
  timeline?: Timeline;
  entries?: Entry[];
  decisionWaits: DecisionWait[];
  progress: number;
  spotlight: Spotlight | null;
  notice: string;
  error: string;
  refresh: () => void;
  choose: (key: string | null) => void;
};

type Group = {kind:'keys';keys:string[]} | {kind:'range'} | {kind:'untimed'} | null;
export function SessionStats({ sessionId, open, onOpenChange, busy, timeline, entries = empty, decisionWaits, progress, spotlight, notice, error, refresh, choose }: Props) {
  const body=useId();
  const toggle=useRef<HTMLButtonElement>(null);
  const scroller=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const pane=scroller.current;
    if(!pane)return;
    const observer=new ResizeObserver(()=>pane.style.setProperty('--body-height',pane.clientHeight+'px'));
    observer.observe(pane);
    return ()=>observer.disconnect();
  },[open]);
  const [size,setSize]=useState(initialSize);
  const [query,setQuery]=useState('');
  const [kind,setKind]=useState('all');
  const [turn,setTurn]=useState(0);
  const [windowRange,setWindow]=useState<Range|null>(null);
  const [range,setRange]=useState<Range|null>(null);
  const [key,setKey]=useState<string|null>(null);
  const [group,setGroup]=useState<Group>(null);
  const [inspecting,setInspecting]=useState(false);
  const round=turn&&timeline&&turn<=timeline.rounds?turn:null;
  const turnRow=useMemo(()=>round?timeline?.rows.find(e=>e.kind==='round'&&e.round===round):undefined,[round,timeline]);
  const activity=useMemo(()=>timeline?buildActivity(timeline,{round,decisionWaits}):null,[timeline,round,decisionWaits]);
  const metadata=useMemo(()=>new Map(entries.map(e=>[e.row.key,e])),[entries]);
  const matches=useCallback((e:ActivityEvent)=>{
    if(kind!=='all' && (kind==='wait'?!waiting(e.lane):kind!==e.row?.kind))return false;
    const term=query.trim().toLowerCase();
    return !term||[metadata.get(e.key)?.detail, e.row?.state, e.lane, laneInfo[e.lane].label].join(' ').toLowerCase().includes(term);
  },[query,kind,metadata]);
  const lanes=useMemo(()=>activity?.lanes.map(lane=>({...lane,events:lane.events.filter(matches)})).filter(l=>l.events.length)??[],[activity,matches]);
  const unplaced=useMemo(()=>activity?.unplaced.filter(matches)??none,[activity,matches]);
  const domain=activity?.range??null;
  const valid=(a:Range|null,d:Range|null)=>a&&d&&a[0]>=d[0]&&a[1]<=d[1]&&a[0]<a[1]?a:null;
  const view=valid(windowRange,domain)??domain;
  const selection=valid(range,view);
  const visible=useMemo(()=>activity&&view?activity.events.filter(e=>matches(e)&&inRange(e,view)):[],[activity,view,matches]);
  const items=useMemo(()=>{
    if(group?.kind==='untimed')return unplaced;
    if(group?.kind==='keys') {
      const keys=new Set(group.keys);
      return visible.filter(e=>keys.has(e.key));
    }
    if(group?.kind==='range'&&selection)return intervalEvents(visible,selection);
    return visible;
  },[visible,group,selection,unplaced]);
  const selected=useMemo(()=>{
    const match=items.find(e=>e.key===key);
    if(match)return match;
    // A turn or gap is omitted from a range list when it contains actions.
    // Clicking that bar still opens the exact item, with the range preserved.
    if(key&&group?.kind==='range'&&selection) {
      const context=visible.find(e=>e.key===key&&inRange(e,selection));
      if(context)return context;
    }
    if(group&&items.length===1)return items[0];
    return !group?unplaced.find(e=>e.key===key)??null:null;
  },[key,items,group,unplaced,visible,selection]);
  const longest=useMemo(()=>{
    const measured=selection??view;
    let pick:TimedEvent|null=null, ms=-1;
    for(const e of visible) {
      if(!waiting(e.lane)||!measured||!inRange(e,measured))continue;
      const n=clipDuration(e,measured);
      if(n!==null&&n>ms){ms=n;pick=e}
    }
    return pick;
  },[visible,selection,view]);
  function clear(){
    setRange(null);setGroup(null);setKey(null);setInspecting(false);
  }
  function reset(){
    setKind('all');setQuery('');setTurn(0);setWindow(null);clear();choose(null);
    scroller.current?.scrollTo(0,0);
  }
  function close() {
    reset();
    onOpenChange(false);
    toggle.current?.focus({ preventScroll: true });
  }
  function resize(percent:number){setSize(Math.min(78,Math.max(30,Math.round(percent))))}
  function fit(){setWindow(null);clear()}
  function back(){setKey(null);setInspecting(true)}
  function inspect(e:ActivityEvent){setKey(e.key);setInspecting(true)}
  function returnToChart(){
    setInspecting(false);
    requestAnimationFrame(()=>{
      const pane=scroller.current;
      const chosen=pane?.querySelector<HTMLElement>('[data-stats-kind][aria-pressed=true]');
      const focus=chosen??pane?.querySelector<HTMLElement>('input[type=range]');
      focus?.focus({preventScroll:true});
      if(chosen)chosen.scrollIntoView({block:'nearest'});
    });
  }
  function escape(){
    if(group&&selected&&items.length>1)back();
    else if(selection||group)clear();
    else if(windowRange)fit();
    else close();
  }
  function onRange(next:Range|null){
    setKey(null);setRange(next);setGroup(next?{kind:'range'}:null);setInspecting(!!next);
  }
  const onView=useCallback((next:Range)=>{
    setWindow(sameRange(domain,next)?null:next);
    if((selection&&(selection[0]<next[0]||selection[1]>next[1]))||(!selection&&group?.kind==='keys'))clear();
  },[domain,selection,group]);
  const onChoose=useCallback((events:TimedEvent[])=>{
    const inside=selection&&events.filter(e=>inRange(e,selection));
    const target=inside?.length?inside:events;
    if(!inside?.length)setRange(null);
    if(target.length===1){
      setGroup(inside?.length?{kind:'range'}:null);
      setKey(target[0].key);
    }else{
      setGroup({kind:'keys',keys:target.map(e=>e.key)});
      setKey(null);
    }
    setInspecting(true);
  },[selection]);

  // A transcript link has an exact anchor. Resolve it after data arrives.
  // Keep inspection separate from Go to message to avoid moving the transcript.
  const source=spotlight?.fromMessage?spotlight.entry.row.key:null;
  useEffect(()=>{
    if(!source)return;
    setKind('all');setQuery('');setTurn(0);setWindow(null);setRange(null);setGroup(null);
    setKey(source);setInspecting(true);
  },[source]);
  useEffect(()=>{
    if(!inspecting||busy)return;
    const frame=requestAnimationFrame(()=>{
      const pane=scroller.current;
      const detail=pane?.querySelector('aside');
      if(pane&&detail&&detail.parentElement&&getComputedStyle(detail.parentElement).getPropertyValue('--compact').trim()==='1'){
        pane.scrollTop=Math.max(0,pane.scrollTop+detail.getBoundingClientRect().top-pane.getBoundingClientRect().top);
      }
    });
    return ()=>cancelAnimationFrame(frame);
  },[inspecting,busy]);
  return <section aria-label={open ? 'Session stats panel' : undefined}
    style={open ? { height: `clamp(9rem, ${size}%, max(9rem, 100% - 7rem))` } : undefined}
    className="flex min-w-0 shrink-0 flex-col border-t border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    onKeyDown={event => {
      if (open && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); escape(); }
    }}>
    {open && <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label="Resize session stats"
      aria-valuemin={30} aria-valuemax={78} aria-valuenow={size} aria-valuetext={`${size}%`}
      title="Drag or press ↑ and ↓ to resize. Double-click to reset."
      className="group flex h-2.5 shrink-0 touch-none cursor-row-resize items-center justify-center bg-slate-50 hover:bg-sky-100 dark:bg-slate-900 dark:hover:bg-sky-950"
      onDoubleClick={() => setSize(initialSize)}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const parent = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
        if (parent?.height) resize(100 * (parent.bottom - event.clientY) / parent.height);
      }}
      onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        resize(event.key === 'Home' ? 30 : event.key === 'End' ? 78 : size + (event.key === 'ArrowUp' ? 4 : -4));
      }}>
      <span className="h-0.5 w-12 rounded bg-slate-400 group-hover:bg-sky-600" />
    </div>}
    <div className="flex shrink-0 items-center justify-between gap-1 border-b border-slate-100 px-2 dark:border-slate-800">
      <button type="button" ref={toggle} aria-expanded={open} aria-controls={open ? body : undefined} aria-label="Session stats"
        className="inline-flex min-h-10 items-center gap-2 rounded px-1 text-sm font-semibold text-sky-800 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-slate-900"
        onClick={() => open ? close() : onOpenChange(true)}>
        <BarChart3 size={17} aria-hidden /> Session stats
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
      </button>
      {open && <div className="flex items-center gap-0.5">
        <button type="button" className={action} onClick={reset} aria-label="Reset stats filters" title="Reset stats filters">
          <RotateCcw size={15} aria-hidden />
        </button>
        <button type="button" className={action} disabled={busy} onClick={refresh} aria-label="Refresh session stats" title="Refresh session stats">
          <RefreshCw size={15} aria-hidden className={busy ? 'animate-spin' : ''} />
        </button>
        <button type="button" className={action} onClick={close} aria-label="Close session stats" title="Close session stats (Escape)">
          <X size={16} aria-hidden />
        </button>
      </div>}
    </div>
    {open && <div id={body} ref={scroller} className={styles.dock}>
      {error ? <p role="alert" className={styles.notice}>{error}</p>
        : busy || !timeline || !activity ? <p role="status" className={styles.notice}>
          Loading session stats… {progress?progress.toLocaleString()+' records loaded':''}
        </p>
        : <>
          <Summary timeline={timeline} activity={activity} turn={turnRow}/>
          {notice&&<p className={styles.notice} role="status">{notice}</p>}
          <div className={styles.filters}>
            <label className={styles.search}><Search size={14} aria-hidden />
              <input type="search" value={query} maxLength={150} placeholder="Filter" aria-label="Filter session stats"
                onChange={e=>{setQuery(e.target.value);clear()}} />
            </label>
            <select aria-label="Event kind" value={kind} onChange={e=>{setKind(e.target.value);clear()}}>
              <option value="all">All actions</option><option value="wait">Waits</option><option value="tool">Tools</option>
              <option value="model">Model</option><option value="message">Messages</option><option value="round">Turns</option>
            </select>
            {timeline.rounds<=250?<select aria-label="Turn" value={round??0} onChange={e=>{setTurn(Number(e.target.value));fit()}}>
              <option value={0}>Full session</option>
              {Array.from({length:timeline.rounds},(_,i)=><option key={i} value={i+1}>Turn {i+1}</option>)}
            </select>:<input type="number" aria-label="Turn" className={styles.turnNumber} min={1} max={timeline.rounds}
              placeholder="All turns" value={turn||''} onChange={e=>{setTurn(clampTurn(Number(e.target.value),timeline.rounds));fit()}}/>}
            {longest&&<button type="button" onClick={()=>{if(group?.kind!=='range')setGroup(null);inspect(longest)}}>Longest wait</button>}
            {!!unplaced.length&&<button type="button" onClick={()=>{setRange(null);setGroup({kind:'untimed'});setKey(null);setInspecting(true)}}>
              Unmeasured · {unplaced.length}
            </button>}
          </div>
          {view&&domain&&lanes.length>0&&<div className={styles.zoom} data-detail={inspecting&&!selection}>
            <span aria-live="polite">{selection
              ? <><strong>{duration(selection[1]-selection[0])}</strong> · {intervalLabel(selection[0]-domain[0])} – {intervalLabel(selection[1]-domain[0])}</>
              : !sameRange(view,domain)?intervalLabel(view[0]-domain[0])+' – '+intervalLabel(view[1]-domain[0]):'Drag to select · Scroll to zoom'}</span>
            <button type="button" disabled={view[0]===view[1]||view[1]-view[0]<=1} onClick={()=>onView(zoomAt(domain,view,.5,.5))} aria-label="Zoom in">+</button>
            <button type="button" disabled={sameRange(domain,view)} onClick={()=>onView(zoomAt(domain,view,.5,2))} aria-label="Zoom out">−</button>
            {selection&&!sameRange(view,selection)&&<button type="button" onClick={()=>onView(selection)}>Zoom to selection</button>}
            {selection&&<button type="button" onClick={clear}>Clear</button>}
            {windowRange&&<button type="button" onClick={fit}>{round?'Fit turn':'Fit session'}</button>}
            {!inspecting&&(selected||group)&&<button type="button" onClick={()=>setInspecting(true)}>Inspect</button>}
          </div>}
          <div className={styles.workspace} data-inspecting={inspecting}>
            <div className={styles.plot}>
              {view&&domain&&lanes.length
                ? <ActivityChart lanes={lanes} current={selected?.key??null} {...{view,domain,selection,onView,onRange,onChoose}}/>
                : <p role="status" className={styles.notice}>{unplaced.length?'Unmeasured. No timestamps are available for these events.'
                  :entries.length?'No events match the current filters.':'Unmeasured. There are no recorded events for this session.'}</p>}
              {lanes.length>0&&<div className={styles.legend}>
                <span>▬ Duration</span><span>◆ Timestamp</span><span>▧ Unmeasured</span><span>Number · Grouped events</span>
              </div>}
            </div>
            <ActivityInspector items={items} selected={selected} entries={metadata} selection={selection}
              origin={domain?.[0]??0} grouped={!!group} open={inspect} back={back} returnToChart={returnToChart} jump={choose}/>
          </div>
          <div className="px-3 pb-2"><ContextUsagePanel sessionId={sessionId} /></div>
        </>}
    </div>}
  </section>;
}

function clampTurn(n:number,max:number){
  return Number.isSafeInteger(n)&&n>=1&&n<=max?n:0;
}
