import { sql } from 'drizzle-orm';
import { approvalComponent } from '../approval/component';
import { rows as approvalRows } from '../approval/store';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import { LifecycleError, type LifecycleTx } from '../session-writer-lock';
import { csrfMatches } from '../web-session';
import type { OutcomeUpdate } from './contract';
import { eligible, snapshots, type Owner } from './evidence';
import { projectHealth, type Verdict } from './model';

type Browser = {actor: Owner; cookieHash: string; csrf: string | null};

async function account(tx: LifecycleTx, browser: Browser, write: boolean) {
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  const [current] = await tx.execute<{allowed:boolean; csrf_hash:string; stats:boolean; approval:boolean}>(sql`
    WITH held AS MATERIALIZED (
      SELECT w.expires_at,w.csrf_hash,
        ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS allowed,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS stats,
        u.component_preferences->'contextapproval' IS DISTINCT FROM 'false'::jsonb AS approval
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${browser.actor.userId} AND w.id_hash=${browser.cookieHash}
      ${write ? sql`FOR SHARE OF u,w` : sql``}
    )
    SELECT * FROM held WHERE expires_at>clock_timestamp()`);
  if (!current) throw new LifecycleError('SESSION_EXPIRED', 401);
  if (!current.allowed) throw new LifecycleError('GROUP_REQUIRED', 403);
  if (write && !csrfMatches(browser.csrf, current.csrf_hash)) throw new LifecycleError('CSRF_REJECTED', 403);
  return current;
}

async function actionable(tx: LifecycleTx, actor: Owner, ids: string[], enabled: boolean) {
  if (!enabled || !approvalComponent().enabled || !ids.length) return new Set<string>();
  const rows = await approvalRows(tx, actor.userId, sql`q.state='open' AND q.decision IS NULL
    AND q.session_id IN (${sql.join(ids.map(id=>sql`${id}`),sql`,`)})`, actor);
  // Same live lease, device, task, grant and revision checks as an open
  // item in the owner inbox. Never return question content or identifiers.
  return new Set(rows.filter(q => q.authorized && q.online && !q.expired).map(q => q.session_id));
}

export async function readHealth(browser: Browser, ids: string[], displayed?: string | null) {
  return db.transaction(async tx => {
    const options = await account(tx, browser, false);
    const records = await snapshots(tx, browser.actor, ids, options.stats && componentAvailable('contextstats'));
    if (displayed && records[0]?.verified && displayed !== records[0].display_hash) throw new LifecycleError('HEALTH_CHANGED');
    const waiting = await actionable(tx, browser.actor, records.map(r => r.session_id), options.approval);
    return records.map(r => projectHealth(r, waiting.has(r.session_id), r.latest ?? undefined));
  }, {isolationLevel:'repeatable read',accessMode:'read only'});
}

async function lockEvidence(tx: LifecycleTx, actor: Owner, id: string) {
  // Serialize competing verdicts with one another and with recording. Hold
  // the ancestor rows used by the current task and published brief editors.
  const [session] = await tx.execute<{task_id:string|null}>(sql`
    SELECT sessions.task_id FROM sessions WHERE ${eligible(actor,[id])} FOR UPDATE OF sessions`);
  if (!session) throw new LifecycleError('NOT_FOUND', 404);
  if (session.task_id) await tx.execute(sql`
    WITH RECURSIVE path AS (
      SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${session.task_id} AND owner_user_id=${actor.userId}
      UNION ALL SELECT t.id,t.parent_id,p.depth+1 FROM path p JOIN tasks t ON t.id=p.parent_id
        WHERE p.depth<33 AND t.owner_user_id=${actor.userId}
    ) SELECT t.id FROM tasks t JOIN path p ON p.id=t.id ORDER BY t.id FOR SHARE OF t`);
  await tx.execute(sql`SELECT session_id FROM sync_receipts WHERE session_id=${id} FOR SHARE`);
  // Edits, removals, attachments and approval changes increment this row
  // within their own transaction. Seed generation zero only on first write.
  await tx.execute(sql`INSERT INTO session_health_revisions(session_id,generation,changed_at)
    VALUES (${id},0,'-infinity') ON CONFLICT DO NOTHING`);
  await tx.execute(sql`SELECT session_id FROM session_health_revisions WHERE session_id=${id} FOR UPDATE`);
}

export async function decideHealth(browser: Browser, id: string, body: OutcomeUpdate) {
  return db.transaction(async tx => {
    const {actor} = browser;
    // Preferences can localize an open question and bump its evidence
    // generation. Take the user lock first, in the same order as settings.
    const options = await account(tx, browser, true);
    await lockEvidence(tx, actor, id);
    const [row] = await snapshots(tx, actor, [id], options.stats && componentAvailable('contextstats'));
    if (!row) throw new LifecycleError('NOT_FOUND', 404);
    if (!row.verified) throw new LifecycleError('HEALTH_UNVERIFIED');
    const waiting = (await actionable(tx, actor, [id], options.approval)).has(id);
    const before = projectHealth(row, waiting, row.latest ?? undefined);
    if (before.revision !== body.revision) throw new LifecycleError('HEALTH_CHANGED');
    // Do not rely on the cookie remaining valid through digest computation.
    const [saved] = await tx.execute<Verdict>(sql`
      INSERT INTO session_outcomes(session_id,owner_id,task_id,outcome,evidence_hash)
      SELECT ${id},${actor.userId},${row.task_id},${body.outcome ?? 'clear'},${row.evidence_hash}
      FROM web_sessions WHERE id_hash=${browser.cookieHash} AND user_id=${actor.userId} AND expires_at>clock_timestamp()
      RETURNING id::text,outcome,decided_at,evidence_hash`);
    if (!saved) throw new LifecycleError('SESSION_EXPIRED', 401);
    return projectHealth(row, waiting, saved);
  });
}
