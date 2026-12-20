import { NextRequest, NextResponse } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { authenticateUi, authErrorResponse, requireAdmin } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { readSiteSettings } from '@/lib/site-settings';
import { intervals, type IntervalKey } from '@/lib/site-preferences';
import { isSiteColor } from '@/lib/site-colors';
import { componentAvailable } from '@/lib/component-settings';
import { componentIds } from '@/lib/component-contract';
import { breakGlassEnabled } from '@/lib/oidc-config';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { readServiceDiagnostics } from '@/lib/service-diagnostics';
import { configuredAdminToken } from '@/lib/admin-token';
import { db } from '@/lib/db';
import { events, siteSettings } from '@/lib/schema';
import { createId } from '@/lib/auth';

export const dynamic = 'force-dynamic';
const seconds = (k: IntervalKey) => z.number().int().min(intervals[k].min).max(intervals[k].max);
const revision = z.number().int().nonnegative().max(2147483646);
const color = z.string().refine(isSiteColor);
const update = z.union([
  z.object({revision, debugEnabled:z.boolean()}).strict(),
  z.object({revision, primary:color, secondary:color}).strict(),
  z.object({revision, cutoffSeconds:seconds('cutoffSeconds'), refreshSeconds:seconds('refreshSeconds'),
    approvalsSeconds:seconds('approvalsSeconds'), connectionsSeconds:seconds('connectionsSeconds'),
    bellSeconds:seconds('bellSeconds')}).strict(),
]);

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, {status, headers:{'Cache-Control':'private, no-store'}});
}
async function deployment() {
  const oidc = await effectiveOidcConfig();
  const mode = process.env.PCP_RULES_DELIVERY;
  return {
    debug: await readServiceDiagnostics(),
    signIn: oidc.enabled,
    group: oidc.enabled ? oidc.config.adminGroup : null,
    recovery: breakGlassEnabled(),
    managedToken: !!configuredAdminToken(),
    rules: mode === 'true' ? 'Enabled' : mode?.startsWith('owner-sha256:') ? 'Limited rollout' : 'Off',
    search: componentAvailable('contextsearch') && !!process.env.PCP_SEARCH_URL?.trim(),
    smtp: !!process.env.PCP_SMTP_ALLOWED_HOSTS?.trim(),
    components: componentIds.filter(componentAvailable),
  };
}

async function settings(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  const denied = requireAdmin(auth.actor, 'Unable to access site settings');
  if (denied) return authErrorResponse(denied);
  try {
    if (request.method === 'GET') return reply({settings: await readSiteSettings(), deployment: await deployment()});
    const input = update.safeParse(await request.json().catch(() => null));
    if (!input.success) return reply({error:'Check the site settings and try again.'}, 400);
    const {revision, ...patch} = input.data;
    return await db.transaction(async tx => {
      if (auth.actor.kind === 'user') {
        const [current] = await tx.execute(sql`SELECT 1 FROM users u JOIN web_sessions w ON w.user_id=u.id
          WHERE w.id_hash=${sha256Hex(request.cookies.get(SESSION_COOKIE)?.value ?? '')}
          AND w.expires_at>clock_timestamp() AND w.auth_method='oidc'
          AND u.id=${auth.actor.userId} AND u.is_admin FOR SHARE OF u,w`);
        if (!current) return reply({error:'Administrator access changed.'},403);
      }
      if ('debugEnabled' in patch) {
        const [debug] = await tx.execute(sql`UPDATE service_diagnostics SET enabled=${patch.debugEnabled},
          revision=revision+1 WHERE id=1 AND revision=${revision} RETURNING enabled, revision`);
        if (!debug) return reply({error:'Debug mode changed in another window. Reload before saving.'},409);
        await tx.insert(events).values({id:createId('evt'), action:'site.diagnostics.updated', actor:'human',
          detailsJson:{by:auth.actor.userId, revision:debug.revision, enabled:debug.enabled}, createdAt:new Date()});
        return reply({debug});
      }
      const [next] = await tx.update(siteSettings).set({...patch, revision: revision+1})
        .where(and(eq(siteSettings.id,1),eq(siteSettings.revision,revision))).returning();
      if (!next) return reply({error:'Settings changed in another window. Reload before saving.'},409);
      await tx.insert(events).values({id:createId('evt'), action:'site.settings.updated', actor:'human',
        detailsJson:{by:auth.actor.userId, revision:next.revision, changes:patch},createdAt:new Date()});
      const {id,...saved} = next;
      return reply({settings:saved});
    });
  } catch { return reply({error:'Site settings are unavailable. Try again later.'},503); }
}
export const GET = settings;
export const PUT = settings;
