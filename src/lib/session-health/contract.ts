export const sessionOutcomes = ['ready_for_review', 'done', 'terminated'] as const;
export type SessionOutcome = typeof sessionOutcomes[number];
export type SessionActivity = 'working' | 'waiting_approval' | 'turn_complete' | 'interrupted' | 'stale' | 'unknown';
export type SessionHealth = {
  session_id: string;
  activity: SessionActivity;
  verified: boolean;
  revision: string | null;
  agent: Exclude<SessionOutcome, 'terminated'> | null;
  owner: SessionOutcome | null;
  owner_at: string | null;
  superseded: boolean;
  task_completed: boolean | null;
};
export type OutcomeUpdate = {revision: string; outcome: SessionOutcome | null};
export const healthBatchLimit = 50;
