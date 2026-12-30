'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { watchAccount } from '@/components/account-snapshot';
import { diagnosticMessage, errorCause } from '@/lib/logging';

export interface TokenRecord {
  id: string;
  name: string;
  status: 'active' | 'expired' | 'revoked';
  created_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
}

const STATUS_TONE: Record<TokenRecord['status'], string> = {
  active: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
  expired: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
  revoked: 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300',
};

export function TokenRow({ token, detail, pending, children }: {
  token: TokenRecord;
  detail: ReactNode;
  pending?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2 ${pending ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30' : 'border-slate-200 dark:border-slate-800'}`}>
      <div className="min-w-0 flex-1 basis-40">
        <p className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-100">
          <span className="truncate">{token.name}</span>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[token.status]}`}>{token.status}</span>
        </p>
        <p className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">{detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

type Action = { type: 'rename'; name: string } | { type: 'delete' | 'revoke' };

export function useTokenActions(reload: () => Promise<void>, report: (error: string) => void, sessionId?: string) {
  const [pending, setPending] = useState<string[]>([]);
  const [expired, setExpired] = useState(false);
  const account = useRef<ReturnType<typeof watchAccount> | null>(null);
  useEffect(() => {
    const owner = watchAccount(() => setExpired(true));
    account.current = owner;
    return owner.close;
  }, []);

  const scoped = sessionId === undefined;
  const endpoint = scoped ? '/api/v1/tokens' : `/api/v1/sessions/${encodeURIComponent(sessionId)}/tokens`;
  async function change(id: string, action: Action) {
    const owner = account.current;
    if (!owner?.current()) return;
    setPending(list => [...list, id]);
    report('');
    const verb = action.type;
    const changes = action.type === 'rename' ? { name: action.name } : verb === 'revoke' ? { revoke: true } : {};
    const consequence = `Unable to ${verb} token`;
    try {
      const response = await fetch(endpoint, {
        method: verb === 'delete' ? 'DELETE' : 'PATCH',
        headers: { 'Content-Type': 'application/json', ...owner.headers }, signal: owner.signal,
        body: JSON.stringify({ token_id: id, ...changes }),
      });
      const data = await response.json().catch(() => ({}));
      if (!owner.current()) return;
      if (!response.ok || data.error) {
        report(data.error || (!scoped && verb === 'delete' ? 'Unable to delete token permanently' : consequence));
        return;
      }
      await reload();
    } catch (err) {
      if (!owner.current()) return;
      const moduleProcess = scoped ? `scoped token manager / ${verb}` : `session token administration / ${verb} request`;
      const cause = verb === 'rename' ? `browser could not reach the token endpoint; ${errorCause(err)}` : errorCause(err);
      report(diagnosticMessage({ consequence, moduleProcess, cause }));
    } finally {
      setPending(list => list.filter(item => item !== id));
    }
  }
  return { endpoint, expired, pending, change, current: () => !!account.current?.current() };
}
