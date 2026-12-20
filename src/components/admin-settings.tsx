'use client';

import { useEffect, useState } from 'react';
import { applyPreferences } from './site-preferences';
import { uiAuthHeaders } from '@/lib/client-auth';
import { DEFAULT_COLORS, isSiteColor, siteColorStyle } from '@/lib/site-colors';
import { defaults, intervals, intervalKeys, type IntervalKey, type SiteSettings } from '@/lib/site-preferences';
import { components } from './component-navigation';
import { group, muted, SettingRow, sub } from './setting-row';

type Deployment = { signIn:boolean; group:string|null; recovery:boolean; managedToken:boolean; rules:string;
  search:boolean; smtp:boolean; components:string[]; debug:{enabled:boolean;revision:number} };
const visibleIntervals = intervalKeys.filter(key => key !== 'approvalsSeconds' || components.length);
const url = '/api/v1/admin/settings';
const input = 'rounded-lg border border-slate-200 bg-slate-50 p-2 text-right text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950';
const save = 'rounded-xl bg-primary-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 dark:bg-primary-300 dark:text-slate-950';

export function AdminSettings({page,readOnly=false}:{page:string;readOnly?:boolean}) {
  const [data,setData] = useState<Deployment>();
  const [draft,setDraft] = useState<SiteSettings>(defaults);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const [reload,setReload] = useState(0);
  const colors = page==='site-colors';
  useEffect(()=>{
    const controller = new AbortController();
    setError(''); setData(undefined);
    fetch(url,{headers:uiAuthHeaders(),signal:controller.signal,cache:'no-store'}).then(async r=>{
      if (!r.ok) throw Error();
      const body = await r.json();
      if (!controller.signal.aborted) { setData(body.deployment); setDraft(body.settings); }
    }).catch(()=>{ if (!controller.signal.aborted) setError('Unable to open site settings. Check your administrator access.'); });
    return ()=>controller.abort();
  },[reload]);

  function change(field:Partial<SiteSettings>) {
    setMessage('');
    setDraft(d=>({...d,...field}));
  }
  async function submit() {
    setBusy(true); setMessage('');
    try {
      const patch = colors ? {primary:draft.primary,secondary:draft.secondary} :
        Object.fromEntries(intervalKeys.map(k=>[k,draft[k]]));
      const r = await fetch(url,{method:'PUT',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({...patch, revision:draft.revision})});
      const body = await r.json();
      if (!r.ok) { setError(body.error || 'Could not save. Check administrator access.'); return; }
      setDraft(body.settings);
      setMessage(colors?'Site colors saved.':'Refresh settings saved.');
      applyPreferences(body.settings);
    } catch { setError('The save could not be confirmed. Reload to check your settings.'); }
    finally { setBusy(false); }
  }
  const alert = error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}{' '}
    <button type="button" className="underline" onClick={()=>setReload(x=>x+1)}>Reload settings</button></p>;
  if (!data) return alert || <p role="status">Loading site settings…</p>;
  if (page==='deployment') return <DeploymentPanel data={data} readOnly={readOnly} onChange={debug=>setData({...data,debug})}
    onReload={()=>setReload(x=>x+1)} />;
  function numberRow(k:IntervalKey) {
    const {label,help,min,max} = intervals[k];
    return <SettingRow key={k} label={label} help={help+' Choose '+min+'–'+max+' seconds.'}>
      <span className="flex items-center gap-2"><input type="number" required aria-label={label} className={input+' w-20'}
        min={min} max={max} value={draft[k] || ''} onChange={e=>change({[k]:Number(e.target.value)})}/>
        <span className={muted}>sec</span></span>
    </SettingRow>;
  }
  return <form onSubmit={e=>{e.preventDefault();void submit();}}>
    <h1 className="text-xl font-semibold">{colors?'Site colors':'Live sessions & refresh'}</h1>
    <p className={muted+' mt-1'}>Applies to everyone. Other open pages pick up changes on reload.</p>
    {readOnly && <p className={muted}>Sign in with your identity provider to change site settings.</p>}
    <fieldset disabled={busy || readOnly}>
      {colors ? <>
        <h2 className={sub}>Appearance</h2>
        <div className={group}>{(['primary','secondary'] as const).map(k=>{
          const label = k==='primary'?'Primary color':'Secondary color';
          return <SettingRow label={label} key={k} help={k==='primary'?'Sets navigation, links and selection colors. Shades adapt to light and dark mode.':'Sets accent icons and highlights. Status and warning colors stay recognizable.'}>
            <span className="flex items-center gap-3">
              <input type="color" aria-label={'Pick '+label.toLowerCase()} className="size-9 cursor-pointer rounded-lg bg-transparent" value={isSiteColor(draft[k])?draft[k]:defaults[k]} onChange={e=>change({[k]:e.target.value})}/>
              <input required aria-label={label} pattern="#[0-9A-Fa-f]{6}" maxLength={7} className={input+' w-28 font-mono'}
                value={draft[k]} onChange={e=>change({[k]:e.target.value})}/>
            </span>
          </SettingRow>;
        })}</div>
        <h2 className={sub}>Preview</h2>
        <div style={siteColorStyle(draft)} className="flex flex-wrap items-center gap-3 rounded-2xl border border-primary-200 bg-primary-50 p-4 dark:border-primary-800 dark:bg-primary-950">
          <span className={save}>Sessions</span>
          <span className="rounded-full bg-secondary-100 px-3 py-1 text-sm font-medium text-secondary-800 dark:bg-secondary-900 dark:text-secondary-200">Components</span>
        </div>
      </> : <>
        <h2 className={sub}>Plugin heartbeats</h2>
        <div className={group}>{numberRow('cutoffSeconds')}{numberRow('refreshSeconds')}</div>
        <h2 className={sub}>Background refresh</h2>
        <div className={group}>{visibleIntervals.slice(2).map(numberRow)}</div>
      </>}
      <div className="my-4 flex flex-wrap items-center justify-between gap-2">
        <button className="p-2 text-sm text-primary-700 dark:text-primary-300" type="button" onClick={()=>change(colors?DEFAULT_COLORS:Object.fromEntries(visibleIntervals.map(k=>[k,defaults[k]])))}>Reset to defaults</button>
        <button className={save} disabled={!!error} type="submit">{busy?'Saving…':colors?'Save colors':'Save intervals'}</button>
      </div>
    </fieldset>
    {alert}<p className={muted} role="status">{message}</p>
  </form>;
}

function DeploymentPanel({data:d,onChange,onReload,readOnly}:{
  data:Deployment;onChange:(debug:Deployment['debug'])=>void;onReload:()=>void;readOnly:boolean;
}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  async function toggleDebug() {
    setBusy(true);
    setNotice('');
    try {
      const r = await fetch(url,{method:'PUT',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({debugEnabled:!d.debug.enabled, revision:d.debug.revision})});
      const result = await r.json();
      if (!r.ok) { setError(result.error || 'Unable to save debug mode. Check administrator access.'); return; }
      onChange(result.debug);
      setNotice(result.debug.enabled ? 'Debug mode is on.' : 'Debug mode is off.');
    } catch { setError('The server did not confirm the debug setting. Reload to check it.'); }
    finally { setBusy(false); }
  }
  const rows = [
    ['Casdoor',d.signIn?'Configured':'Off','Identity provider and sign-in policy.'],
    ['Administrator group',d.group || 'Unavailable','Membership at sign-in grants site administration.'],
    ['Emergency login',d.recovery?'Enabled':'Off','Controls whether a recovery token can sign in.'],
    ['Recovery token',d.managedToken?'Deployment managed':'Managed in recovery','Only a deployment operator can override an environment token.'],
    ...components.length ? [
      ['Rule delivery',d.rules,'Controls delivery of approved rules to plugins.'],
      ['OpenSearch',d.search?'Configured':'Off','The search backend is configured on the server.'],
    ] : [],
    ['SMTP host list',d.smtp?'Configured':'Unset','Server policy for outbound email providers.'],
  ];
  return <section>
    <h1 className="text-xl font-semibold">Deployment</h1>
    <h2 className={sub}>Service diagnostics</h2>
    <div className={group}>
      <SettingRow label="Debug mode" help="Turns off automatically at the first administrator sign-in. Later sign-ins preserve your choice.">
        <button type="button" role="switch" aria-label="Debug mode" aria-checked={d.debug.enabled}
          aria-describedby="debug-help" className={save} disabled={busy || !!error || readOnly} onClick={()=>void toggleDebug()}>
          {busy ? 'Saving…' : d.debug.enabled ? 'On' : 'Off'}
        </button>
      </SettingRow>
      <p className={muted+' py-3'} id="debug-help">
        Turning this on shows setup checks on the public <a className="underline" href="/server-status">server status page</a>
        {' '}and detailed <a className="underline" href="#diagnostics">diagnostics</a> to administrators.
        Turn it off when you finish troubleshooting.
        {readOnly && ' Sign in with your identity provider to change this setting.'}
      </p>
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}{' '}
      <button type="button" className="underline" onClick={onReload}>Reload settings</button></p>}
    <p role="status" className={muted}>{notice}</p>
    <h2 className={sub}>Access and services</h2>
    <p className={muted+' mb-2'}>These server policies are read-only here.</p>
    <div className={group}>{rows.map(([label,value,help])=><SettingRow key={label} label={label} help={help}>{value}</SettingRow>)}</div>
    {components.length > 0 && <>
    <h2 className={sub}>Components</h2>
    <div className={group}>{components.map(c=><SettingRow key={c.id} label={c.label} help={c.description+'. Open personal preferences to change your own selection.'}>
      <a className="text-primary-700 underline dark:text-primary-300" href={'#'+c.href.slice(1)}>{d.components.includes(c.id)?'Available':'Unavailable'}</a>
    </SettingRow>)}</div>
    <p className={muted+' mt-4'}>View the <a className="underline" href="#artifacts">storage map</a> or review <a className="underline" href="#diagnostics">diagnostics and events</a>.</p>
    </>}
  </section>;
}
