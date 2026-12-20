import { sql } from 'drizzle-orm';
import { createId } from '../auth';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import { events } from '../schema';
import { LifecycleError } from '../session-writer-lock';
import type { BindingCandidate } from '../stats-binding';

type Review = {action:'preview'; query?:string} | {
  action:'move'|'restore'|'claim'; confirmed:true; session_id:string; source_id:string|null; revision:string;
};

// Only a signed-in site admin can review an import. Never create a platform
// identity, change a task owner or treat a shared project as proof of ownership.
export async function reviewBinding(user:string, cookieHash:string, task:string, input:Review) {
  return db.transaction(async tx => {
    const [admin] = await tx.execute(sql`
      SELECT 1 FROM users u JOIN web_sessions w ON u.id=w.user_id
      WHERE u.id=${user} AND u.is_admin AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()
        AND u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb
      FOR SHARE OF u,w`);
    if (!admin || !componentAvailable('contextstats')) throw new LifecycleError('ADMIN_REQUIRED',403);

    const applying = input.action!=='preview';
    // Lock both ends in a stable order and recheck the reviewed rows.
    const source = applying ? input.source_id : null;
    const allowed = sql`(t.owner_user_id=${user} OR (t.owner_user_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM sessions other WHERE other.task_id=t.id AND other.owner_user_id<>${user})))`;
    const tasks = await tx.execute<{id:string; title:string}>(sql`
      SELECT t.id,t.title FROM tasks t WHERE t.id IN (${task},${source}) AND ${allowed}
      ORDER BY t.id ${applying ? sql`FOR UPDATE` : sql``}`);
    const target = tasks.find(t=>t.id===task);
    if (!target || (source && !tasks.some(t=>t.id===source))) throw new LifecycleError('TASK_UNAVAILABLE',404);
    if (applying) await tx.execute(sql`SELECT id FROM sessions WHERE id=${input.session_id} FOR UPDATE`);

    const [state] = await tx.execute<{direct:boolean}>(sql`
      SELECT count(*)>0 AS direct
      FROM sessions WHERE task_id=${task}`);
    const term = applying ? '' : input.query || '';
    const filter = applying ? sql`s.id=${input.session_id}`
      : term ? sql`(s.id=${term} OR strpos(lower(s.title),lower(${term}))>0)`
      : state.direct ? sql`true` : sql`(s.external_key=dest.external_key OR s.task_id IS NULL OR lower(s.title)=lower(dest.title))`;
    const rows = await tx.execute<Omit<BindingCandidate,'action'>>(sql`
      SELECT s.id,s.title,s.task_id AS source_id,t.title AS source_title,
        (s.external_key=dest.external_key) IS TRUE AS exact,
        EXISTS (SELECT 1 FROM events e WHERE e.session_id=s.id AND e.action='task.mirror_consolidated') AS mirror,
        s.owner_user_id IS NULL AS unowned,s.archived,
        (SELECT count(*)::int FROM messages WHERE session_id=s.id) AS messages,
        CASE WHEN split_part(s.external_key,':',2) IN ('codex','dsh','opencode','claude')
          THEN split_part(s.external_key,':',2) ELSE s.agent_name END AS provider,
        concat_ws('-',s.xmin::text,t.xmin::text,dest.xmin::text) AS revision,
        CASE WHEN s.class='group' THEN 'Group recordings stay outside personal Stats. Keep this shared recording as it is.'
          WHEN s.mode='locked' THEN 'Unlock the recording in Sessions before making changes.'
          WHEN s.owner_user_id IS NULL AND (s.principal IS NOT NULL OR s.class<>'unattributed')
            THEN 'Use the platform identity claim process for this recording.'
          WHEN s.archived AND (s.owner_user_id IS NULL OR s.task_id IS DISTINCT FROM dest.id)
            THEN 'Restore this recording in Sessions before claiming or moving it.'
          WHEN EXISTS (SELECT 1 FROM session_writer_locks l WHERE l.session_id=s.id AND l.expires_at>clock_timestamp())
            THEN 'Wait for the recording to finish syncing and try again.'
        END AS reason
      FROM sessions s JOIN tasks dest ON dest.id=${task}
      LEFT JOIN tasks t ON t.id=s.task_id
      WHERE (s.owner_user_id IS NULL OR s.owner_user_id=${user})
        AND (s.task_id IS NULL OR ${allowed})
        AND (NOT ${state.direct} OR s.owner_user_id IS NULL OR s.archived OR s.class='group')
        AND ${state.direct ? sql`s.task_id=dest.id` : sql`s.task_id IS DISTINCT FROM dest.id`}
        AND ${filter}
      ORDER BY (s.id=${term}) DESC, exact DESC, s.last_message_at DESC NULLS LAST,s.id LIMIT 51`);
    const candidates = rows.slice(0,50).map((s):BindingCandidate => ({
      ...s, action:s.reason ? null : !state.direct ? 'move' : s.unowned ? 'claim' : 'restore',
    }));
    if (!applying) return {candidates, more:rows.length>50, direct:state.direct, title:target.title};
    const item = candidates[0];
    if (!item || item.action!==input.action || item.source_id!==input.source_id || item.revision!==input.revision)
      throw new LifecycleError('BINDING_CHANGED');

    const actor = 'human:'+user;
    await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
    const change = input.action==='claim' ? sql`owner_user_id=${user}`
      : input.action==='restore' ? sql`archived=false` : sql`task_id=${task}`;
    await tx.execute(sql`UPDATE sessions SET ${change},updated_at=now() WHERE id=${item.id}`);
    await tx.insert(events).values({id:createId('evt'), actor, sessionId:item.id,
      action:input.action==='claim' ? 'session.import_claimed' : input.action==='move' ? 'task.session_linked' : 'session.restored',
      detailsJson:{task_id:task,from_task_id:item.source_id,source:'stats'}});
    return {success:true};
  });
}
