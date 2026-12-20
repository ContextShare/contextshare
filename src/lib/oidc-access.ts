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
