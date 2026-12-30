import { sql, type SQL } from 'drizzle-orm';

/** Resolve the active membership requirement in the same snapshot as the
 * protected data. Only the group name is needed here. Client credentials
 * never enter component code. A missing policy row grants no access. */
export function oidcMember(options: { strict?: boolean; admin?: SQL; groups?: SQL } = {}) {
  const { strict, admin = sql`u.is_admin`, groups = sql`u.groups_json` } = options;
  const fallback = process.env.PCP_OIDC_REQUIRED_GROUP?.trim() || '';
  const group = process.env.PCP_OIDC_USE_ENV === '1'
    ? sql`${fallback}::text`
    : sql`COALESCE(policy.required_group, ${fallback}::text)`;
  return sql`EXISTS (
    SELECT 1 FROM oidc_provider_settings policy WHERE policy.id=1
      AND (${group}='' OR ${strict ? sql`false` : admin}
        OR (jsonb_typeof(${groups})='array' AND ${groups} @> jsonb_build_array(${group})))
  )`;
}

type AccountLock = 'read' | 'share' | 'preferences' | 'notifications';
const locks: Record<AccountLock,SQL> = {
  read: sql``,
  share: sql`FOR SHARE OF u,w`,
  preferences: sql`FOR UPDATE OF u FOR SHARE OF w`,
  notifications: sql`FOR NO KEY UPDATE OF u FOR SHARE OF w`,
};

/** Recheck the exact account and session after waiting for locks. Strict
 * membership requires the configured group even for admins. The caller checks
 * membership, its required sign-in method, and the CSRF header on writes. */
export async function activeAccount(tx: import('./session-writer-lock').LifecycleTx,
  owner: string, cookieHash: string, lock: AccountLock, { strict = false }: { strict?: boolean } = {}) {
  const [current] = await tx.execute<{
    csrf_hash:string; allowed:boolean; admin:boolean; oidc:boolean;
    component_preferences:unknown; stats:boolean; approval:boolean; rules:boolean;
  }>(sql`
    WITH held AS MATERIALIZED (
      SELECT w.expires_at, w.csrf_hash, w.auth_method='oidc' AS oidc,
        (u.is_admin AND w.auth_method='oidc') AS admin, ${oidcMember({strict})} AS allowed,
        u.component_preferences,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS stats,
        u.component_preferences->'contextrules' IS DISTINCT FROM 'false'::jsonb AS rules,
        u.component_preferences->'contextapproval' IS DISTINCT FROM 'false'::jsonb AS approval
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${owner} AND w.id_hash=${cookieHash} ${locks[lock]}
    ) SELECT * FROM held WHERE expires_at>clock_timestamp()`);
  return current;
}
