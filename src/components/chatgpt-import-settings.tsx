'use client';

import { Check, Copy, Download, KeyRound, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import { group, muted, sub } from './setting-row';

type Token = {
  id:string;
  name:string;
  status:'active' | 'expired' | 'revoked';
  created_at:string;
  expires_at:string;
  last_used_at:string | null;
};
type Issued = Token & {token:string};
const api = '/api/v1/chatgpt-import';
const action = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800';
const field = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base dark:border-slate-700 dark:bg-slate-950 sm:text-sm';

async function request<T>(method:'GET'|'POST'|'PATCH',signal:AbortSignal,body?:object):Promise<T> {
  const csrf = csrfCookie();
  const response = await fetch(api,{
    method, signal, cache:'no-store', redirect:'error',
    headers:{...uiAuthHeaders(),...(body && {'Content-Type':'application/json'})},
    body:body && JSON.stringify(body),
  });
  if (!response.ok) throw Error();
  const data = await response.json();
  if (!csrf || csrf!==csrfCookie() || signal.aborted) throw Error();
  return data;
}

const date = (value:string) => <time dateTime={value}>{new Date(value).toLocaleString()}</time>;

export function ChatGPTImportSettings() {
  const [tokens,setTokens] = useState<Token[]>([]);
  const [issued,setIssued] = useState<{id:string;value:string}>();
  const [confirmation,setConfirmation] = useState<string>();
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [copied,setCopied] = useState(false);
  const controller = useRef<AbortController>();
  const secret = useRef<HTMLInputElement>(null);

  function forget() {
    setIssued(undefined);
    setCopied(false);
  }

  function begin() {
    controller.current?.abort();
    controller.current = new AbortController();
    setBusy(true);
    setError('');
    setConfirmation(undefined);
    return controller.current.signal;
  }

  async function refresh() {
    const signal = begin();
    forget();
    try {
      const result = await request<{tokens:Token[]}>('GET',signal);
      setTokens(result.tokens);
    } catch {
      if (!signal.aborted) setError('ChatGPT import could not load your tokens. Check your sign-in and refresh the list.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  useEffect(()=>{
    void refresh();
    const leave = () => {
      controller.current?.abort();
      forget();
      setBusy(false);
    };
    const enter = (event:PageTransitionEvent) => { if (event.persisted) void refresh(); };
    window.addEventListener('pagehide',leave);
    window.addEventListener('pageshow',enter);
    return ()=>{
      controller.current?.abort();
      window.removeEventListener('pagehide',leave);
      window.removeEventListener('pageshow',enter);
    };
  },[]);

  async function issue(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || issued) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim() || undefined;
    const signal = begin();
    try {
      const {token,...metadata} = await request<Issued>('POST',signal,{name,expires_in:form.get('expires_in')});
      setTokens(current=>[metadata,...current]);
      setIssued({id:metadata.id,value:token});
      setCopied(false);
    } catch {
      if (!signal.aborted) setError('ChatGPT import could not confirm token creation. Refresh the list and revoke any unused token before retrying.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function revoke(id:string) {
    if (busy || id!==confirmation) return;
    const signal = begin();
    if (issued?.id===id) forget();
    try {
      await request('PATCH',signal,{token_id:id,revoke:true});
      setTokens(current=>current.map(t=>t.id===id ? {...t,status:'revoked'} : t));
    } catch {
      if (!signal.aborted) setError('ChatGPT import could not confirm revocation. Check your sign-in and refresh the list.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function copy() {
    if (!issued) return;
    setError('');
    const input = secret.current;
    try {
      await navigator.clipboard.writeText(issued.value);
      if (input===secret.current) setCopied(true);
    } catch {
      if (input===secret.current) {
        input?.select();
        setError('Clipboard access is unavailable. Copy the selected import token manually.');
      }
    }
  }

  return <section aria-labelledby="chatgpt-heading">
    <h1 id="chatgpt-heading" className="text-xl font-semibold">ChatGPT import</h1>
    <p className={muted+' mt-1 max-w-prose'}>Sync the title, visible project name and messages shown in ChatGPT conversations you open, including earlier turns. These sessions are private on pcp.trance-0.com. Site administrators can read them. Pause sync before opening sensitive chats.</p>
    <h2 className={sub}>Connect this browser</h2>
    <div className={group}>
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="max-w-prose text-sm">
          <p className="font-medium">1. Install the script in Tampermonkey</p>
          <p className={muted}>Review the script and its permissions before enabling it.</p>
        </div>
        <a href="/contextshare-chatgpt.user.js" target="_blank" rel="noopener noreferrer" className={action}>
          <Download size={16} aria-hidden/>Install userscript
        </a>
      </div>
      <div className="space-y-3 py-4 text-sm">
        <p className="font-medium">2. Create an import-only token</p>
        {issued ? <div className="space-y-2 rounded-lg bg-sky-50 p-3 dark:bg-sky-950">
          <p role="status">Copy this token now. You can only view it once.</p>
          <input className={field+' font-mono'} ref={secret} readOnly value={issued.value} autoComplete="off"
            aria-label="New import token" onFocus={e=>e.target.select()}/>
          <div className="flex flex-wrap gap-2">
            <button className={action} type="button" onClick={()=>void copy()}>
              {copied?<Check size={16} aria-hidden/>:<Copy size={16} aria-hidden/>}{copied?'Copied':'Copy token'}
            </button>
            <button className={action} type="button" onClick={()=>{forget();setError('');}}><X size={16} aria-hidden/>Dismiss</button>
          </div>
        </div> : <form onSubmit={issue} className="flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-[2_1_12rem]">Browser name
            <input className={field} name="name" placeholder="ChatGPT userscript" maxLength={80} autoComplete="off"/>
          </label>
          <label className="min-w-0 flex-[1_1_8rem]">Expires in
            <select className={field} name="expires_in" defaultValue="30d">
              <option value="1h">1 hour</option><option value="24h">24 hours</option>
              <option value="7d">7 days</option><option value="30d">30 days</option>
            </select>
          </label>
          <button className={action} type="submit" disabled={busy}><KeyRound size={16} aria-hidden/>Create token</button>
        </form>}
      </div>
      <div className="py-4 text-sm">
        <p className="font-medium">3. Enable sync on ChatGPT</p>
        <p className={muted+' max-w-prose'}>Open <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer" className="underline">ChatGPT</a>.
          In Tampermonkey, choose <strong>ContextShare · Configure</strong>, paste the import token and confirm.
          Keep your ChatGPT credentials private. Use the same menu to check status or pause sync.</p>
      </div>
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
    <div className="mb-2 mt-5 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">Import tokens</h2>
      <button className={action} type="button" disabled={busy || !!issued} onClick={()=>void refresh()}><RefreshCw size={15} aria-hidden/>Refresh</button>
    </div>
    <ul className={group} aria-label="Import tokens" aria-busy={busy}>
      {!tokens.length && <li className={muted+' py-4'}>{busy?'Loading tokens…':error?'Token list unavailable.':'No import tokens yet.'}</li>}
      {tokens.map(token=><li key={token.id} className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
        <div className="min-w-0">
          <p className="font-medium">{token.name} <span className={muted}>· {token.status}</span></p>
          <p className={muted}>Created {date(token.created_at)} · {token.status==='expired'?'Expired':'Expires'} {date(token.expires_at)}</p>
          <p className={muted}>{token.last_used_at?<>Last used {date(token.last_used_at)}</>:'Never used'}</p>
        </div>
        {token.status==='active' && (confirmation===token.id ? <div className="space-y-2">
          <p>Stop future imports with this token? Imported messages will stay.</p>
          <div className="flex flex-wrap gap-2">
            <button className={action} type="button" onClick={()=>void revoke(token.id)}>Confirm revoke</button>
            <button className={action} type="button" onClick={()=>setConfirmation(undefined)}>Cancel</button>
          </div>
        </div> : <button type="button" disabled={busy} className={action} aria-label={'Revoke '+token.name}
          onClick={()=>setConfirmation(token.id)}>Revoke</button>)}
      </li>)}
    </ul>
  </section>;
}
