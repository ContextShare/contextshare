'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { control, link, panel } from '@cdk/styles';
import { useSitePreferences } from '@/components/site-preferences';
import { ContextHelp } from '@/components/context-help';
import { fetchSignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import { ScopedTokenManager } from './dashboard/scoped-token-manager';
import type { PluginConfig } from '@/lib/plugin-contract';
import { type Change, type Editor, type Instance, type Release, type Session, when } from './connections/connection';
import { ConnectionDialog } from './connections/dialog';
import { ConnectionsTable } from './connections/table';

const initial: PluginConfig = { schema_version: 1, model: null, reasoning_effort: null, sync_enabled: true, poll_seconds: 30 };
const input = control + ' mt-1 w-full';
const instancesUrl = '/api/v1/plugin-instances';

async function send(path: string, body: unknown, method = 'POST') {
  const response = await fetch(path, {
    method, headers: { ...uiAuthHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (data.code === 'PERMANENT_UPLOAD_BINDING_PROTECTED') {
    throw Error('This connection already records that session. Its upload permissions are unchanged.');
  }
  if (data.code === 'INSTANCE_MISSING_OR_REVISION_CHANGED') {
    throw Error('Unable to save the connection because it changed or was removed. Cancel and reopen it to review the latest settings.');
  }
  if (!response.ok) throw Error(data.error || 'The server rejected the connection update. Check the settings and try again.');
  return data;
}

export function PluginInstances() {
  const { connectionsSeconds } = useSitePreferences();
  const [instances, setInstances] = useState<Instance[] | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [release, setRelease] = useState<Release | null>(null);
  // Keep the original revision while an editor is open, even when polling reorders the list.
  const [editor, setEditor] = useState<Editor | null>(null);
  const [purpose, setPurpose] = useState<'upload'|'resume'>('upload');
  const [sessionId, setSessionId] = useState('');
  const [label, setLabel] = useState(''); const [expiry, setExpiry] = useState('24h');
  const [token, setToken] = useState(''); const [tokenSession, setTokenSession] = useState('');
  const [error, setError] = useState(''); const [status, setStatus] = useState(''); const [busy, setBusy] = useState(false);
  const [admin, setAdmin] = useState(false); const [legacy, setLegacy] = useState(false);
  const [origin, setOrigin] = useState(''); const [highlight, setHighlight] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const response = await fetch(instancesUrl, { headers: uiAuthHeaders(), cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      if (request !== generation.current) return;
      setInstances(data.instances);
      setRelease(data.release);
      setLoadError('');
    } catch {
      if (request === generation.current) setLoadError('Could not refresh connections. Check your network and sign-in, then retry.');
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), connectionsSeconds * 1000);
    return () => { clearInterval(timer); ++generation.current; };
  }, [refresh, connectionsSeconds]);
  useEffect(() => {
    setOrigin(location.origin);
    let current = true;
    Promise.all([fetchSignedInUser(), fetch('/api/v1/sessions', { headers: uiAuthHeaders(), cache: 'no-store' }).then(r => r.json())])
      .then(([user, data]) => {
        if (!current || !user) return;
        setAdmin(user.is_admin);
        setSessions((data.sessions || []).filter((s: { archived: boolean; class: string; owner_user_id: string }) =>
          !s.archived && s.class !== 'group' && s.owner_user_id === user.user_id));
      }).catch(() => { if (current) setError('Could not load sessions for this connection. Check your network and reload the page.'); });
    try {
      const marker = sessionStorage.getItem('pcp.plugin.just-bound');
      sessionStorage.removeItem('pcp.plugin.just-bound');
      if (marker) {
        const row = JSON.parse(marker);
        if (Date.now() - row.at < 60000) setHighlight(row.id);
      }
    } catch { /* Session storage can be disabled. */ }
    return () => { current = false; };
  }, []);
  const loaded = !!instances;
  useEffect(() => {
    if (!loaded) return;
    const id = highlight ? `plugin-${highlight}` : location.hash.startsWith('#plugin-') ? location.hash.slice(1) : '';
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'center' });
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 8000);
    return () => clearTimeout(timer);
  }, [highlight, loaded]);

  function edit(next: Editor | null) {
    setError('');
    setStatus('');
    setEditor(next);
  }
  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    let updated = false;
    try {
      await run();
      updated = true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the connection because the network request failed.');
    } finally {
      await refresh();
      if (updated) setEditor(null);
      setBusy(false);
    }
  }
  function save(change: Change) {
    if (!editor) return;
    const { id, revision } = editor.row;
    void action(async () => {
      await send(instancesUrl, { id, revision, ...change }, 'PATCH');
      setStatus('revoke' in change ? 'Connection disconnected. Its session authorizations no longer work.' :
        'label' in change ? 'Connection renamed.' : 'Sync settings saved.');
    });
  }
  function authorize(sessionId: string, nativeId: string) {
    if (!editor) return;
    void action(async () => {
      const data = await send('/api/v1/connections/authorize', {
        instance_id: editor.row.id, session_id: sessionId, purpose: 'upload', native_id: nativeId,
      });
      setStatus(`Codex activity reports allowed until ${when(data.expires_at)}. Upload permissions are unchanged.`);
    });
  }
  function createManual() {
    if (editor) return;
    void action(async () => {
      const data = await send(instancesUrl, {
        label, device_id: `manual-${crypto.randomUUID()}`, config: initial, client_type: 'manual',
        purpose, session_id: sessionId, expires_in: purpose === 'resume' ? '1h' : expiry,
      });
      setToken(data.token);
      setTokenSession(sessionId);
      setStatus(`Credential expires ${when(data.expires_at)}.`);
    });
  }
  return <section id="installed-plugins" aria-labelledby="connections-heading" className="min-w-0 scroll-mt-20 space-y-4">
    <header className="flex items-center gap-1">
      <h1 id="connections-heading" className="text-xl font-semibold">Connections</h1>
      <ContextHelp label="Connections" help="Connections appear in order of their latest confirmed sync, most recent first. Select a name to rename a connection." />
    </header>
    {loadError && <p role="alert" className="text-red-700 dark:text-red-300">{loadError}{' '}
      <button type="button" className={link} onClick={() => void refresh()}>Retry</button></p>}
    {!editor && error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{status}</p>}
    {!instances ? !loadError && <p role="status">Loading connections…</p> :
      !instances.length ? <p>No connections yet.</p> :
        <ConnectionsTable instances={instances} release={release} highlight={highlight} busy={busy} error={error}
          editor={editor} edit={edit} rename={label => save({ label })} />}
    {editor && editor.mode !== 'rename' &&
      <ConnectionDialog row={editor.row} disconnect={editor.mode === 'disconnect'} busy={busy} error={error}
        sessions={sessions} close={() => edit(null)} save={save} authorize={authorize} />}
    <details className={panel + ' space-y-2 p-4 text-sm'} open={instances?.length === 0}>
      <summary className="cursor-pointer font-semibold">Connect a plugin or standalone helper</summary>
      {release && <p><a className={link} href={release.url}>Download version {release.version} and installation instructions</a></p>}
      <p>Enter <code>{origin}</code> in the plugin and approve sign-in in your browser. Model choices and agent execution stay on your computer.</p>
      <p>For the standalone helper, unpack the release and run this command.</p>
      <code className="block break-all text-xs">node adapters/codex/bin/pcp-sync.mjs login --base {origin}</code>
      <p>The helper uploads a transcript file when you run it. Schedule it locally for recurring sync or <Link className={link} href="/dashboard">import a session file manually</Link>.</p>
    </details>
    <details className={panel + ' space-y-3 p-4 text-sm'}><summary className="cursor-pointer font-semibold">Advanced</summary>
      <p className="text-sm">Create an expiring credential for a client that accepts only a bearer token. A credential alone does not run synchronization.</p>
      <form className="space-y-3" onSubmit={e=>{e.preventDefault();void createManual();}}>
        <label className="block">Credential name<input className={input} required maxLength={80} value={label} onChange={e=>setLabel(e.target.value)}/></label>
        <label className="block">Purpose<select className={input} value={purpose} onChange={e=>setPurpose(e.target.value as 'upload'|'resume')}><option value="upload">Upload sessions</option><option value="resume">Resume a session</option></select></label>
        <label className="block">Access scope: one session<select className={input} required value={sessionId} onChange={e=>setSessionId(e.target.value)}><option value="">Select session</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
        <label className="block">Expiry<select className={input} value={purpose==='resume'?'1h':expiry} disabled={purpose==='resume'} onChange={e=>setExpiry(e.target.value)}><option value="1h">One hour</option><option value="24h">24 hours</option></select></label>
        <button disabled={busy || !!editor} className="rounded bg-sky-700 px-3 py-2 text-white">Create credential</button>
      </form>
      {token&&<div className="space-y-2"><p>Copy once; it will not be shown again.</p><input type="password" readOnly aria-label="New connection credential" className={input} value={token}/><button onClick={()=>void navigator.clipboard.writeText(token)}>Copy</button><button className="ml-4" onClick={()=>setToken('')}>Dismiss</button><p className="text-xs">Session: {tokenSession}. Upload via POST /api/v1/plugin/sync; read via GET /r/{tokenSession}/transcript. Send the credential in the Authorization bearer header.</p></div>}
      <div className="border-t pt-3"><p className="text-sm">Legacy non-sync integrations keep their existing permissions. Migrate sync clients to a connection before revoking old credentials.</p><button className="underline" onClick={()=>setLegacy(true)}>Manage integration credentials</button></div>
    </details>
    {legacy&&<ScopedTokenManager allowGlobal={admin} onClose={()=>setLegacy(false)}/>}
  </section>;
}
