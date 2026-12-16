import { sql } from 'drizzle-orm';
import type { LifecycleTx } from '../session-writer-lock';
import { ruleHash } from './guard.mjs';
import { assemblePrompt, type PromptRow } from './task-prompts';

// Use the caller's transaction, after rechecking the personal web session.
// Only the authorized prompt enters the fingerprint. Excluded ancestors,
// private policy data and source messages must have no observable effect.
export async function taskSnapshot(tx: LifecycleTx, owner: string, id: string) {
  // Read the complete chain and its current revisions in one statement.
  // A 33rd row detects excessive depth (including corrupt parent cycles).
  // No source messages, connection IDs, launch keys or history are read.
  const path = await tx.execute<PromptRow>(sql`
    WITH RECURSIVE path AS (
      SELECT t.id, t.parent_id, 1 AS depth FROM tasks t
      WHERE t.id=${id} AND t.owner_user_id=${owner}
      UNION ALL
      SELECT t.id, t.parent_id, p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
      WHERE p.depth<33 AND t.owner_user_id=${owner}
    )
    SELECT t.id, t.title, t.description, r.id::text AS revision, COALESCE(r.generated, false) AS generated,
      b.revision AS publication, b.body->>'goal' AS goal, b.body->>'constraints' AS constraints,
      b.body->>'acceptance' AS acceptance, policy.revision AS policy_revision,
      CASE WHEN policy.owner_user_id=${owner} AND policy.enabled AND jsonb_typeof(policy.instance_ids)='array'
        THEN jsonb_array_length(policy.instance_ids)>0 ELSE false END AS sharing,
      policy.launch_key IS NOT NULL AS repository_bound
    FROM path p JOIN tasks t ON t.id=p.id
    LEFT JOIN task_context_policies policy ON policy.task_id=t.id
    LEFT JOIN LATERAL (
      SELECT id, generated FROM task_context_revisions WHERE task_id=t.id ORDER BY id DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT revision, body FROM task_published_briefs WHERE task_id=t.id AND publisher=${owner}
      ORDER BY revision DESC LIMIT 1
    ) b ON true
    ORDER BY p.depth`);
  const prompt = assemblePrompt(path);
  const snapshot = prompt?.text ? ruleHash(JSON.stringify(['rules-task-v1', owner, prompt])) : null;
  return { prompt, snapshot };
}
