import { sql } from 'drizzle-orm';
import type { LifecycleTx } from '../session-writer-lock';
import type { RuleCatalog, RuleProject } from './library-contract';
import { ruleHash } from './guard.mjs';

export class RuleProblem extends Error {
  constructor(readonly code: string, readonly status = 409) {
    super('Unable to resolve instructions in Conditional Rules. ' + code);
  }
}
export type RuleScope = {
  owner: string;
  taskId: string | null;
  // Ordered from the policy boundary to the selected leaf.
  ancestry: string[];
  launchKey: string | null;
  policy: { id: string; revision: number } | null;
  projects: RuleProject[];
};
type ScopeRow = {
  id: string;
  revision: number | null;
  enabled: boolean;
  launch_key: string | null;
};

export async function ruleScope(tx: LifecycleTx, owner: string, taskId: string | null): Promise<RuleScope> {
  let ancestry: string[] = [];
  let launchKey: string | null = null;
  let policy: RuleScope['policy'] = null;
  if (taskId !== null) {
    // Do not pass a private or disabled boundary, even when the reader owns
    // a continuation, can administer the site or owns the parent project.
    const rows = await tx.execute<ScopeRow>(sql`
      WITH RECURSIVE chain AS (
        SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${taskId} AND owner_user_id=${owner}
        UNION ALL SELECT t.id,t.parent_id,c.depth+1 FROM chain c JOIN tasks t ON t.id=c.parent_id
        WHERE c.depth<33 AND t.owner_user_id=${owner}
      )
      SELECT c.id, p.revision, p.launch_key,
        CASE WHEN p.enabled AND p.owner_user_id=${owner} AND jsonb_typeof(p.instance_ids)='array'
          THEN jsonb_array_length(p.instance_ids)>0 ELSE false END AS enabled
      FROM chain c LEFT JOIN task_context_policies p ON p.task_id=c.id ORDER BY depth`);
    if (!rows.length || rows.length > 32 || new Set(rows.map(r => r.id)).size !== rows.length) {
      throw new RuleProblem('TASK_NOT_FOUND', 404);
    }
    const boundary = rows.findIndex(row => row.revision !== null);
    if (boundary >= 0) {
      if (!rows[boundary].enabled) throw new RuleProblem('TASK_NOT_FOUND', 404);
      launchKey = rows[boundary].launch_key;
      policy = { id: rows[boundary].id, revision: rows[boundary].revision! };
    }
    ancestry = rows.slice(0, boundary < 0 ? rows.length : boundary + 1).map(row => row.id).reverse();
  }

  // Legacy imports have no owner. Their project metadata remains available
  // only to the administrator. Rule content always belongs to this account.
  const projects = await tx.execute<RuleProject>(sql`
    WITH lineage AS (
      SELECT value AS id, ordinality AS depth FROM jsonb_array_elements_text(
        ${JSON.stringify(ancestry)}::jsonb) WITH ORDINALITY
    ), links AS (
      SELECT t.project_id,l.id,l.depth,t.is_primary,false AS private_link
        FROM lineage l JOIN task_projects t ON t.task_id=l.id
      UNION ALL
      SELECT r.project_id,l.id,l.depth,false,true FROM lineage l
        JOIN rule_task_projects r ON r.task_id=l.id AND r.owner_id=${owner}
        JOIN projects p ON p.id=r.project_id AND p.canonical_key=r.repository
    ), nearest AS (
      SELECT project_id,id,bool_or(is_primary) AS main,bool_or(private_link) AS removable
      FROM links WHERE depth=(SELECT max(depth) FROM links) GROUP BY project_id,id
    )
    SELECT p.id, p.display_name AS name, p.canonical_key AS repository,
      coalesce(n.id,CASE WHEN NOT EXISTS (SELECT 1 FROM nearest) AND p.canonical_key=${launchKey} THEN ${ancestry[0] ?? null}::text END) AS "boundBy",
      coalesce(n.id=${taskId} AND n.removable,false) AS removable,
      counts.mirrors,counts.published,counts.drafts,counts.origin AS "sourceRepository"
    FROM projects p JOIN users u ON u.id=${owner}
      LEFT JOIN nearest n ON n.project_id=p.id
      CROSS JOIN LATERAL (
        SELECT min(h.source->>'repository') FILTER (WHERE r.kind='git' AND h.state='mirror'
          AND h.source->>'repository'<>p.canonical_key) AS origin,
          count(*) FILTER (WHERE h.state='mirror')::int AS mirrors,
          count(*) FILTER (WHERE h.state='draft')::int AS drafts,
          count(*) FILTER (WHERE a.state='published')::int AS published
        FROM rule_nodes r
        JOIN LATERAL (SELECT state,source FROM rule_revisions v WHERE v.node_id=r.id
          AND v.owner_id=u.id ORDER BY revision DESC LIMIT 1) h ON true
        LEFT JOIN LATERAL (SELECT state FROM rule_revisions v WHERE v.node_id=r.id
          AND v.owner_id=u.id AND state<>'draft' ORDER BY revision DESC LIMIT 1) a ON true
        WHERE r.owner_id=u.id AND r.project_id=p.id AND r.repository=p.canonical_key
          AND (r.task_id IS NULL OR (n.id IS NOT NULL AND r.task_id IN (SELECT id FROM lineage)))
      ) counts
    WHERE NOT p.archived AND (p.owner_user_id=u.id OR (u.is_admin AND p.owner_user_id IS NULL))
      AND p.canonical_key ~ '^git:[a-z0-9.-]+(/[a-z0-9_.-]+)+$'
      AND (${launchKey}::text IS NULL OR p.canonical_key=${launchKey})
    ORDER BY n.main DESC NULLS LAST, (counts.mirrors+counts.published+counts.drafts>0) DESC,
      lower(p.display_name),p.id`);
  return { owner, taskId, ancestry, launchKey, policy, projects: Array.from(projects) };
}

// Check the authenticated account in both the UI and the context reader.
// A personal rollout must never change another publisher's delivery settings.
export function ruleDeliveryEnabled(owner: string): boolean {
  const mode = process.env.PCP_RULES_DELIVERY;
  return !!owner && (mode === 'true' || mode === 'owner-sha256:' + ruleHash(owner));
}

export function catalog(scope: RuleScope): RuleCatalog {
  const { taskId, projects } = scope;
  const selected = projects.find(p => taskId === null || p.boundBy !== null)?.id ?? null;
  return { taskId, projects, selected, delivery: ruleDeliveryEnabled(scope.owner) };
}

export function scopedProject(scope: RuleScope, projectId: string, forBinding = false) {
  const project = scope.projects.find(p => p.id === projectId);
  if (!project || (!forBinding && scope.taskId !== null && project.boundBy === null)) {
    throw new RuleProblem('RULE_PROJECT_NOT_FOUND', 404);
  }
  return project;
}
