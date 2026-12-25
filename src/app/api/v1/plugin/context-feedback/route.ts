import { NextResponse, type NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { boundedText } from '@/lib/bounded-body';
import { db } from '@/lib/db';
import { oidcMember } from '@/lib/oidc-access';
import { accountDevice, authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { contextScope } from '@/lib/task-context';
import { LifecycleError } from '@/lib/session-writer-lock';

export const dynamic = 'force-dynamic';

const id = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const binding = {session_id:id,task_id:id,run_id:z.string().uuid(),receipt:z.string().uuid()};
const schema = z.union([
  z.object({...binding,method:z.enum(['hook','read']),definition:z.boolean(),history:z.boolean(),rules:z.boolean()}).strict(),
  z.object({...binding,feedback:z.enum(['useful','not_useful']),rule_key:z.string().regex(/^[0-9a-f]{64}$/).optional()}).strict(),
]);

// A grant can only read. Only the registered writer that received the
// response can confirm it. Feedback is immutable and optional after receipt.
export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance || !accountDevice(instance)) return pluginError('INSTANCE_CREDENTIAL_REJECTED',401);
  const parsed = schema.safeParse(await boundedText(request,2048).then(JSON.parse).catch(()=>null));
  if (!parsed.success) return pluginError('INVALID_CONTEXT_FEEDBACK',400);
  const body = parsed.data;
  const {session_id:session,task_id:task,run_id:run,receipt} = body;
  const owner = instance.ownerUserId;
  try {
    const scope = await contextScope(instance,session,run,'home');
    if (!scope || scope.home.taskId!==task) return pluginError('CONTEXT_SCOPE_CHANGED',403);
    const updated = await db.transaction(async tx => {
      // Lock the current writer and its account together with the receipt.
      // The same UUID with another session, device, policy or run fails closed.
      const [row] = await tx.execute<{event_id:string}>(sql`
        SELECT r.event_id FROM context_retrievals r
        JOIN sessions s ON s.id=r.session_id AND s.owner_user_id=r.owner_id AND s.task_id=r.task_id
        JOIN tasks t ON t.id=s.task_id AND t.owner_user_id=s.owner_user_id
        JOIN users u ON u.id=s.owner_user_id
        JOIN plugin_instances i ON i.id=r.instance_id AND i.owner_user_id=u.id
        JOIN connection_sessions c ON c.session_id=s.id AND c.instance_id=i.id AND c.purpose='upload'
        JOIN session_writer_locks l ON l.session_id=s.id AND l.owner_key='plugin:'||i.id AND l.run_id=r.run_id
        WHERE r.receipt=${receipt}::uuid AND r.owner_id=${owner} AND r.session_id=${session}
          AND r.task_id=${task} AND r.run_id=${run} AND r.home_hash=${scope.homeHash}
          AND NOT s.archived AND s.mode<>'locked' AND s.class<>'group'
          AND i.id=${instance.id} AND i.token_hash=${instance.tokenHash} AND NOT i.revoked
          AND i.credential_expires_at>clock_timestamp() AND i.purpose='upload' AND i.scope_session_id IS NULL
          AND i.desired_config->'sync_enabled'='true'::jsonb
          AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AND l.expires_at>clock_timestamp()
          AND (${!scope.policy} OR EXISTS (SELECT FROM task_context_policies p
            WHERE p.task_id=${scope.policy?.task_id ?? null} AND p.enabled AND p.owner_user_id=u.id
              AND p.revision=${scope.policy?.revision ?? null} AND p.instance_ids ? i.id))
          AND ${oidcMember({strict:true})} FOR SHARE OF s,t,u,i,c,l FOR UPDATE OF r`);
      if (!row) return false;
      if ('method' in body) {
        // Manual reads expose the entire response. Hook inclusion is also
        // bounded by the measured server-side text, even for a buggy plugin.
        const all = body.method==='read';
        const definition=sql`(${all || body.definition} AND (e.details_json->>'definition_bytes')::bigint>0)`;
        const history=sql`(${all || body.history} AND (e.details_json->>'history_bytes')::bigint>0)`;
        const rules=sql`(${all || body.rules} AND r.rule_digest IS NOT NULL AND (e.details_json->>'rule_bytes')::bigint>0)`;
        const saved = await tx.execute(sql`
          UPDATE context_retrievals r SET
            received_at=coalesce(r.received_at,clock_timestamp()), method=${body.method},
            definition_included=${definition}, history_included=${history}, rules_included=${rules}
          FROM events e WHERE r.event_id=${row.event_id} AND e.id=r.event_id AND e.action='context.usage'
            AND (r.method IS NULL OR (r.method=${body.method} AND r.definition_included=${definition}
              AND r.history_included=${history} AND r.rules_included=${rules}))
          RETURNING r.event_id`);
        return saved.length===1;
      }
      if (!body.rule_key) {
        const saved = await tx.execute(sql`
          UPDATE context_retrievals SET feedback=${body.feedback},feedback_at=coalesce(feedback_at,clock_timestamp())
          WHERE event_id=${row.event_id} AND received_at IS NOT NULL
            AND (method='read' OR definition_included OR history_included OR rules_included)
            AND (feedback IS NULL OR feedback=${body.feedback}) RETURNING event_id`);
        return saved.length===1;
      }
      // Only an applied, matching instruction from this exact response is
      // eligible. A pending candidate, cache hit or skipped rule never is.
      const saved = await tx.execute(sql`
        INSERT INTO context_rule_feedback(event_id,rule_key,feedback)
        SELECT r.event_id,${body.rule_key},${body.feedback}
        FROM context_retrievals r WHERE r.event_id=${row.event_id} AND r.rules_included AND EXISTS (
          SELECT FROM rule_deliveries d CROSS JOIN LATERAL jsonb_array_elements(d.manifest->'revisions') v
          WHERE d.owner_id=r.owner_id AND d.session_id=r.session_id AND d.task_id=r.task_id
            AND d.digest=r.rule_digest AND d.manifest->>'status'='ready' AND v->>3='apply'
            AND v->>2 IN ('project','task','path') AND v->>5=${body.rule_key})
        ON CONFLICT (event_id,rule_key) DO UPDATE SET feedback=excluded.feedback
          WHERE context_rule_feedback.feedback=excluded.feedback RETURNING event_id`);
      return saved.length===1;
    });
    if (!updated) return pluginError('CONTEXT_FEEDBACK_REJECTED',409);
    return NextResponse.json({ok:true},{headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    return pluginError('CONTEXT_FEEDBACK_FAILED',500);
  }
}
