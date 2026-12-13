import { sql } from 'drizzle-orm';
import { createId } from './auth';
import type { Connection } from './plugin-auth';
import { events } from './schema';
import type { LifecycleTx } from './session-writer-lock';

// Only the freshly allocated lifecycle pair may become a delegation. In this
// registration transaction session.created and the paired task are inserts;
// a retry adding a parent hint to an older session must remain lineage-only.
export async function captureDelegation(tx: LifecycleTx, instance: Connection, child: string, key: string) {
  await tx.execute(sql`
    INSERT INTO task_delegations(child_id, task_id, owner_user_id, initial_parent_id)
    SELECT s.id,t.id,t.owner_user_id,t.parent_id FROM sessions s JOIN tasks t ON t.id=s.task_id
    JOIN events e ON e.session_id=s.id AND e.action='session.created' AND e.details_json->>'task_id'=t.id
    WHERE s.id=${child} AND t.external_key=${key} AND s.external_key=t.external_key
      AND t.owner_user_id=${instance.ownerUserId} AND s.owner_user_id=t.owner_user_id
      AND e.xmin=pg_current_xact_id()::xid AND t.xmin=e.xmin AND s.xmin=e.xmin`);
}

// Called once for newly linked edges, including children waiting on this key.
// Never repair a moved task or infer delegation from the current tree.
export async function resolveDelegations(tx: LifecycleTx, instance: Connection, children: string[]) {
  const actor = `plugin:${instance.id}`;
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  const linked = await tx.execute<{child_id:string;creator_id:string;task_id:string;parent_task_id:string}>(sql`
    WITH RECURSIVE eligible AS (
      SELECT d.child_id,d.task_id,p.id AS creator_id,pt.id AS parent_task_id
      FROM task_delegations d JOIN session_spawns e USING(child_id)
      JOIN sessions c ON c.id=d.child_id AND c.task_id=d.task_id
      JOIN sessions p ON p.id=e.parent_id JOIN tasks pt ON pt.id=p.task_id
      JOIN tasks t ON t.id=d.task_id AND t.parent_id IS NOT DISTINCT FROM d.initial_parent_id
      WHERE d.child_id IN (${sql.join(children.map(id=>sql`${id}`),sql`,`)})
        AND d.creator_id IS NULL AND d.owner_user_id=${instance.ownerUserId}
        AND pt.owner_user_id=d.owner_user_id AND t.owner_user_id=d.owner_user_id AND NOT t.completed
        AND NOT EXISTS (SELECT FROM sessions x WHERE x.task_id=t.id AND x.id<>c.id)
      FOR UPDATE OF d,t,pt
    ), ancestors(id) AS (
      SELECT parent_task_id FROM eligible UNION
      SELECT t.parent_id FROM tasks t JOIN ancestors a ON a.id=t.id WHERE t.parent_id IS NOT NULL
    ), attached AS (
      UPDATE tasks t SET parent_id=a.parent_task_id,updated_at=now() FROM eligible a
      WHERE t.id=a.task_id AND NOT EXISTS(SELECT FROM ancestors WHERE id=t.id)
      RETURNING a.*
    ) UPDATE task_delegations d SET creator_id=a.creator_id,parent_task_id=a.parent_task_id
      FROM attached a WHERE d.child_id=a.child_id RETURNING a.*`);
  for (const row of linked) {
    await tx.insert(events).values({id:createId('evt'),sessionId:row.creator_id,actor,
      action:'delegation.created',detailsJson:{...row}});
  }
}
