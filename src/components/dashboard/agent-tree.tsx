import Link from 'next/link';
import { useMemo } from 'react';
import { GitFork } from 'lucide-react';
import { appendToGroup } from '@/lib/activity-groups';
import type { Session } from './types';

// Iterative traversal keeps display independent of task depth and JS stack size.
export function agentTree(sessions: Session[], selected: Session) {
  const byId = new Map(sessions.map(s => [s.id, s]));
  const children = new Map<string, Session[]>();
  for (const session of sessions) {
    if (session.parent_session_id) appendToGroup(children, session.parent_session_id, session);
  }
  let root = selected;
  const seen = new Set<string>();
  while (root.parent_session_id) {
    const parent = byId.get(root.parent_session_id);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    root = parent;
  }
  seen.clear();
  const stack = [{session: root, depth: 0}];
  const rows: typeof stack = [];
  while (stack.length) {
    const row = stack.pop()!;
    if (seen.has(row.session.id)) continue;
    seen.add(row.session.id);
    rows.push(row);
    const branch = children.get(row.session.id) || [];
    for (let i = branch.length - 1; i >= 0; i--) stack.push({session: branch[i], depth: row.depth + 1});
  }
  return rows;
}

export function AgentTree({sessions, selected}: {sessions: Session[]; selected: Session}) {
  const rows = useMemo(() => agentTree(sessions, selected), [sessions, selected]);
  if (rows.length < 2) return null;
  const depth = rows.find(row => row.session.id === selected.id)?.depth;
  return <details className="mt-2 text-xs">
    <summary className="cursor-pointer text-slate-600 hover:text-sky-600 dark:text-slate-300">
      <GitFork size={14} aria-hidden className="mx-1 inline" />
      Agent tree ({rows.length}) · Depth {depth}
    </summary>
    <nav aria-label="Agent sessions" className="mt-1 max-h-48 overflow-auto">
      {rows.map(({session, depth}) => <Link key={session.id} href={`/dashboard?session=${encodeURIComponent(session.id)}`}
        scroll={false} aria-current={session.id === selected.id ? 'page' : undefined} title={session.title}
        className="flex items-center gap-2 rounded py-1 hover:bg-slate-100 aria-[current=page]:font-semibold aria-[current=page]:text-sky-600 dark:hover:bg-slate-800"
        style={{paddingLeft: `${Math.min(depth, 10) * 12 + 4}px`}}>
        <span className="shrink-0 text-slate-500">{depth ? `Subagent ${depth}` : 'Root'}</span>
        <span className="truncate">{session.title}</span>
      </Link>)}
    </nav>
  </details>;
}
