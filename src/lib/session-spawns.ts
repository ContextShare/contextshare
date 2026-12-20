import { sql } from 'drizzle-orm';
import type { Connection } from './plugin-auth';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';
import { captureDelegation, resolveDelegations } from './task-delegations';

// Called inside the owner-serialized registration transaction. A child can
// arrive first (e.g. its parent is waiting for a title). Keep the native hint
// private until both endpoints have valid bindings on this connection.
export async function recordSpawn(tx: LifecycleTx, instance: Connection, id: string, key: string, parentKey?: string) {
  const owner = instance.ownerUserId;
  const linkedChildren:string[]=[];
  if (parentKey) {
    const [existing] = await tx.execute<{parent_key:string}>(sql`
      SELECT parent_key FROM session_spawns WHERE child_id=${id}`);
    if (existing && existing.parent_key !== parentKey) throw new LifecycleError('SESSION_PARENT_CONFLICT');
    if (!existing) {
      await tx.execute(sql`INSERT INTO session_spawns(child_id,instance_id,parent_key)
        VALUES (${id},${instance.id},${parentKey})`);
      await captureDelegation(tx, instance, id, key);
    }
  }

  // Resolve waiting children first. If this launch itself points back to a
  // descendant, the second ancestry check rolls back the entire start.
  for (const candidate of [key, ...(parentKey ? [parentKey] : [])]) {
    const [result] = await tx.execute<{cycle:boolean; children:string[]}>(sql`
      WITH RECURSIVE pending AS (
        SELECT e.child_id, p.id AS parent_id FROM session_spawns e
        JOIN connection_sessions pc ON pc.instance_id=e.instance_id AND pc.local_key=e.parent_key
        JOIN connection_sessions cc ON cc.instance_id=e.instance_id AND cc.session_id=e.child_id
        JOIN sessions p ON p.id=pc.session_id JOIN sessions c ON c.id=e.child_id
        WHERE e.parent_id IS NULL AND e.instance_id=${instance.id} AND e.parent_key=${candidate}
          AND pc.purpose='upload' AND cc.purpose='upload'
          AND (pc.expires_at IS NULL OR pc.expires_at>now()) AND (cc.expires_at IS NULL OR cc.expires_at>now())
          AND p.owner_user_id=${owner} AND c.owner_user_id=${owner}
          AND NOT p.archived AND NOT c.archived AND p.class<>'group' AND c.class<>'group'
        FOR SHARE OF p,c,pc,cc
      ), ancestors(id) AS (
        SELECT parent_id FROM pending
        UNION SELECT s.parent_id FROM session_spawns s JOIN ancestors a ON a.id=s.child_id WHERE s.parent_id IS NOT NULL
      ), linked AS (
        UPDATE session_spawns s SET parent_id=p.parent_id FROM pending p
        WHERE s.child_id=p.child_id AND NOT EXISTS (SELECT FROM ancestors WHERE id=p.child_id)
        RETURNING s.child_id
      ) SELECT EXISTS(SELECT FROM pending JOIN ancestors ON child_id=id) AS cycle,
          ARRAY(SELECT child_id FROM linked) AS children`);
    if (result.cycle) throw new LifecycleError('SESSION_PARENT_CYCLE');
    if (result.children.length) {
      linkedChildren.push(...result.children);
      await resolveDelegations(tx, instance, result.children);
    }
  }
  return linkedChildren;
}
