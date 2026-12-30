'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Folder, Globe, Inbox, KeyRound, Loader2, MessageSquare, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { IconButton } from '@/components/icon-button';
import { Modal } from '@/components/modal';
import { watchAccount } from '@/components/account-snapshot';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';

const endpoint = '/api/v1/tokens';
type Scope = 'global' | 'folder' | 'session';
type TokenAction = { type: 'create' } | { type: 'revoke' | 'delete'; id: string };

interface FolderNode { id: string; title: string; archived?: boolean; }
interface SessionNode extends FolderNode { topic_id: string | null; }

interface ScopedTokenRecord {
  id: string;
  name: string;
  status: 'active' | 'expired' | 'revoked';
  scope: Scope;
  folder_id: string | null;
  session_id: string | null;
  permissions: Record<string, boolean>;
}

const STATUS_TONE: Record<ScopedTokenRecord['status'], string> = {
  active: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
  expired: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
  revoked: 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300',
};

const PERMISSION_LABELS: Array<[keyof ScopedTokenRecord['permissions'], string]> = [
  ['create_folders', 'Create folders'],
  ['delete_folders', 'Delete folders'],
  ['create_sessions', 'Create sessions'],
  ['delete_sessions', 'Delete sessions'],
  ['mint_tokens', 'Mint tokens'],
  ['rename_sessions', 'Rename sessions'],
  ['read_all', 'Read all'],
  ['manage_projects', 'Manage projects'],
];

const EXPIRATIONS = ['1h', '24h', '7d', '30d', 'never'] as const;

function defaultPermissions(): Record<string, boolean> {
  const base: Record<string, boolean> = {};
  for (const [key] of PERMISSION_LABELS) base[key] = false;
  return base;
}

function scopeLabel(t: ScopedTokenRecord) {
  if (t.scope === 'global') return 'Global (full)';
  if (t.scope === 'folder') return `Folder · ${t.folder_id}`;
  return `Session · ${t.session_id}`;
}

export function ScopedTokenManager({ onClose, allowGlobal }: { allowGlobal: boolean; onClose: () => void }) {
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [sessions, setSessions] = useState<SessionNode[]>([]);
  const [tokens, setTokens] = useState<ScopedTokenRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const account = useRef<ReturnType<typeof watchAccount> | null>(null);

  // create form state
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('session');
  const [folderId, setFolderId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [perms, setPerms] = useState<Record<string, boolean>>(defaultPermissions);
  const [expiresIn, setExpiresIn] = useState<string>('7d');
  const [generated, setGenerated] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  async function load(owner: ReturnType<typeof watchAccount>) {
    const options = { headers: owner.headers, signal: owner.signal };
    setLoading(true);
    try {
      const [topicsRes, sessionsRes, tokensRes] = await Promise.all([
        fetch('/api/v1/topics', options),
        fetch('/api/v1/sessions', options),
        fetch(endpoint, options),
      ]);
      const topicsData = await readJsonResponse(topicsRes, { consequence: 'Unable to load folders', moduleProcess: 'scoped token manager / folder list', fallbackCause: 'topics endpoint did not return JSON' });
      const sessionsData = await readJsonResponse(sessionsRes, { consequence: 'Unable to load sessions', moduleProcess: 'scoped token manager / session list', fallbackCause: 'sessions endpoint did not return JSON' });
      const tokensData = await readJsonResponse(tokensRes, { consequence: 'Unable to load tokens', moduleProcess: 'scoped token manager / token list', fallbackCause: 'tokens endpoint did not return JSON' });
      if (!owner.current()) return;
      if (!topicsRes.ok || topicsData.error) { setError(topicsData.error || 'Unable to load folders'); return; }
      if (!sessionsRes.ok || sessionsData.error) { setError(sessionsData.error || 'Unable to load sessions'); return; }
      if (!tokensRes.ok || tokensData.error) { setError(tokensData.error || 'Unable to load tokens'); return; }
      setFolders((topicsData.topics || []).filter((t: FolderNode) => !t.archived));
      setSessions(sessionsData.sessions || []);
      setTokens(tokensData.tokens || []);
      setError('');
    } catch (err) {
      if (owner.current()) setError(diagnosticMessage({ consequence: 'Unable to load token manager', moduleProcess: 'scoped token manager / initial load', cause: `browser could not reach the token manager endpoints; ${errorCause(err)}` }));
    } finally { if (owner.current()) setLoading(false); }
  }

  useEffect(() => {
    const owner = watchAccount(() => {
      setGenerated('');
      setExpired(true);
    });
    account.current = owner;
    void load(owner);
    return owner.close;
  }, []);

  const activeSessions = useMemo(() => sessions.filter((s) => s.archived !== true), [sessions]);
  const byFolder = useMemo(() => {
    const map = new Map<string, SessionNode[]>();
    for (const s of activeSessions) {
      const key = s.topic_id ?? '__none__';
      map.set(key, [...(map.get(key) || []), s]);
    }
    return map;
  }, [activeSessions]);
  const uncategorized = byFolder.get('__none__') || [];

  function selectScope(next: Scope) {
    setScope(next);
    setPerms(defaultPermissions());
    setFolderId('');
    setSessionId('');
  }

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function change(action: TokenAction) {
    const owner = account.current;
    if (busy || !owner?.current()) return;
    if (action.type === 'delete' && (!window.confirm('Permanently delete this token?') || !owner.current())) return;
    setBusy(true);
    setError('');
    const creating = action.type === 'create';
    const consequence = creating ? 'Unable to create scoped token' : `Unable to ${action.type} token`;
    const moduleProcess = `scoped token manager / ${creating ? 'create token' : action.type}`;
    try {
      let body: Record<string, unknown>;
      if (action.type === 'create') {
        setGenerated('');
        body = { name: name.trim(), scope, permissions: perms, expires_in: expiresIn };
        if (scope === 'folder') body.folder_id = folderId;
        if (scope === 'session') body.session_id = sessionId;
      } else {
        body = { token_id: action.id };
        if (action.type === 'revoke') body.revoke = true;
      }
      const res = await fetch(endpoint, {
        method: creating ? 'POST' : action.type === 'delete' ? 'DELETE' : 'PATCH',
        headers: { 'Content-Type': 'application/json', ...owner.headers }, signal: owner.signal,
        body: JSON.stringify(body),
      });
      const data = creating
        ? await readJsonResponse(res, { consequence, moduleProcess, fallbackCause: 'create token endpoint did not return JSON' })
        : await res.json().catch(() => ({}));
      if (!owner.current()) return;
      if (!res.ok || data.error) { setError(data.error || consequence); return; }
      if (creating) {
        setGenerated(data.access_token || data.token || '');
        setName('');
      }
      await load(owner);
    } catch (err) {
      if (owner.current()) setError(diagnosticMessage({ consequence, moduleProcess, cause: errorCause(err) }));
    } finally {
      if (owner.current()) setBusy(false);
    }
  }

  function sessionRow(s: SessionNode) {
    const active = scope === 'session' && sessionId === s.id;
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => { selectScope('session'); setSessionId(s.id); }}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${active ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/50 dark:text-sky-200' : 'text-slate-700 dark:text-slate-300'}`}
      >
        <MessageSquare size={14} className="shrink-0 opacity-70" />
        <span className="min-w-0 flex-1 truncate">{s.title}</span>
      </button>
    );
  }

  if (expired) return <Modal title="Token manager" onClose={onClose}>
    <p role="alert" className="px-5 py-4">Your sign-in changed. Reopen the token manager to continue.</p>
  </Modal>;

  return (
    <Modal title="Token manager" onClose={onClose} widthClass="max-w-2xl" icon={<KeyRound size={18} className="text-sky-600 dark:text-sky-300" />}>
        <div className="space-y-4 px-5 py-4">
          {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{error}</div>}

          {generated && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/40">
              <p className="mb-1 text-sm font-medium text-amber-900 dark:text-amber-200">Token created — copy now, it will not be shown again:</p>
              <code className="block break-all rounded bg-white p-2 text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-200">{generated}</code>
            </div>
          )}

          <section className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100"><Plus size={15} /> New scoped token</h3>
            <input
              className="mb-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-950 outline-none placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              value={name} onChange={(e) => setName(e.target.value)} placeholder="Token name (e.g. dsh-sync)" aria-label="Token name" data-autofocus
            />

            {/* scope tree */}
            <div className="mb-2 max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-slate-200 p-1.5 dark:border-slate-800">
              {allowGlobal && <button type="button" onClick={() => selectScope('global')} className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${scope === 'global' ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/50 dark:text-sky-200' : 'text-slate-700 dark:text-slate-300'}`}>
                <Globe size={14} className="shrink-0 opacity-70" /> Global (full access)
              </button>}

              {uncategorized.length > 0 && (
                <div>
                  <button type="button" onClick={() => toggle('__none__')} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                    <ChevronRight size={14} className={`shrink-0 transition-transform ${expanded.has('__none__') ? 'rotate-90' : ''}`} />
                    <Inbox size={14} className="shrink-0 opacity-70" /> Uncategorized
                  </button>
                  {expanded.has('__none__') && <div className="ml-3 border-l border-slate-200 pl-2 dark:border-slate-800">{uncategorized.map(sessionRow)}</div>}
                </div>
              )}

              {folders.map((f) => {
                const folderActive = scope === 'folder' && folderId === f.id;
                const isOpen = expanded.has(f.id);
                return (
                  <div key={f.id}>
                    <div className="flex items-center gap-0.5">
                      <button type="button" onClick={() => toggle(f.id)} className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Expand">
                        <ChevronRight size={14} className={`shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                      </button>
                      <button type="button" onClick={() => { if (allowGlobal) { selectScope('folder'); setFolderId(f.id); } else toggle(f.id); }} className={`flex flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 ${folderActive ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/50 dark:text-sky-200' : 'text-slate-700 dark:text-slate-200'}`}>
                        <Folder size={14} className="shrink-0 opacity-70" /> {f.title}
                      </button>
                    </div>
                    {isOpen && <div className="ml-4 border-l border-slate-200 pl-2 dark:border-slate-800">{(byFolder.get(f.id) || []).map(sessionRow)}</div>}
                  </div>
                );
              })}
            </div>

            {/* permission checkboxes */}
            <div className="mb-2 grid grid-cols-2 gap-1.5">
              {PERMISSION_LABELS.map(([key, label]) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/50">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-sky-600"
                    checked={Boolean(perms[key])}
                    onChange={(e) => setPerms((prev) => ({ ...prev, [key]: e.target.checked }))}
                  />
                  {label}
                </label>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <select className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" value={expiresIn} onChange={(e) => setExpiresIn(e.target.value)}>
                {EXPIRATIONS.map((x) => <option key={x} value={x}>{x === 'never' ? 'Never expires' : `Expires ${x}`}</option>)}
              </select>
              <button type="button" className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300" onClick={() => void change({ type: 'create' })} disabled={busy || !name.trim() || (scope === 'folder' && !folderId) || (scope === 'session' && !sessionId)}>
                {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Create token
              </button>
            </div>
          </section>

          <section className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100"><ShieldCheck size={15} /> Issued scoped tokens</h3>
            {loading ? <p className="text-sm text-slate-500">Loading…</p> : tokens.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">No scoped tokens yet.</p> : (
              <div className="space-y-1.5">
                {tokens.map((t) => (
                  <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 px-3 py-2 dark:border-slate-800">
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-100">
                        <span className="truncate">{t.name}</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[t.status]}`}>{t.status}</span>
                      </p>
                      <p className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">{scopeLabel(t)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {t.status === 'active' && <button type="button" className="rounded-md border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/40" onClick={() => void change({ type: 'revoke', id: t.id })} disabled={busy}>Revoke</button>}
                      <IconButton label="Delete permanently" icon={Trash2} size={14} disabled={busy}
                        className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        onClick={() => void change({ type: 'delete', id: t.id })} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
    </Modal>
  );
}
