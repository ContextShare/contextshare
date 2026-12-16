import { createHash } from 'node:crypto';
import type { SessionHealth, SessionOutcome } from './contract';

export type Evidence = {
  session_id: string;
  task_id: string | null;
  task_completed: boolean | null;
  verified: boolean;
  evidence_hash: string;
  working: boolean;
  stale: boolean;
  turn: 'complete' | 'cancelled' | null;
  marker: string | null;
};
export type Verdict = {id: string; outcome: SessionOutcome | 'clear'; evidence_hash: string; decided_at: string};

// A declaration has no authority. Never interpret prose, a code sample or
// earlier assistant content as a status change. Ignore a trailing line ending.
export function declaredOutcome(text: string | null): SessionHealth['agent'] {
  if (!text) return null;
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const last = lines.pop();
  const result = last === '[PCP-OUTCOME v1 done]' ? 'done'
    : last === '[PCP-OUTCOME v1 ready_for_review]' ? 'ready_for_review' : null;
  if (!result) return null;
  let fence = '';
  for (const line of lines) {
    if (line.includes('[PCP-OUTCOME')) return null;
    const token = line.match(/^ {0,3}([~]{3,}|\x60{3,})(.*)$/);
    if (!token) continue;
    if (!fence) fence = token[1];
    else if (token[1].startsWith(fence) && !token[2].trim()) fence = '';
  }
  return fence ? null : result;
}

export function projectHealth(row: Evidence, waiting: boolean, latest?: Verdict): SessionHealth {
  const {session_id, task_completed, verified, evidence_hash} = row;
  const activity = waiting ? 'waiting_approval' : row.working ? 'working'
    : verified && row.turn === 'complete' ? 'turn_complete'
    : verified && row.turn === 'cancelled' ? 'interrupted'
    : row.stale ? 'stale' : 'unknown';
  const mark = latest && latest.outcome !== 'clear' ? latest : undefined;
  const current = verified && mark?.evidence_hash === evidence_hash ? mark : undefined;
  // A late round or tool report can change the evidence the reviewer saw
  // without changing any transcript bytes. Reject stale forms, while keeping
  // stored owner verdicts independent of telemetry and transient presence.
  const advisory = row.turn === 'complete' ? declaredOutcome(row.marker) : null;
  const revision = verified ? createHash('sha256').update(JSON.stringify([
    evidence_hash, latest?.id ?? null, row.turn, advisory,
  ])).digest('hex') : null;
  return {
    session_id, task_completed, activity, verified, revision,
    agent: activity === 'turn_complete' ? advisory : null,
    owner: current && current.outcome !== 'clear' ? current.outcome : null,
    owner_at: current ? new Date(current.decided_at).toISOString() : null,
    superseded: Boolean(verified && mark && !current),
  };
}
