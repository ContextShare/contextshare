'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { uiAuthHeaders, fetchSignedInUser } from '@/lib/client-auth';
import type { PluginConfig } from '@/lib/plugin-contract';

type RequestState = { suggested_config?: PluginConfig; bind_id: string; device_id: string; label: string; plugin_version: string; platform: string; capabilities: string[]; state: string; expires_at: string; };
const initial: PluginConfig = { schema_version: 1, model: null, reasoning_effort: null, sync_enabled: true, poll_seconds: 30 };
export function PluginBindApproval() {
  const router = useRouter();
  const [request, setRequest] = useState<RequestState | null>(null); const [config, setConfig] = useState(initial);
  const [account,setAccount]=useState('');
  const [codeInput, setCodeInput] = useState('');
  const [error, setError] = useState(''); const [approved, setApproved] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1) || sessionStorage.getItem('pcp.bind.fragment') || ''), bindId = params.get('bind_id') || '', code = params.get('code') || '';
    if (!code) return;
    sessionStorage.setItem('pcp.bind.fragment',params.toString());
    history.replaceState(null,'',location.pathname);
    let stopped = false;
    const run = async () => { try {
      const user = await fetchSignedInUser();
      if (!user) { location.assign('/login?next='+encodeURIComponent('/settings/plugin-bind'));return; }
      if(user.method!=='oidc')throw Error('Unable to bind: browser approval / sign-in - sign in with your PCP account.');
      setAccount(user.display_name);
      const response = await fetch('/api/v1/plugin/bind/status', {method:'POST',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},body:JSON.stringify({bind_id:bindId,bind_code:code}),cache:'no-store'});
      const data = await response.json(); if (!response.ok) throw Error(data.error); if (!stopped) { setRequest(data); sessionStorage.setItem('pcp.bind.fragment', new URLSearchParams({bind_id:data.bind_id,code}).toString()); if(data.suggested_config)setConfig(data.suggested_config); }
    } catch (e) { if (!stopped) setError(e instanceof Error ? e.message : 'Unable to inspect plugin binding: plugin bind page / status request - request failed'); } };
    void run(); return () => { stopped = true; };
  }, []);
  async function approve() { if (!request) return; setBusy(true); setError('');
    try { const params = new URLSearchParams(sessionStorage.getItem('pcp.bind.fragment') || ''); const response = await fetch('/api/v1/plugin/bind/approve', { method:'POST', headers:{...uiAuthHeaders(),'Content-Type':'application/json'}, body:JSON.stringify({bind_id:params.get('bind_id'),bind_code:params.get('code'),config}) }); const data=await response.json(); if(!response.ok) throw Error(data.error); setApproved(true);sessionStorage.removeItem('pcp.bind.fragment');
      sessionStorage.setItem('pcp.plugin.just-bound', JSON.stringify({ id: data.instance_id, at: Date.now() }));
      router.replace('/settings#installed-plugins'); }
    catch(e){setError(e instanceof Error?e.message:'Unable to approve plugin binding: plugin bind page / approval request - request failed');} finally{setBusy(false);} }
  return <main className="mx-auto max-w-xl space-y-5 p-6"><h1 className="text-2xl font-semibold">Connect local client</h1>
    <p>Signed in as <strong>{account}</strong>.</p>
    <p>Only approve a connection you just started on your own device. The requesting device supplies its name. The short-lived link identifies the device and contains no PCP credential. This page only approves the connection. Your local plugin keeps its secret.</p>
    {!request && !error && <form onSubmit={e=>{e.preventDefault(); sessionStorage.setItem('pcp.bind.fragment', new URLSearchParams({code:codeInput.trim().toUpperCase()}).toString()); location.reload();}}><label>Device code<input required value={codeInput} onChange={e=>setCodeInput(e.target.value)} className="m-2 rounded border p-2" placeholder="ABCD-1234-EF56" /></label><button type="submit">Review connection</button></form>}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {request && <section className="space-y-3 rounded border p-4"><p><strong>{request.label}</strong> · {request.device_id}</p><p>Plugin {request.plugin_version} on {request.platform}</p><p className="text-sm">Expires {new Date(request.expires_at).toLocaleString()}</p>{request.state !== 'pending' && <p>State: {request.state}</p>}
      {!approved && request.state === 'pending' && <><p className="text-sm">Model and reasoning remain unknown to PCP and are left unchanged on this client.</p><button disabled={busy} onClick={()=>void approve()} className="rounded bg-sky-700 px-4 py-2 text-white">{busy?'Approving…':'Approve this device'}</button></>}
      {approved && <p className="text-green-700">Approved. Opening your connected instances…</p>}
    </section>}
  </main>;
}
