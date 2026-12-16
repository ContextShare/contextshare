import { sql } from 'drizzle-orm';
import { componentEnabled } from '../component-settings';
import { db } from '../db';
import { ruleHash } from './guard.mjs';
import { RuleProblem, ruleScope } from './library-scope';
import { snapshots } from './library-store';
import { resolveLibrary } from './resolve-library';

type Home = { id: string; ownerUserId: string | null; taskId: string | null; projectId: string | null };
export type DeliveredRules = {
  status: 'ready' | 'paths_required' | 'blocked';
  digest: string;
  conditional: boolean;
  text: string | null;
  issues: string[];
};

/**
 * Only called after the writer and context grant have been checked. Neither
 * caller-supplied paths nor a continuation confer access. The owner selects
 * additions by publishing a revision in the private Rules editor.
 */
export async function deliveredRules(
  home: Home, reader: string | null, taskPath: string[], paths: string[] | null,
): Promise<DeliveredRules | undefined> {
  const owner = home.ownerUserId, taskId = home.taskId;
  if (process.env.PCP_RULES_DELIVERY !== 'true' || !taskId || !owner || owner !== reader) return;
  try {
    return await db.transaction(async tx => {
      if (!await componentEnabled('contextrules', owner, tx)) return;
      const group = process.env.PCP_OIDC_REQUIRED_GROUP;
      const [current] = await tx.execute(sql`SELECT 1 FROM sessions s JOIN users u ON u.id=s.owner_user_id
        WHERE s.id=${home.id} AND s.task_id=${taskId} AND s.owner_user_id=${owner}
          AND s.project_id IS NOT DISTINCT FROM ${home.projectId}::text AND NOT s.archived AND s.class<>'group'
          ${group ? sql`AND u.groups_json @> ${JSON.stringify([group])}::jsonb` : sql``} FOR SHARE OF s`);
      if (!current) return;
      const scope = await ruleScope(tx, owner, taskId);
      if (JSON.stringify(taskPath) !== JSON.stringify(scope.ancestry)) return;
      const candidates = scope.projects.filter(p => p.boundBy !== null && (!home.projectId || p.id === home.projectId));
      if (candidates.length !== 1) return;
      const [project] = candidates;
      if (!home.projectId) {
        // A plain board tag never supplies identity on its own. An explicit
        // Rules association is the owner's fallback for projectless threads.
        const [binding] = await tx.execute(sql`SELECT 1 FROM rule_task_projects
          WHERE task_id=${project.boundBy} AND owner_id=${owner} AND project_id=${project.id}
            AND repository=${project.repository} FOR SHARE`);
        if (!binding) return;
      }
      const additions = await snapshots(tx, scope, project.id, true);
      if (!additions.length) return;
      const result = resolveLibrary({ projectId:project.id, taskId, paths }, additions, scope.ancestry);
      const conditional = additions.some(r => r.active?.paths.length);
      const status = result.text !== null ? 'ready'
        : result.issues.length===1 && result.issues[0]==='unknown-paths' ? 'paths_required' : 'blocked';
      const manifest = {
        version: 1, status, scope: ruleHash(JSON.stringify(scope.ancestry)),
        paths: result.paths?.map(ruleHash) ?? null,
        revisions: result.rules.map(({ active,match }) => [active?.id,active?.revision,match]),
      };
      await tx.execute(sql`INSERT INTO rule_deliveries(owner_id,session_id,task_id,project_id,digest,manifest)
        VALUES(${owner},${home.id},${taskId},${project.id},${result.digest},${JSON.stringify(manifest)}::jsonb)
        ON CONFLICT (owner_id,session_id,task_id,project_id,digest)
        DO UPDATE SET last_seen=clock_timestamp(), refreshes=rule_deliveries.refreshes+1`);
      return { status, digest:result.digest, conditional, text:result.text, issues:result.issues } as DeliveredRules;
    }, { isolationLevel: 'repeatable read' });
  } catch (error) {
    if (error instanceof RuleProblem && error.status === 404) return;
    // Keep the optional component from taking down the base task context.
    // Do not surface names, prompts, file paths or PostgreSQL error details.
    return { status:'blocked', conditional:false, text:null, digest:ruleHash('blocked'),
      issues:['rules-unavailable'] };
  }
}
