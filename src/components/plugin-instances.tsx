'use client';
import { useSitePreferences } from '@/components/site-preferences';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { fetchSignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import { ScopedTokenManager } from './dashboard/scoped-token-manager';
import type { PluginConfig } from '@/lib/plugin-contract';

type Instance = { id: string; label: string; device_id: string; revision: number; revoked: boolean;
  client_type: string; purpose: string; session_id: string | null; expires_at: string | null;
  desired_config: PluginConfig; last_seen_at: string | null; last_confirmed_sync_at: string | null; outdated: boolean;
  report: { plugin_version?: string; agent_version?: string; sync_pending?: number } };
type Session = { id: string; title: string };
const initial: PluginConfig = { schema_version: 1, model: null, reasoning_effort: null, sync_enabled: true, poll_seconds: 30 };
const input = 'w-full rounded border border-slate-300 bg-transparent p-2 dark:border-slate-700';
const when = (value: string | null) => value ? new Date(value).toLocaleString() : 'Never';
export function PluginInstances() {
  const { connectionsSeconds } = useSitePreferences();
  const [instances, setInstances] = useState<Instance[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [release, setRelease] = useState<{version:string;url:string} | null>(null);
  const [selected, setSelected] = useState<Instance | null>(null);
  const [grant, setGrant] = useState<{instance: Instance; sessionId: string; nativeId: string} | null>(null);
  const [config, setConfig] = useState(initial);
  const [purpose, setPurpose] = useState<'upload'|'resume'>('upload');
  const [sessionId, setSessionId] = useState('');
  const [label, setLabel] = useState(''); const [expiry, setExpiry] = useState('24h');
  const [token, setToken] = useState(''); const [tokenSession, setTokenSession] = useState('');
  const [error, setError] = useState(''); const [status, setStatus] = useState(''); const [busy, setBusy] = useState(false);
  const [admin, setAdmin] = useState(false); const [legacy, setLegacy] = useState(false);
  const [origin, setOrigin] = useState(''); const [highlight, setHighlight] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const response = await fetch('/api/v1/plugin-instances', {headers:uiAuthHeaders(),cache:'no-store'});
    const data=await response.json();if(!response.ok)throw Error(data.error);
    setInstances(data.instances);setRelease(data.release);
  },[]);
  useEffect(()=>{
    setOrigin(location.origin);
    fetchSignedInUser().then(user=>setAdmin(Boolean(user?.is_admin)));
    fetch('/api/v1/sessions',{headers:uiAuthHeaders()}).then(r=>r.json()).then(d=>setSessions(d.sessions || [])).catch(()=>{});
    const marker=sessionStorage.getItem('pcp.plugin.just-bound');sessionStorage.removeItem('pcp.plugin.just-bound');
    if(marker)try{const row=JSON.parse(marker);if(Date.now()-row.at<60000)setHighlight(row.id);}catch{}
    const run=()=>void refresh().catch(e=>setError(e.message));run();const timer=setInterval(run, connectionsSeconds * 1000);return()=>clearInterval(timer);
  },[refresh, connectionsSeconds]);
  useEffect(()=>{if(highlight&&instances.some(i=>i.id===highlight))document.getElementById(`plugin-${highlight}`)?.scrollIntoView({block:'center'});},[highlight,instances]);
  useEffect(()=>{if(!highlight)return;const timer=setTimeout(()=>setHighlight(null),8000);return()=>clearTimeout(timer);},[highlight]);
  async function send(path:string,body:unknown,method='POST') {
    const response=await fetch(path,{method,headers:{...uiAuthHeaders(),'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();
    if (data.code === 'PERMANENT_UPLOAD_BINDING_PROTECTED') {
      throw Error('This connection already records that session. Its upload permissions are unchanged.');
    }
    if(!response.ok)throw Error(data.error || 'Unable to update connection: connections / request - server rejected the change');return data;
  }
  async function action(run:()=>Promise<void>) {setBusy(true);setError('');setStatus('');try{await run();await refresh();}catch(e){setError(e instanceof Error?e.message:'Unable to update connection: connections / request - network failed');}finally{setBusy(false);}}
  async function save(row:Instance,revoke=false) {
    await action(async()=>{await send('/api/v1/plugin-instances',{id:row.id,revision:row.revision,...(revoke?{revoke:true}:{config})},'PATCH');setSelected(null);setStatus(revoke?'Connection disconnected. Its session authorizations no longer work.':'Sync settings saved.');});
  }
  async function createManual() {
    await action(async()=>{
      const data=await send('/api/v1/plugin-instances',{label,device_id:`manual-${crypto.randomUUID()}`,config:initial,client_type:'manual',purpose,session_id:sessionId,expires_in:purpose==='resume'?'1h':expiry});
      setToken(data.token);setTokenSession(sessionId);setStatus(`Credential expires ${when(data.expires_at)}.`);
    });
  }
  async function authorize() {
    if(!grant)return;
    await action(async()=>{
      const data = await send('/api/v1/connections/authorize', {
        instance_id: grant.instance.id, session_id: grant.sessionId, purpose: 'upload', native_id: grant.nativeId,
      });
      setGrant(null);
      setStatus(`Codex activity reports allowed until ${when(data.expires_at)}. Upload permissions are unchanged.`);
    });
  }
  return <section id="installed-plugins" className="scroll-mt-20 space-y-4 rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
    <h1 className="text-xl font-semibold">Connections</h1>
    <p className="text-sm">Connect your local client and approve it in your browser. PCP stores context and sync status. Models, reasoning choices, agent execution, and host operations stay on your computer.</p>
    <div className="space-y-2 rounded border p-3"><h2 className="font-semibold">Connect a plugin or standalone helper</h2>
      {release&&<p><a className="underline" href={release.url}>Download version {release.version} and installation instructions</a></p>}
      <p className="text-sm">With a plugin, enter this endpoint and approve browser login: <code>{origin}</code>.</p>
      <p className="text-sm">Without plugin support, unpack the release and run:</p><code className="block break-all text-xs">node adapters/codex/bin/pcp-sync.mjs login --base {origin}</code>
      <p className="text-sm">The helper uploads a transcript file when you run it. Schedule it locally for recurring sync. If this machine cannot run a plugin, script, or API integration, <Link className="underline" href="/dashboard">import a session file manually</Link>.</p>
    </div>
    {error&&<p role="alert" className="text-red-600">{error}</p>}{status&&<p role="status">{status}</p>}
    {!instances.length&&<p>No connections yet.</p>}
    {instances.map(row=>{
      const expired=!row.expires_at||Date.parse(row.expires_at)<=Date.now();
      const stale=!row.last_seen_at||Date.now()-Date.parse(row.last_seen_at)>row.desired_config.poll_seconds*3000;
      return <article key={row.id} id={`plugin-${row.id}`} className={`space-y-2 rounded border p-3 ${row.id===highlight?'border-sky-500 ring-2 ring-sky-500':''}`}>
        {row.id===highlight&&<p>Just added</p>}
        <div className="flex justify-between gap-2"><strong>{row.label}</strong><span>{row.revoked?'Disconnected':expired?'Expired':stale?'Offline / not yet seen':'Connected'}</span></div>
        <p className="text-sm">{row.client_type} · {row.report.plugin_version || 'Version not reported'} · {row.device_id}</p>
        {row.outdated && release && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded bg-amber-100 px-2 py-0.5 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">Outdated</span>
          <a className="underline" href={release.url}>Download {release.version}</a>
        </div>}
        <p className="text-sm">Access: {row.purpose==='resume'?'Read selected transcript':'Upload transcripts'} · {row.session_id ? sessions.find(s=>s.id===row.session_id)?.title || row.session_id : 'Resume your sessions · Upload to sessions registered on this device'}</p>
        <p className="text-sm">Last contact: {when(row.last_seen_at)} · Last confirmed sync: {when(row.last_confirmed_sync_at)}</p>
        <p className="text-sm">Expires: {when(row.expires_at)} · Pending sync failures: {row.report.sync_pending ?? 0}</p>
        {!row.revoked&&<div className="flex flex-wrap gap-3 text-sm">
          {!expired&&row.client_type!=='manual'&&<>
            <button className="underline" onClick={()=>{setSelected(row);setConfig(row.desired_config);}}>Edit sync settings</button>
            {!row.session_id && row.purpose==='upload' && <button className="underline" disabled={busy}
              onClick={()=>{setGrant({instance:row,sessionId:'',nativeId:''});setError('');setStatus('');}}>Allow Codex activity reports</button>}
          </>}
          <button className="text-red-600 underline" disabled={busy} onClick={()=>void save(row,true)}>Disconnect</button>
        </div>}
      </article>;
    })}
    {selected&&<form className="space-y-3 rounded border p-3" onSubmit={e=>{e.preventDefault();void save(selected);}}>
      <h2>Sync settings for {selected.label}</h2><label className="block">Check interval (seconds)<input className={input} type="number" min={30} max={300} value={config.poll_seconds} onChange={e=>setConfig({...config,poll_seconds:Number(e.target.value)})}/></label>
      <label className="block"><input type="checkbox" checked={config.sync_enabled} onChange={e=>setConfig({...config,sync_enabled:e.target.checked})}/> Sync transcripts</label>
      <button disabled={busy}>Save settings</button><button className="ml-4" type="button" onClick={()=>setSelected(null)}>Cancel</button>
    </form>}
    {grant&&<form className="space-y-3 rounded border p-3" onSubmit={e=>{e.preventDefault();void authorize();}}>
      <h2>Codex activity reports from {grant.instance.label}</h2>
      <p>This connection can report activity and completed turns for up to 24 hours. The original device keeps control of uploads and Approval. To continue work on another device, resume in a new session.</p>
      <label className="block">Session<select required className={input} value={grant.sessionId} onChange={e=>setGrant({...grant,sessionId:e.target.value})}><option value="">Select session</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
      <label className="block">Reporting Codex session UUID<input required className={input} value={grant.nativeId} onChange={e=>setGrant({...grant,nativeId:e.target.value})}/></label>
      <p className="text-sm">Use a UUID reserved for reporting. You will need a different UUID to register a new recording session.</p>
      <button disabled={busy}>Allow activity reports</button><button className="ml-4" type="button" disabled={busy} onClick={()=>setGrant(null)}>Cancel</button>
    </form>}
    <details className="space-y-3 rounded border p-3"><summary className="cursor-pointer font-semibold">Advanced</summary>
      <p className="text-sm">Create an expiring credential for a client that accepts only a bearer token. A credential alone does not run synchronization.</p>
      <form className="space-y-3" onSubmit={e=>{e.preventDefault();void createManual();}}>
        <label className="block">Credential name<input className={input} required maxLength={80} value={label} onChange={e=>setLabel(e.target.value)}/></label>
        <label className="block">Purpose<select className={input} value={purpose} onChange={e=>setPurpose(e.target.value as 'upload'|'resume')}><option value="upload">Upload sessions</option><option value="resume">Resume a session</option></select></label>
        <label className="block">Access scope: one session<select className={input} required value={sessionId} onChange={e=>setSessionId(e.target.value)}><option value="">Select session</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
        <label className="block">Expiry<select className={input} value={purpose==='resume'?'1h':expiry} disabled={purpose==='resume'} onChange={e=>setExpiry(e.target.value)}><option value="1h">One hour</option><option value="24h">24 hours</option></select></label>
        <button disabled={busy} className="rounded bg-sky-700 px-3 py-2 text-white">Create credential</button>
      </form>
      {token&&<div className="space-y-2"><p>Copy once; it will not be shown again.</p><input type="password" readOnly aria-label="New connection credential" className={input} value={token}/><button onClick={()=>void navigator.clipboard.writeText(token)}>Copy</button><button className="ml-4" onClick={()=>setToken('')}>Dismiss</button><p className="text-xs">Session: {tokenSession}. Upload via POST /api/v1/plugin/sync; read via GET /r/{tokenSession}/transcript. Send the credential in the Authorization bearer header.</p></div>}
      <div className="border-t pt-3"><p className="text-sm">Legacy non-sync integrations keep their existing permissions. Migrate sync clients to a connection before revoking old credentials.</p><button className="underline" onClick={()=>setLegacy(true)}>Manage integration credentials</button></div>
    </details>
    {legacy&&<ScopedTokenManager allowGlobal={admin} onClose={()=>setLegacy(false)}/>}
  </section>;
}
