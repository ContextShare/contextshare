import { sql } from 'drizzle-orm';

export const MAX_CONTEXT_DEPTH = 32;

// The starting task counts as depth one. A caller detecting overflow needs one
// extra row, while a policy lookup must never inherit from that extra level.
// Leave policy joins and locks to the caller, including stale-owner boundaries.
export function ownedTaskPath(taskId: string, owner: string, {includeOverflow = false} = {}) {
  const limit = includeOverflow ? MAX_CONTEXT_DEPTH + 1 : MAX_CONTEXT_DEPTH;
  return sql`WITH RECURSIVE path AS (
    SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${taskId} AND owner_user_id=${owner}
    UNION ALL
    SELECT t.id,t.parent_id,p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
      WHERE t.owner_user_id=${owner} AND p.depth<${limit}
  )`;
}
