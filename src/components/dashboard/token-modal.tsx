'use client';

import { useEffect, useRef, useState } from 'react';
import { KeyRound, Loader2, Pencil, Trash2, Undo2 } from 'lucide-react';
import { Modal } from '@/components/modal';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { uiAuthHeaders } from '@/lib/client-auth';
import { TokenRow, useTokenActions, type TokenRecord } from './token-row';

interface TokenModalProps {
  sessionId: string;
  sessionTitle: string;
  onClose: () => void;
}

function formatDate(value?: string | null) {
  return value ? new Date(value).toLocaleString() : 'never';
}

function SessionToken({ token, busy, change }: {
  token: TokenRecord;
  busy: boolean;
  change: ReturnType<typeof useTokenActions>['change'];
}) {
  const [seconds, setSeconds] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearInterval(timer.current), []);

  function rename() {
    const name = window.prompt('Rename token', token.name)?.trim();
    if (name && name !== token.name) void change(token.id, { type: 'rename', name });
  }

  function undo() {
    window.clearInterval(timer.current);
    setSeconds(0);
  }

  // Only the timer can issue the request. React may replay state updaters.
  function startDelete() {
    let remaining = 3;
    setSeconds(remaining);
    timer.current = window.setInterval(() => {
      setSeconds(--remaining);
      if (!remaining) {
        window.clearInterval(timer.current);
        void change(token.id, { type: 'delete' });
      }
    }, 1000);
  }

  const expires = token.expires_at ? 'Expires ' + formatDate(token.expires_at) : 'Never expires';
  return (
    <TokenRow token={token} pending={!!seconds} detail={`${expires} · Last used ${formatDate(token.last_used_at)}`}>
      {seconds ? <>
        <span className="tabular-nums text-sm font-bold text-amber-700 dark:text-amber-300">{seconds}s</span>
        <button className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-white px-3 py-1.5 text-sm text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-300" onClick={undo} type="button">
          <Undo2 size={14} /> Undo
        </button>
      </> : <>
        <button className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" onClick={rename} disabled={busy} type="button" title="Rename token" aria-label="Rename token"><Pencil size={14} /></button>
        <button className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/40" onClick={startDelete} disabled={busy} type="button" title="Delete token permanently" aria-label="Delete token permanently"><Trash2 size={14} /></button>
      </>}
    </TokenRow>
  );
}

export function TokenModal(props: TokenModalProps) {
  return <SessionTokens key={props.sessionId} {...props} />;
}

function SessionTokens({ sessionId, sessionTitle, onClose }: TokenModalProps) {
  const [tokens, setTokens] = useState<TokenRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { endpoint, expired, pending, change, current } = useTokenActions(load, setError, sessionId);

  useEffect(() => { void load(); }, [sessionId]);

  async function load() {
    try {
      const res = await fetch(endpoint, { headers: uiAuthHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!current()) return;
      if (!res.ok || data.error) { setError(data.error || 'Unable to load tokens'); return; }
      setTokens(data.tokens || []);
      setError('');
    } catch (err) {
      setError(diagnosticMessage({ consequence: 'Unable to load tokens', moduleProcess: 'session token administration / token list request', cause: `browser could not reach the token list endpoint; ${errorCause(err)}` }));
    } finally { setLoading(false); }
  }

  return (
    <Modal title={`Tokens — ${sessionTitle}`} onClose={onClose} icon={<KeyRound size={18} className="text-sky-600 dark:text-sky-300" />}>
      <div className="px-5 py-4">
        {expired ? <p role="alert">Your sign-in changed. Reopen the token manager to continue.</p> : <>
          {error && <div role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{error}</div>}
          {loading ? <div className="flex items-center gap-2 py-6 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading tokens...</div>
            : tokens.length === 0 ? <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">No tokens issued for this session yet.</p>
            : <div className="space-y-2">
              {tokens.map(token => <SessionToken key={token.id} token={token} busy={pending.includes(token.id)} change={change} />)}
            </div>}
        </>}
      </div>
    </Modal>
  );
}
